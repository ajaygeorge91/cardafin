// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George
// generated from src/core/tx-build.ts by scripts/vendor-core.mjs — do not edit

// Building a payment for a wallet to sign: pick the coins, make every
// output carry the ada Cardano requires, work out the exact fee, and send
// what is left back as change.
//
// Exact, not estimated: min-ada is computed from each output's real CBOR
// size, and the fee from the real size of the transaction with one dummy
// witness per key that must sign — so what the wallet signs is what the
// ledger accepts.
//
// Two shapes: a payment (some outputs, just enough coins) and a sweep
// (every coin given, everything to one address — the inbox drain and the
// tidy-up). Either may carry stake certificates and withdrawals: a
// registration's deposit leaves the wallet like a payment, a
// deregistration's refund and a withdrawal come in like an input, and the
// stake key joins the keys that must sign.

                                          
import { addAssets, LOVELACE, lovelaceOf, nativeAssetsOf } from "./assets.js";
import { fail } from "./errors.js";
                                                
import { CONWAY_DEFAULT_PARAMS, MIN_UTXO_OVERHEAD_BYTES } from "./fees.js";
                                          
import { ok } from "./result.js";
                                                       
                                                                         
import { auxiliaryDataHash, depositsOf, encodeNativeScript, encodeOutput, encodeTxBody, paymentKeyHashOf, stakeSignersOf, txHash } from "./tx.js";
                                       

                            
                                                       
                         
                                                                                                    
                               
                                 
                        
                          
                                                           
                     
                                                                                                               
                
                                                                 
                                          
                                                                     
                                   
                                                                                         
               
                                                                                                       
                       
                                                                   
                                        
                                                                                       
                                      
                                                                                                 
                      
  

/** The key deposit on every public network today. */
export const DEFAULT_KEY_DEPOSIT = 2_000_000n;

                       
               
                        
               
              
                 
                                                          
                      
                     
                                                                                           
                      
                                                                     
               
                                                              
               
                                                                                  
                  
                                        
                 
                                                 
                    
  

/** The ledger's minimum: coinsPerUtxoByte × (160 + the output's size), for the output as it will be encoded. */
export function minAdaFor(output          , params                 = CONWAY_DEFAULT_PARAMS)         {
  let coin = lovelaceOf(output.assets);
  for (let i = 0; i < 4; i++) {
    const size = encodeOutput({ address: output.address, assets: { ...output.assets, [LOVELACE]: coin } }).length;
    const min = BigInt(params.coinsPerUtxoByte) * BigInt(MIN_UTXO_OVERHEAD_BYTES + size);
    if (coin >= min) return min;
    coin = min;
  }
  return coin;
}

/** An output with at least its min-ada. */
function withMinAda(output          , params                )           {
  const min = minAdaFor(output, params);
  return lovelaceOf(output.assets) >= min ? output : { address: output.address, assets: { ...output.assets, [LOVELACE]: min } };
}

/** A vkey witness, [32 bytes, 64 bytes], in CBOR: 1 + (2 + 32) + (2 + 64). */
const WITNESS_BYTES = 101;

function txSize(body        , signers        , extras                                                             = { scriptBytes: 0, scripts: 0, auxBytes: 0 })         {
  // [body, {0: [witnesses…], 1: [scripts…]}, true, metadata / null]
  const scripts = extras.scripts ? 1 + (extras.scripts < 24 ? 1 : 3) + extras.scriptBytes : 0;
  return 1 + encodeTxBody(body).length + 2 + (signers < 24 ? 1 : 3) + signers * WITNESS_BYTES + scripts + 1 + (extras.auxBytes || 1);
}

function covers(have        , need        )          {
  return Object.entries(need).every(([unit, q]) => (have[unit] ?? 0n) >= q);
}

function minus(a        , b        )         {
  const out         = { ...a };
  for (const [unit, q] of Object.entries(b)) {
    const left = (out[unit] ?? 0n) - q;
    if (left === 0n) delete out[unit];
    else out[unit] = left;
  }
  return out;
}

const sum = (utxos                 )         => utxos.reduce        ((acc, u) => addAssets(acc, u.assets), {});

/** Change with tokens may be too big for one output: split it into outputs of at most 40 tokens. */
function changeOutputs(address        , assets        )             {
  const tokens = Object.entries(nativeAssetsOf(assets));
  if (tokens.length <= 40) return [{ address, assets }];
  const out             = [];
  for (let i = 0; i < tokens.length; i += 40) out.push({ address, assets: Object.fromEntries(tokens.slice(i, i + 40)) });
  out[0] = { address, assets: { ...out[0] .assets, [LOVELACE]: lovelaceOf(assets) } };
  return out;
}

