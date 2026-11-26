// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Transactions for the wallet: build a send or a stake change from the core,
// read any transaction a site asks to sign from the wallet's point of view,
// and put signatures on without touching the body.
//
//   buildSend({ provider, account, to, assets, params })            -> { quote, unsigned }
//   buildStake({ provider, account, action, poolId, params })       -> { quote, unsigned }
//   decodeForApproval(txHex, { ownAddresses, resolveInputs, ... })  -> what it does to this wallet
//   addWitnesses(txHex, vkeyWitnesses)                              -> signed hex, body bytes unchanged
//   witnessSetHex(vkeyWitnesses)                                    -> a witness set (CIP-30 signTx's answer)
//
// `account` is what the engine gathers for the active account:
//   { utxos, changeAddress, stakeAddress, stakeKeyHashHex, registered, rewards, poolId?, drep?, deposit? }
// with core Utxos (bigint assets) and `rewards` / `deposit` as bigint or string.
// Quantities in what this returns are strings of integers, as in the message API.
// Errors are TxError { code: 'INVALID' | 'INSUFFICIENT_FUNDS', message }.

import { parseAddress } from '../vendor/core/address.js';
import { bytesToHex, hexToBytes } from '../vendor/core/assets.js';
import { buildTx } from '../vendor/core/tx-build.js';
import { addVkeyWitnesses, encodeTx, encodeWitnessSet, inspectTx, paymentKeyHashOf, poolKeyHashOf } from '../vendor/core/tx.js';
import { encodeRewardAddress } from '../vendor/core/address.js';
import { ADA, assetInfoFrom, displayName, LOVELACE } from './assets.js';

export class TxError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'TxError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

/** How long a quote's transaction stays valid: two hours of slots. */
export const TTL_SLOTS = 7200;

const big = (v) => (v === undefined || v === null || v === '' ? 0n : BigInt(v));

function coreParams(p) {
  return { minFeeA: Number(p.minFeeA), minFeeB: Number(p.minFeeB), coinsPerUtxoByte: Number(p.coinsPerUtxoByte), maxTxSize: Number(p.maxTxSize), maxValSize: Number(p.maxValSize ?? 5000) };
}

function fromCore(r) {
  if (r.ok) return r.value;
  throw new TxError(r.error.code === 'INSUFFICIENT_FUNDS' ? 'INSUFFICIENT_FUNDS' : 'INVALID', r.error.message, r.error.details);
}

/** Names and decimals for units, from the provider when it can say; never fails. */
async function namesFor(provider, units) {
  const tokens = units.filter((u) => u !== LOVELACE);
  let info = {};
  if (tokens.length && provider?.assets) {
    try {
      info = (await provider.assets(tokens)) ?? {};
    } catch {
      info = {};
    }
  }
  return (unit) => {
    if (unit === LOVELACE) return { name: ADA.name, decimals: ADA.decimals };
    const i = info[unit] ?? assetInfoFrom({ unit });
    return { name: i.name ?? displayName(unit.slice(56)), decimals: i.decimals ?? 0 };
  };
}

async function validity(provider) {
  try {
    const tip = await provider.tip();
    return { ttl: tip.slot + TTL_SLOTS, expiresAt: tip.time + TTL_SLOTS * 1000 };
  } catch {
    return { ttl: undefined, expiresAt: null };
  }
}

function unsignedOf(built) {
  return {
    bodyHex: bytesToHex(built.bodyBytes),
    hash: built.hash,
    txHex: bytesToHex(encodeTx(built.bodyBytes, [])),
    /** Key hashes that must sign: the coins' payment keys and, for stake changes, the stake key. */
    requiredSigners: [...built.body.requiredSigners],
    /** The coins spent, with their addresses, so the keyring can find each key's path. */
    inputs: built.inputs.map((u) => ({ txHash: u.txHash, outputIndex: u.outputIndex, address: u.address })),
    size: built.size,
  };
}

function checkAddress(address, provider) {
  const parsed = parseAddress(address);
  if (!parsed.ok) throw new TxError('INVALID', 'that is not a Cardano address');
  if (parsed.value.kind === 'reward') throw new TxError('INVALID', 'that is a stake address: send to a payment address (addr…)');
  if (provider && parsed.value.networkId !== provider.networkId) throw new TxError('INVALID', 'that address is for another network');
  return parsed.value.bech32;
}

/**
 * A payment. `to` is a bech32 address, or { address, display, via } when the
 * engine resolved it (a cardafin @username). `assets`: [{ unit, quantity }].
 */
export async function buildSend({ provider, account, to, assets, params }) {
  const target = typeof to === 'string' ? { address: to, display: to, via: 'address' } : { display: to.display ?? to.address, via: to.via ?? 'address', address: to.address };
  const address = checkAddress(target.address, provider);
  if (!Array.isArray(assets) || assets.length === 0) throw new TxError('INVALID', 'nothing to send');
  const value = {};
  for (const { unit, quantity } of assets) {
    let q;
    try {
      q = BigInt(quantity);
    } catch {
      throw new TxError('INVALID', 'a quantity is a whole number of base units');
    }
    if (q <= 0n) throw new TxError('INVALID', 'send more than nothing');
    if (unit !== LOVELACE && !/^[0-9a-f]{56}([0-9a-f]{2}){0,32}$/.test(unit)) throw new TxError('INVALID', `${unit} is not an asset unit`);
    value[unit] = (value[unit] ?? 0n) + q;
  }
  const p = params ?? (await provider.params());
  const { ttl, expiresAt } = await validity(provider);
  const built = fromCore(buildTx({ utxos: account.utxos, outputs: [{ address, assets: value }], changeAddress: account.changeAddress, params: coreParams(p), ...(ttl !== undefined ? { ttl } : {}) }));
  const sent = built.outputs[0].assets;
  const name = await namesFor(provider, Object.keys(sent));
  const leaving = Object.entries(sent).map(([unit, q]) => ({ unit, ...name(unit), quantity: String(q) }));
  leaving.sort((a, b) => (a.unit === LOVELACE ? -1 : b.unit === LOVELACE ? 1 : 0));
  return {
    quote: {
      quoteId: built.hash,
      kind: 'send',
      to: { display: target.display, address, via: target.via },
      fee: String(built.fee),
      deposit: '0',
      leaving,
      minAdaAdded: String(built.minAdaAdded),
      expiresAt,
    },
    unsigned: unsignedOf(built),
  };
}

/**
 * A stake change: 'delegate' (registering first if needed), 'stop'
 * (withdraw what is left, deregister, get the deposit back) or 'withdraw'.
 *
 * Conway asks that a stake key withdrawing rewards has delegated its vote:
 * when the account has not (`account.drep` empty), the transaction also
 * delegates it to "always abstain", and the quote says so (`governance`).
 */
export async function buildStake({ provider, account, action, poolId, params }) {
  const p = params ?? (await provider.params());
  const keyDeposit = BigInt(p.keyDeposit ?? 2_000_000);
  const cred = { kind: 'key', hash: String(account.stakeKeyHashHex).toLowerCase() };
  if (!/^[0-9a-f]{56}$/.test(cred.hash)) throw new TxError('INVALID', 'the account has no stake key');
  const rewards = big(account.rewards);
  const certificates = [];
  const withdrawals = [];
  let governance = null;
  let display = '';
  const needVote = () => {
    if (!account.drep) {
      certificates.push({ type: 'voteDelegation', credential: cred, drep: { kind: 'abstain' } });
      governance = 'abstain';
    }
  };
  if (action === 'delegate') {
    if (!poolId) throw new TxError('INVALID', 'choose a pool');
    let poolKeyHash;
    try {
      poolKeyHash = poolKeyHashOf(poolId);
    } catch {
      throw new TxError('INVALID', 'that is not a pool id');
    }
    if (account.registered && account.poolId === poolId) throw new TxError('INVALID', 'this account already delegates to that pool');
    if (!account.registered) certificates.push({ type: 'stakeRegistration', credential: cred, deposit: keyDeposit });
    certificates.push({ type: 'stakeDelegation', credential: cred, poolKeyHash });
    display = poolId;
  } else if (action === 'withdraw') {
    if (!account.registered || rewards === 0n) throw new TxError('INVALID', 'there are no rewards to withdraw');
    needVote();
    withdrawals.push({ rewardAddress: account.stakeAddress, amount: rewards });
    display = account.stakeAddress;
  } else if (action === 'stop') {
    if (!account.registered) throw new TxError('INVALID', 'this account is not staking');
    if (rewards > 0n) {
      needVote();
      withdrawals.push({ rewardAddress: account.stakeAddress, amount: rewards });
    }
    const refund = account.deposit !== undefined && big(account.deposit) > 0n ? big(account.deposit) : keyDeposit;
    certificates.push({ type: 'stakeDeregistration', credential: cred, refund });
    display = account.stakeAddress;
  } else {
    throw new TxError('INVALID', `unknown stake action ${action}`);
  }
  const { ttl, expiresAt } = await validity(provider);
  const built = fromCore(buildTx({ utxos: account.utxos, outputs: [], changeAddress: account.changeAddress, params: coreParams(p), certificates, withdrawals, keyDeposit, ...(ttl !== undefined ? { ttl } : {}) }));
  const lovelace = (q) => ({ unit: LOVELACE, name: ADA.name, decimals: ADA.decimals, quantity: String(q) });
  return {
    quote: {
      quoteId: built.hash,
      kind: action,
      to: { display, address: account.stakeAddress, via: 'address' },
      fee: String(built.fee),
      /** Signed: what is locked (positive) or handed back (negative). */
      deposit: String(built.deposit - built.refund),
      leaving: built.deposit > 0n ? [lovelace(built.deposit)] : [],
      receiving: built.refund + built.withdrawn > 0n ? [lovelace(built.refund + built.withdrawn)] : [],
      withdrawal: String(built.withdrawn),
      governance,
      minAdaAdded: '0',
      expiresAt,
      ...(action === 'delegate' ? { poolId } : {}),
    },
    unsigned: unsignedOf(built),
  };
}