export function buildTx(req              )                  {
  const params = req.params ?? CONWAY_DEFAULT_PARAMS;
  const outputs = req.outputs.map((o) => withMinAda(o, params));
  const minAdaAdded = outputs.reduce((n, o, i) => n + lovelaceOf(o.assets) - lovelaceOf(req.outputs[i] .assets), 0n);
  const target = sum(outputs.map((o) => ({ txHash: "", outputIndex: 0, address: o.address, assets: o.assets })));
  const mint = req.mint ?? {};
  // What the coins must supply: the outputs, less what is minted, plus what is burned.
  const need = Object.fromEntries(Object.entries(minus(target, mint)).filter(([, q]) => q > 0n));
  const certificates = [...(req.certificates ?? [])];
  const withdrawals = [...(req.withdrawals ?? [])];
  const { deposit, refund } = depositsOf(certificates, req.keyDeposit ?? DEFAULT_KEY_DEPOSIT);
  const withdrawn = withdrawals.reduce((n, w) => n + w.amount, 0n);
  // Value from outside the coins (refunds, rewards) and value leaving to the ledger (deposits).
  const credit = refund + withdrawn - deposit;
  let stakeSigners          ;
  try {
    stakeSigners = stakeSignersOf(certificates, withdrawals);
  } catch (e) {
    return fail("INVALID_REQUEST", (e         ).message);
  }
  const extras = {
    scripts: req.nativeScripts?.length ?? 0,
    scriptBytes: (req.nativeScripts ?? []).reduce((n, sc) => n + encodeNativeScript(sc).length, 0),
    auxBytes: req.auxData?.length ?? 0,
  };

  const pool = [...req.utxos].sort((a, b) => (lovelaceOf(b.assets) > lovelaceOf(a.assets) ? 1 : lovelaceOf(b.assets) < lovelaceOf(a.assets) ? -1 : 0));
  for (const u of pool) {
    if (!paymentKeyHashOf(u.address)) return fail("INVALID_REQUEST", "only coins at key addresses can be spent here (not scripts)", { address: u.address });
  }
  const selected         = [];
  const take = (u      ) => {
    selected.push(u);
    pool.splice(pool.indexOf(u), 1);
  };
  if (req.spendAll) for (const u of [...pool]) take(u);
  // Tokens first: the coins that hold them, largest holding first.
  for (const [unit, needed] of Object.entries(nativeAssetsOf(need))) {
    while ((sum(selected)[unit] ?? 0n) < needed) {
      const next = pool.filter((u) => (u.assets[unit] ?? 0n) > 0n).sort((a, b) => ((b.assets[unit] ?? 0n) > (a.assets[unit] ?? 0n) ? 1 : -1))[0];
      if (!next) return fail("INSUFFICIENT_FUNDS", "not enough of a token to send", { unit });
      take(next);
    }
  }

  let fee = 0n;
  for (let round = 0; round < 40; round++) {
    const have = sum(selected);
    const needLovelace = lovelaceOf(target) + fee - credit;
    // The ledger wants at least one input, even when rewards pay for everything.
    if (selected.length === 0 || lovelaceOf(have) < needLovelace || !covers(have, need)) {
      const next = pool.shift();
      if (!next) return fail("INSUFFICIENT_FUNDS", "not enough ada for this payment and its fee", { needLovelace: String(needLovelace), haveLovelace: String(lovelaceOf(have)) });
      selected.push(next);
      continue;
    }
    let left = minus(addAssets(have, mint), target);
    left = { ...left, [LOVELACE]: (left[LOVELACE] ?? 0n) - fee + credit };
    let change = changeOutputs(req.changeAddress, left);
    const hasTokens = Object.keys(nativeAssetsOf(left)).length > 0;
    const changeMin = change.reduce((n, o) => n + minAdaFor(o, params), 0n);
    let dust = 0n;
    if (lovelaceOf(left) < changeMin) {
      if (hasTokens || pool.length > 0) {
        const next = pool.shift();
        if (!next) return fail("INSUFFICIENT_FUNDS", "not enough ada to send your remaining tokens back to you", { needLovelace: String(changeMin - lovelaceOf(left)) });
        selected.push(next);
        continue;
      }
      // Ada-only leftover too small to be an output: it goes to the fee.
      dust = lovelaceOf(left);
      change = [];
    } else if (change.length > 1) {
      // Each split-off token output needs its own ada, taken from the first.
      const firstAda = lovelaceOf(left) - change.slice(1).reduce((n, o) => n + minAdaFor(o, params), 0n);
      change = change.map((o, i) => (i === 0 ? { address: o.address, assets: { ...o.assets, [LOVELACE]: firstAda } } : withMinAda(o, params)));
    }
    const signers = [...new Set([...selected.map((u) => paymentKeyHashOf(u.address) ), ...(req.extraSigners ?? []), ...stakeSigners])].sort();
    const body         = {
      inputs: selected.map((u) => ({ txHash: u.txHash, outputIndex: u.outputIndex })).sort((a, b) => a.txHash.localeCompare(b.txHash) || a.outputIndex - b.outputIndex),
      outputs: [...outputs, ...change],
      fee: fee + dust,
      requiredSigners: signers,
      ...(req.ttl !== undefined ? { ttl: req.ttl } : {}),
      ...(req.auxData ? { auxDataHash: auxiliaryDataHash(req.auxData) } : {}),
      ...(Object.keys(mint).length ? { mint: { ...mint } } : {}),
      ...(certificates.length ? { certificates } : {}),
      ...(withdrawals.length ? { withdrawals } : {}),
    };
    const size = txSize(body, signers.length, extras);
    const needed = BigInt(params.minFeeA) * BigInt(size) + BigInt(params.minFeeB);
    if (needed > fee) {
      fee = needed;
      continue;
    }
    if (size > params.maxTxSize) {
      return fail("INVALID_REQUEST", "too many coins for one transaction: move them in parts", { reason: "too-big", inputs: selected.length });
    }
    const bodyBytes = encodeTxBody(body);
    return ok({ body, bodyBytes, hash: txHash(bodyBytes), fee: body.fee, inputs: selected, outputs, change, minAdaAdded, dust, size, deposit, refund, withdrawn });
  }
  return fail("INVALID_REQUEST", "could not settle the fee for this transaction");
}

/** How many coins a sweep can take in one transaction, leaving room for witnesses and outputs. */
export const SWEEP_BATCH = 60;