// --- reading what a site asks to sign ------------------------------------------------------------

const ref = (i) => `${i.txHash}#${i.outputIndex}`;

function addInto(sum, assets, sign = 1n) {
  for (const [unit, q] of Object.entries(assets)) sum[unit] = (sum[unit] ?? 0n) + sign * BigInt(q);
}

const listOf = (sum, positive) =>
  Object.entries(sum)
    .filter(([, q]) => (positive ? q > 0n : q < 0n))
    .map(([unit, q]) => ({ unit, quantity: String(positive ? q : -q) }))
    .sort((a, b) => (a.unit === LOVELACE ? -1 : b.unit === LOVELACE ? 1 : a.unit.localeCompare(b.unit)));

const stringAssets = (assets) => Object.fromEntries(Object.entries(assets).map(([k, v]) => [k, String(v)]));

/**
 * What a transaction does to this wallet.
 *   ownAddresses   the account's payment addresses (array or Set)
 *   ownStakeAddresses / ownStakeKeyHashes   optional: to mark certificates and withdrawals as the account's
 *   resolveInputs  async (refs: { txHash, outputIndex }[]) -> (Utxo | null)[] — usually the provider's lookup
 *   networkId      for stake addresses named in certificates (default: from the first own address, else 0)
 *
 * leaving / receiving: the net change to the wallet (inputs it owns less
 * outputs back to it), by unit, not counting the fee — which is `fee`, paid
 * by the wallet when it spends any of its coins. Anything that could not be resolved is listed in `unresolved`, and
 * `notes` says what that means.
 */
export async function decodeForApproval(txHex, { ownAddresses = [], ownStakeAddresses = [], ownStakeKeyHashes = [], resolveInputs, networkId } = {}) {
  let bytes;
  try {
    bytes = hexToBytes(String(txHex));
  } catch {
    throw new TxError('INVALID', 'the transaction is not hex');
  }
  const tx = fromCore(inspectTx(bytes));
  const own = new Set(ownAddresses);
  const ownStake = new Set(ownStakeAddresses);
  const ownStakeKeys = new Set([...ownStakeKeyHashes].map((h) => h.toLowerCase()));
  const first = [...own][0];
  const net = networkId ?? (first ? (parseAddress(first).ok ? parseAddress(first).value.networkId : 0) : 0);

  const wanted = [...tx.inputs, ...tx.collateral];
  let resolved = [];
  if (resolveInputs && wanted.length) {
    try {
      resolved = (await resolveInputs(wanted)) ?? [];
    } catch {
      resolved = [];
    }
  }
  const byRef = new Map();
  wanted.forEach((i, n) => {
    const r = resolved[n];
    if (r && r.address && r.assets) byRef.set(ref(i), r);
  });
  // A resolver may answer by matching refs instead of by position.
  for (const r of resolved) if (r && r.txHash !== undefined) byRef.set(ref(r), r);

  const net_ = {};
  const unresolved = [];
  const signers = new Set(tx.requiredSigners);
  let ownInputs = 0;
  for (const i of tx.inputs) {
    const u = byRef.get(ref(i));
    if (!u) {
      unresolved.push(ref(i));
      continue;
    }
    if (own.has(u.address)) {
      ownInputs += 1;
      addInto(net_, u.assets, -1n);
      const kh = safeKeyHash(u.address);
      if (kh) signers.add(kh);
    }
  }
  for (const c of tx.collateral) {
    const u = byRef.get(ref(c));
    if (u && own.has(u.address)) {
      const kh = safeKeyHash(u.address);
      if (kh) signers.add(kh);
    }
  }
  for (const o of tx.outputs) if (own.has(o.address)) addInto(net_, o.assets, 1n);
  // The fee is shown on its own: when the wallet's coins pay, take it out of what "leaves".
  if (ownInputs > 0) addInto(net_, { [LOVELACE]: tx.fee }, 1n);
  // Withdrawn rewards and refunded deposits are already in the outputs that come back.
  const withdrawals = tx.withdrawals.map((w) => {
    const mine = ownStake.has(w.rewardAddress);
    return { rewardAddress: w.rewardAddress, amount: String(w.amount), own: mine };
  });
  const stakeAddressOf = (c) => {
    if (c.kind !== 'key') return null;
    const r = encodeRewardAddress(net, c.hash);
    return r.ok ? r.value : null;
  };
  const certs = tx.certificates.map((c) => {
    if (c.type === 'other') return { type: 'other', code: c.code, own: false };
    const stakeAddress = stakeAddressOf(c.credential);
    const mine = (stakeAddress && ownStake.has(stakeAddress)) || ownStakeKeys.has(c.credential.hash);
    if (c.credential.kind === 'key' && !(c.type === 'stakeRegistration' && c.deposit === undefined)) signers.add(c.credential.hash);
    const base = { type: c.type, stakeAddress, own: Boolean(mine) };
    if (c.type === 'stakeRegistration') return { ...base, deposit: c.deposit === undefined ? null : String(c.deposit) };
    if (c.type === 'stakeDeregistration') return { ...base, refund: c.refund === undefined ? null : String(c.refund) };
    if (c.type === 'stakeDelegation') return { ...base, poolKeyHash: c.poolKeyHash };
    return { ...base, drep: c.drep.kind === 'key' || c.drep.kind === 'script' ? `${c.drep.kind}:${c.drep.hash}` : c.drep.kind };
  });
  for (const w of tx.withdrawals) {
    const b = parseAddress(w.rewardAddress);
    if (b.ok && b.value.stakeCredentialHex && (b.value.headerType ?? 14) === 14) signers.add(b.value.stakeCredentialHex);
  }
  const to = tx.outputs.filter((o) => !own.has(o.address)).map((o) => ({ address: o.address, assets: stringAssets(o.assets), datum: o.datum }));
  const notes = [];
  if (unresolved.length) notes.push(`${unresolved.length} of the coins it spends could not be looked up: more may leave your wallet than shown.`);
  if (tx.inputs.length && !ownInputs && !unresolved.length) notes.push('It spends none of your coins.');
  if (tx.scripts) notes.push('It runs smart contracts.');
  if (tx.collateral.length) notes.push('It puts up collateral, taken only if a contract fails.');
  if (tx.governance) notes.push('It votes or makes a governance proposal.');
  if (tx.otherFields.length) notes.push(`It has parts this wallet does not read (body fields ${tx.otherFields.join(', ')}).`);
  if (!tx.isValid) notes.push('It is marked invalid: only its collateral would be taken.');

  return {
    hash: tx.hash,
    leaving: listOf(net_, false),
    receiving: listOf(net_, true),
    fee: String(tx.fee),
    to,
    raw: String(txHex).toLowerCase(),
    certs,
    withdrawals,
    mint: Object.entries(tx.mint).map(([unit, q]) => ({ unit, quantity: String(q) })),
    /** Key hashes that would have to sign (the engine signs with those it holds). */
    signers: [...signers],
    unresolved,
    notes,
    details: {
      inputs: tx.inputs.map(ref),
      collateral: tx.collateral.map(ref),
      referenceInputs: tx.referenceInputs.map(ref),
      ttl: tx.ttl,
      validFrom: tx.validFrom,
      scripts: tx.scripts,
      governance: tx.governance,
      metadata: tx.auxData !== null,
      donation: tx.donation === null ? null : String(tx.donation),
      witnesses: tx.witnesses.length,
    },
  };
}

function safeKeyHash(address) {
  try {
    return paymentKeyHashOf(address) ?? null;
  } catch {
    return null;
  }
}

/** The signed transaction: these witnesses added, every other byte as it was. */
export function addWitnesses(txHex, vkeyWitnesses) {
  return bytesToHex(fromCore(addVkeyWitnesses(hexToBytes(String(txHex)), vkeyWitnesses)));
}

/** A witness set holding these vkey witnesses (what CIP-30 signTx returns). */
export function witnessSetHex(vkeyWitnesses) {
  return bytesToHex(encodeWitnessSet(vkeyWitnesses));
}
