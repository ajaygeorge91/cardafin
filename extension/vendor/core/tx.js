// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George
// generated from src/core/tx.ts by scripts/vendor-core.mjs — do not edit

// Cardano transactions on the wire: just enough of the Conway CDDL to pay
// someone and to mint — inputs, outputs with ada and native tokens, a fee,
// a time limit, tokens minted or burned, the keys that must sign — the
// vkey witnesses and native scripts that authorise it, and its metadata.
//
//   transaction      = [body, witness_set, true, auxiliary_data / null]
//   body             = { 0: [* [tx_id, index]], 1: [* output], 2: fee, ? 3: ttl,
//                        ? 4: [* certificate], ? 5: withdrawals,
//                        ? 7: auxiliary_data_hash, ? 9: mint, ? 14: [* keyhash] }
//                      (certificates and withdrawals: see "staking" below)
//   output           = [address_bytes, coin / [coin, { policy: { name: qty } }]]
//   mint             = { policy: { name: int } }          (negative burns)
//   witness_set      = { ? 0: [* [vkey, signature]], ? 1: [* native_script] }
//   native_script    = [0, keyhash] / [1, [* s]] / [2, [* s]] / [3, n, [* s]]
//                    / [4, slot] (after) / [5, slot] (before)
//   auxiliary_data   = { * label => metadatum }           (Shelley form)
//
// The transaction id is blake2b-256 of the body exactly as encoded, so the
// body is kept as bytes from the moment it is built: a wallet signs those
// bytes, and the transaction that is submitted carries them unchanged.
//
// Its own CBOR, separate from ./cbor.ts (which is COSE's deliberately small
// subset): amounts need 64-bit integers, and sets may arrive as tag 258.

import { decodeBech32, encodeBech32 } from "./address.js";
                                          
import { bytesToHex, hexToBytes, LOVELACE } from "./assets.js";
import { blake2b, blake2b224 } from "./blake2b.js";
import { fail } from "./errors.js";
                                               
                                                       
                                          
import { ok } from "./result.js";

                                                              
                                                           

// --- staking (Conway) -----------------------------------------------------------------------
//
//   ? 4: certificates = [* certificate]                    (a set: may arrive as tag 258)
//   ? 5: withdrawals  = { + reward_account => coin }
//   certificate      = [0, cred]              stake_registration   (legacy: deposit implied)
//                    / [1, cred]              stake_deregistration (legacy: refund implied)
//                    / [2, cred, pool_keyhash] stake_delegation
//                    / [7, cred, coin]        reg_cert   (the deposit, stated)
//                    / [8, cred, coin]        unreg_cert (the refund, stated)
//                    / [9, cred, drep]        vote_deleg_cert
//   cred             = [0, addr_keyhash] / [1, script_hash]
//   drep             = [0, addr_keyhash] / [1, script_hash] / [2] (always abstain) / [3] (always no confidence)
//   reward_account   = 29 bytes: header 0xe0 | network (key) or 0xf0 | network (script), then the hash

                                                                       
                                                                                                             

                         
                                                                                                                                      
                                                                                
                                                                                                                      
                                                                                 
                                                                                 
                                                                        

                                                                   

                      
                    
                      
              
                                                                               
                            
                                                                                    
               
                                                           
                       
                                                                
                
                                                                  
                               
                                                                                         
                             
  

                                                              

// --- a small CBOR for transactions --------------------------------------------------------

                                                                                              
                                              
                                            

function headBytes(major        , n        )           {
  const m = major << 5;
  if (n < 24n) return [m | Number(n)];
  if (n < 0x100n) return [m | 24, Number(n)];
  if (n < 0x10000n) return [m | 25, Number(n >> 8n), Number(n & 0xffn)];
  if (n < 0x100000000n) return [m | 26, ...[24n, 16n, 8n, 0n].map((s) => Number((n >> s) & 0xffn))];
  if (n < 1n << 64n) return [m | 27, ...[56n, 48n, 40n, 32n, 24n, 16n, 8n, 0n].map((s) => Number((n >> s) & 0xffn))];
  throw new RangeError("CBOR integer beyond 64 bits");
}

function write(v      , out          )       {
  if (typeof v === "bigint") {
    if (v >= 0n) out.push(...headBytes(0, v));
    else out.push(...headBytes(1, -1n - v));
  } else if (typeof v === "string") {
    const b = new TextEncoder().encode(v);
    out.push(...headBytes(3, BigInt(b.length)), ...b);
  } else if (v instanceof Uint8Array) {
    out.push(...headBytes(2, BigInt(v.length)), ...v);
  } else if (typeof v === "boolean") {
    out.push(v ? 0xf5 : 0xf4);
  } else if (v === null) {
    out.push(0xf6);
  } else if (Array.isArray(v)) {
    out.push(...headBytes(4, BigInt(v.length)));
    for (const item of v) write(item, out);
  } else if ("map" in v) {
    out.push(...headBytes(5, BigInt(v.map.length)));
    for (const [k, val] of v.map) {
      write(k, out);
      write(val, out);
    }
  } else {
    out.push(...headBytes(6, BigInt(v.tag)));
    write(v.value, out);
  }
}

function encode(v      )             {
  const out           = [];
  write(v, out);
  return Uint8Array.from(out);
}

class TxCborError extends Error {}

                                                           

function read(bytes            , pos        , depth        )          {
  if (depth > 24) throw new TxCborError("nested too deeply");
  if (pos >= bytes.length) throw new TxCborError("unexpected end");
  const start = pos;
  const first = bytes[pos++] ;
  const major = first >> 5;
  const info = first & 0x1f;
  let arg        ;
  if (info < 24) arg = BigInt(info);
  else if (info <= 27) {
    const len = 1 << (info - 24);
    if (pos + len > bytes.length) throw new TxCborError("unexpected end");
    arg = 0n;
    for (let i = 0; i < len; i++) arg = (arg << 8n) | BigInt(bytes[pos++] );
  } else throw new TxCborError(info === 31 ? "indefinite lengths are not accepted" : "reserved length");
  const n = () => {
    if (arg > BigInt(bytes.length)) throw new TxCborError("length beyond the input");
    return Number(arg);
  };
  switch (major) {
    case 0:
      return { value: arg, start, end: pos };
    case 1:
      return { value: -1n - arg, start, end: pos };
    case 2: {
      const len = n();
      if (pos + len > bytes.length) throw new TxCborError("unexpected end");
      return { value: bytes.slice(pos, pos + len), start, end: pos + len };
    }
    case 3: {
      const len = n();
      if (pos + len > bytes.length) throw new TxCborError("unexpected end");
      return { value: new TextDecoder("utf-8", { fatal: true }).decode(bytes.slice(pos, pos + len)), start, end: pos + len };
    }
    case 4: {
      const items         = [];
      for (let i = 0, len = n(); i < len; i++) {
        const d = read(bytes, pos, depth + 1);
        items.push(d.value);
        pos = d.end;
      }
      return { value: items, start, end: pos };
    }
    case 5: {
      const entries                 = [];
      for (let i = 0, len = n(); i < len; i++) {
        const k = read(bytes, pos, depth + 1);
        const v = read(bytes, k.end, depth + 1);
        entries.push([k.value, v.value]);
        pos = v.end;
      }
      return { value: { map: entries }, start, end: pos };
    }
    case 6: {
      const inner = read(bytes, pos, depth + 1);
      return { value: { tag: Number(arg), value: inner.value }, start, end: inner.end };
    }
    default:
      if (info === 20) return { value: false, start, end: pos };
      if (info === 21) return { value: true, start, end: pos };
      if (info === 22) return { value: null, start, end: pos };
      throw new TxCborError("unsupported simple value or float");
  }
}

const isMap = (v                  )                      => typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array) && "map" in v;
const isTag = (v                  )               => typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array) && "tag" in v;
/** A set: a plain array, or one under tag 258. */
const setItems = (v                  )                     => (Array.isArray(v) ? v : isTag(v) && v.tag === 258 && Array.isArray(v.value) ? v.value : undefined);
const mapGet = (m                , key        )                   => m.map.find(([k]) => k === BigInt(key))?.[1];

// --- addresses and values -----------------------------------------------------------------

export function addressToBytes(address        )             {
  const d = decodeBech32(address);
  if (!d.ok) throw d.error;
  return d.value.data;
}

export function addressFromBytes(bytes            )         {
  const header = bytes[0] ?? 0;
  const type = header >> 4;
  const networkId = header & 0x0f;
  const hrp = type === 14 || type === 15 ? (networkId === 1 ? "stake" : "stake_test") : networkId === 1 ? "addr" : "addr_test";
  const r = encodeBech32(hrp, bytes);
  if (!r.ok) throw r.error;
  return r.value;
}

/** The payment key hash of a key-hash base or enterprise address, or undefined (scripts, others). */
export function paymentKeyHashOf(address        )                     {
  const bytes = addressToBytes(address);
  const type = (bytes[0] ?? 0) >> 4;
  // 0: base (key, key), 2: base (key, script), 4: pointer (key), 6: enterprise (key).
  if (type === 0 || type === 2 || type === 4 || type === 6) return bytesToHex(bytes.slice(1, 29));
  return undefined;
}

/** Policies in canonical order (shorter first, then bytewise), as the ledger's tools write them. */
function canonical(a            , b            )         {
  if (a.length !== b.length) return a.length - b.length;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]  - b[i] ;
  return 0;
}

function encodeValue(assets        )       {
  const coin = assets[LOVELACE] ?? 0n;
  const byPolicy = new Map                            ();
  for (const [unit, qty] of Object.entries(assets)) {
    if (unit === LOVELACE || qty === 0n) continue;
    const policy = unit.slice(0, 56);
    byPolicy.set(policy, [...(byPolicy.get(policy) ?? []), [unit.slice(56), qty]]);
  }
  if (byPolicy.size === 0) return coin;
  const policies = [...byPolicy.keys()].map(hexToBytes).sort(canonical);
  const multi                 = {
    map: policies.map((p) => {
      const names = byPolicy.get(bytesToHex(p)) .map(([n, q]) => [hexToBytes(n), q]         ).sort((a, b) => canonical(a[0], b[0]));
      return [p, { map: names.map(([n, q]) => [n, q]                ) }]                ;
    }),
  };
  return [coin, multi];
}

function decodeValue(v      )         {
  if (typeof v === "bigint") return { [LOVELACE]: v };
  if (!Array.isArray(v) || typeof v[0] !== "bigint" || !isMap(v[1])) throw new TxCborError("an output value is a coin, or [coin, multiasset]");
  const assets         = { [LOVELACE]: v[0] };
  for (const [policy, names] of v[1].map) {
    if (!(policy instanceof Uint8Array) || policy.length !== 28 || !isMap(names)) throw new TxCborError("a malformed multiasset");
    for (const [name, qty] of names.map) {
      if (!(name instanceof Uint8Array) || name.length > 32 || typeof qty !== "bigint" || qty <= 0n) throw new TxCborError("a malformed asset");
      assets[bytesToHex(policy) + bytesToHex(name)] = qty;
    }
  }
  return assets;
}

// --- the body, the witnesses, the transaction -------------------------------------------------

export function encodeOutput(o          )             {
  return encode([addressToBytes(o.address), encodeValue(o.assets)]);
}

/** The body's bytes — what is hashed, and what every signature is over. */
export function encodeTxBody(body        )             {
  const entries                 = [
    [0n, body.inputs.map((i) => [hexToBytes(i.txHash), BigInt(i.outputIndex)])],
    [1n, body.outputs.map((o) => [addressToBytes(o.address), encodeValue(o.assets)])],
    [2n, body.fee],
  ];
  if (body.ttl !== undefined) entries.push([3n, BigInt(body.ttl)]);
  if (body.certificates && body.certificates.length > 0) entries.push([4n, body.certificates.map(certificateCbor)]);
  if (body.withdrawals && body.withdrawals.length > 0) entries.push([5n, withdrawalsCbor(body.withdrawals)]);
  if (body.auxDataHash !== undefined) entries.push([7n, hexToBytes(body.auxDataHash)]);
  if (body.mint && Object.values(body.mint).some((q) => q !== 0n)) entries.push([9n, encodeMint(body.mint)]);
  if (body.requiredSigners.length > 0) entries.push([14n, body.requiredSigners.map(hexToBytes)]);
  return encode({ map: entries });
}

// --- certificates and withdrawals --------------------------------------------------------------

function hash28(hex        , what        )             {
  const b = hexToBytes(hex);
  if (b.length !== 28) throw new RangeError(`${what} is a 28-byte hash`);
  return b;
}

const credentialCbor = (c                 )       => [c.kind === "key" ? 0n : 1n, hash28(c.hash, "a stake credential")];

function drepCbor(d      )       {
  if (d.kind === "abstain") return [2n];
  if (d.kind === "noConfidence") return [3n];
  return [d.kind === "key" ? 0n : 1n, hash28(d.hash, "a DRep")];
}

function certificateCbor(c             )       {
  switch (c.type) {
    case "stakeRegistration":
      return c.deposit === undefined ? [0n, credentialCbor(c.credential)] : [7n, credentialCbor(c.credential), c.deposit];
    case "stakeDeregistration":
      return c.refund === undefined ? [1n, credentialCbor(c.credential)] : [8n, credentialCbor(c.credential), c.refund];
    case "stakeDelegation":
      return [2n, credentialCbor(c.credential), hash28(c.poolKeyHash, "a pool id")];
    case "voteDelegation":
      return [9n, credentialCbor(c.credential), drepCbor(c.drep)];
  }
}

/** A certificate's CBOR, as it sits in a body's list (for tests and tools). */
export function encodeCertificate(c             )             {
  return encode(certificateCbor(c));
}

function credentialFromCbor(v                  )                  {
  if (!Array.isArray(v) || v.length !== 2 || (v[0] !== 0n && v[0] !== 1n) || !(v[1] instanceof Uint8Array) || v[1].length !== 28) {
    throw new TxCborError("a credential is [0 | 1, 28-byte hash]");
  }
  return { kind: v[0] === 0n ? "key" : "script", hash: bytesToHex(v[1]) };
}

function drepFromCbor(v                  )       {
  if (Array.isArray(v) && v.length === 1 && v[0] === 2n) return { kind: "abstain" };
  if (Array.isArray(v) && v.length === 1 && v[0] === 3n) return { kind: "noConfidence" };
  return credentialFromCbor(v);
}

/** A certificate this codec knows, or undefined (pools, governance, the combined Conway forms). */
function certificateFromCbor(v      )                          {
  if (!Array.isArray(v) || typeof v[0] !== "bigint") throw new TxCborError("a certificate is a list that starts with its type");
  const coin = (x                  ) => {
    if (typeof x !== "bigint" || x < 0n) throw new TxCborError("a certificate's deposit is a coin");
    return x;
  };
  switch (v[0]) {
    case 0n:
      return { type: "stakeRegistration", credential: credentialFromCbor(v[1]) };
    case 1n:
      return { type: "stakeDeregistration", credential: credentialFromCbor(v[1]) };
    case 2n:
      if (!(v[2] instanceof Uint8Array) || v[2].length !== 28) throw new TxCborError("a delegation names a 28-byte pool id");
      return { type: "stakeDelegation", credential: credentialFromCbor(v[1]), poolKeyHash: bytesToHex(v[2]) };
    case 7n:
      return { type: "stakeRegistration", credential: credentialFromCbor(v[1]), deposit: coin(v[2]) };
    case 8n:
      return { type: "stakeDeregistration", credential: credentialFromCbor(v[1]), refund: coin(v[2]) };
    case 9n:
      return { type: "voteDelegation", credential: credentialFromCbor(v[1]), drep: drepFromCbor(v[2]) };
    default:
      return undefined;
  }
}

/** The bytes of a reward account (a stake address), checked to be one. */
export function rewardAccountBytes(rewardAddress        )             {
  const b = addressToBytes(rewardAddress);
  const type = (b[0] ?? 0) >> 4;
  if ((type !== 14 && type !== 15) || b.length !== 29) throw new RangeError(`${rewardAddress} is not a stake address`);
  return b;
}

/** The stake credential of a stake address. */
export function stakeCredentialOf(rewardAddress        )                  {
  const b = rewardAccountBytes(rewardAddress);
  return { kind: (b[0]  >> 4) === 14 ? "key" : "script", hash: bytesToHex(b.slice(1)) };
}

function withdrawalsCbor(ws                       )       {
  const entries = ws.map((w) => [rewardAccountBytes(w.rewardAddress), w.amount]         ).sort((a, b) => canonical(a[0], b[0]));
  for (let i = 1; i < entries.length; i++) if (canonical(entries[i - 1] [0], entries[i] [0]) === 0) throw new RangeError("a reward account is withdrawn from twice");
  return { map: entries.map(([k, v]) => [k, v]                ) };
}

function withdrawalsFromCbor(v                  )               {
  if (!isMap(v)) throw new TxCborError("withdrawals are a map of reward accounts");
  return v.map.map(([k, amount]) => {
    if (!(k instanceof Uint8Array) || k.length !== 29 || typeof amount !== "bigint" || amount < 0n) throw new TxCborError("a withdrawal is reward account => coin");
    return { rewardAddress: addressFromBytes(k), amount };
  });
}

/** A pool's 28-byte key hash from its bech32 id ("pool1…"), or from the hash itself. */
export function poolKeyHashOf(poolId        )         {
  if (/^[0-9a-f]{56}$/i.test(poolId)) return poolId.toLowerCase();
  const d = decodeBech32(poolId);
  if (!d.ok) throw d.error;
  if (d.value.hrp !== "pool" || d.value.data.length !== 28) throw new RangeError(`${poolId} is not a pool id`);
  return bytesToHex(d.value.data);
}

/** The bech32 id ("pool1…") of a pool's key hash. */
export function poolIdOf(poolKeyHash        )         {
  const r = encodeBech32("pool", hash28(poolKeyHash, "a pool id"));
  if (!r.ok) throw r.error;
  return r.value;
}

/**
 * The stake credentials that must sign for these certificates and
 * withdrawals (key credentials only: a script credential is satisfied by its
 * script, which this codec does not carry). The legacy registration (0) asks
 * for no signature; every other certificate here does.
 */
export function stakeSignersOf(certificates                         = [], withdrawals                        = [])           {
  const out = new Set        ();
  for (const c of certificates) {
    if (c.type === "stakeRegistration" && c.deposit === undefined) continue;
    if (c.credential.kind === "key") out.add(c.credential.hash);
  }
  for (const w of withdrawals) {
    const cred = stakeCredentialOf(w.rewardAddress);
    if (cred.kind === "key") out.add(cred.hash);
  }
  return [...out];
}

/**
 * What certificates lock up and hand back. A legacy certificate (0 or 1)
 * does not state its amount: the protocol's key deposit applies.
 */
export function depositsOf(certificates                         = [], keyDeposit        )                                      {
  let deposit = 0n;
  let refund = 0n;
  for (const c of certificates) {
    if (c.type === "stakeRegistration") deposit += c.deposit ?? keyDeposit;
    if (c.type === "stakeDeregistration") refund += c.refund ?? keyDeposit;
  }
  return { deposit, refund };
}

function encodeMint(mint        )       {
  const byPolicy = new Map                            ();
  for (const [unit, qty] of Object.entries(mint)) {
    if (unit === LOVELACE || qty === 0n) continue;
    byPolicy.set(unit.slice(0, 56), [...(byPolicy.get(unit.slice(0, 56)) ?? []), [unit.slice(56), qty]]);
  }
  const policies = [...byPolicy.keys()].map(hexToBytes).sort(canonical);
  return {
    map: policies.map((p) => {
      const names = byPolicy.get(bytesToHex(p)) .map(([n, q]) => [hexToBytes(n), q]         ).sort((a, b) => canonical(a[0], b[0]));
      return [p, { map: names.map(([n, q]) => [n, q]                ) }]                ;
    }),
  };
}

function decodeMint(v      )         {
  if (!isMap(v)) throw new TxCborError("mint is a map of policies");
  const out         = {};
  for (const [policy, names] of v.map) {
    if (!(policy instanceof Uint8Array) || policy.length !== 28 || !isMap(names)) throw new TxCborError("a malformed mint");
    for (const [name, qty] of names.map) {
      if (!(name instanceof Uint8Array) || name.length > 32 || typeof qty !== "bigint" || qty === 0n) throw new TxCborError("a malformed minted asset");
      out[bytesToHex(policy) + bytesToHex(name)] = qty;
    }
  }
  return out;
}

// --- native scripts: the policies tokens are minted under --------------------------------------

function scriptCbor(s              )       {
  switch (s.type) {
    case "sig":
      return [0n, hexToBytes(s.keyHash)];
    case "all":
      return [1n, s.scripts.map(scriptCbor)];
    case "any":
      return [2n, s.scripts.map(scriptCbor)];
    case "atLeast":
      return [3n, BigInt(s.required), s.scripts.map(scriptCbor)];
    case "after":
      return [4n, BigInt(s.slot)];
    case "before":
      return [5n, BigInt(s.slot)];
  }
}

function scriptFromCbor(c      , depth = 0)               {
  if (depth > 16 || !Array.isArray(c) || typeof c[0] !== "bigint") throw new TxCborError("a malformed native script");
  const list = (v                  ) => {
    const items = setItems(v);
    if (!items) throw new TxCborError("a native script list is an array");
    return items.map((x) => scriptFromCbor(x, depth + 1));
  };
  switch (c[0]) {
    case 0n:
      if (!(c[1] instanceof Uint8Array) || c[1].length !== 28) throw new TxCborError("a sig script names a 28-byte key hash");
      return { type: "sig", keyHash: bytesToHex(c[1]) };
    case 1n:
      return { type: "all", scripts: list(c[1]) };
    case 2n:
      return { type: "any", scripts: list(c[1]) };
    case 3n:
      if (typeof c[1] !== "bigint") throw new TxCborError("an atLeast script names how many");
      return { type: "atLeast", required: Number(c[1]), scripts: list(c[2]) };
    case 4n:
    case 5n:
      if (typeof c[1] !== "bigint") throw new TxCborError("a time lock names a slot");
      return { type: c[0] === 4n ? "after" : "before", slot: Number(c[1]) };
    default:
      throw new TxCborError("an unknown native script type");
  }
}

/** A native script's CBOR, as it sits in a witness set. */
export function encodeNativeScript(script              )             {
  return encode(scriptCbor(script));
}

/** The policy id of a native script: blake2b-224 of a 0x00 tag byte followed by its CBOR. */
export function policyIdOf(script              )         {
  return bytesToHex(blake2b224(Uint8Array.from([0, ...encodeNativeScript(script)])));
}

/**
 * Does a native script allow this transaction? `signed` are the key hashes
 * that signed; `ttl` is the transaction's invalid_hereafter. `after` needs a
 * validity start, which this codec does not write, so it never passes.
 */
export function scriptAllows(script              , signed                     , ttl                    )          {
  switch (script.type) {
    case "sig":
      return signed.has(script.keyHash);
    case "before":
      return ttl !== undefined && ttl <= script.slot;
    case "after":
      return false;
    case "all":
      return script.scripts.every((s) => scriptAllows(s, signed, ttl));
    case "any":
      return script.scripts.some((s) => scriptAllows(s, signed, ttl));
    case "atLeast":
      return script.scripts.filter((s) => scriptAllows(s, signed, ttl)).length >= script.required;
  }
}

// --- metadata ------------------------------------------------------------------------------------

function metadatumCbor(m           )       {
  if (typeof m === "bigint") return m;
  if (typeof m === "string") {
    if (new TextEncoder().encode(m).length > 64) throw new RangeError("a metadata string is at most 64 bytes: split it into a list");
    return m;
  }
  if (Array.isArray(m)) return m.map(metadatumCbor);
  return { map: Object.entries(m).map(([k, v]) => [k, metadatumCbor(v)]                ) };
}

/** Transaction metadata (auxiliary data, Shelley form): label → metadatum. */
export function encodeAuxiliaryData(entries                                                )             {
  return encode({ map: entries.map((e) => [BigInt(e.label), metadatumCbor(e.value)]                ) });
}

export function auxiliaryDataHash(auxData            )         {
  return bytesToHex(blake2b(auxData, 32));
}

/** Read metadata back as plain values: text, bigint, lists and maps (keys as text). */
export function decodeAuxiliaryData(bytes            )                               {
  try {
    const d = read(bytes, 0, 0);
    if (d.end !== bytes.length || !isMap(d.value)) return fail("INVALID_REQUEST", "metadata is a map of labels");
    const plain = (c      )          => {
      if (Array.isArray(c)) return c.map(plain);
      if (isMap(c)) return Object.fromEntries(c.map.map(([k, v]) => [k instanceof Uint8Array ? bytesToHex(k) : String(k), plain(v)]));
      if (c instanceof Uint8Array) return bytesToHex(c);
      return c;
    };
    return ok(new Map(d.value.map.map(([k, v]) => [Number(k), plain(v)])));
  } catch (e) {
    if (e instanceof TxCborError || e instanceof TypeError) return fail("INVALID_REQUEST", `malformed metadata: ${e.message}`);
    throw e;
  }
}

export function txHash(bodyBytes            )         {
  return bytesToHex(blake2b(bodyBytes, 32));
}

export function encodeWitnessSet(witnesses                        , nativeScripts                          = [])             {
  const entries                 = [];
  if (witnesses.length) entries.push([0n, witnesses.map((w) => [hexToBytes(w.vkey), hexToBytes(w.signature)])]);
  if (nativeScripts.length) entries.push([1n, nativeScripts.map(scriptCbor)]);
  return encode({ map: entries });
}

                                                                                         

/** A whole transaction around a body's exact bytes. */
export function encodeTx(bodyBytes            , witnesses                        , extras           = {})             {
  const witnessBytes = encodeWitnessSet(witnesses, extras.nativeScripts ?? []);
  const out = [0x84, ...bodyBytes, ...witnessBytes, 0xf5, ...(extras.auxData ?? [0xf6])];
  return Uint8Array.from(out);
}

export function decodeWitnessSet(bytes            )                        {
  try {
    const d = read(bytes, 0, 0);
    if (d.end !== bytes.length || !isMap(d.value)) return fail("INVALID_REQUEST", "a witness set is a CBOR map");
    const list = mapGet(d.value, 0);
    if (list === undefined) return ok([]);
    const items = setItems(list);
    if (!items) return fail("INVALID_REQUEST", "vkey witnesses must be a list");
    const out                = [];
    for (const w of items) {
      if (!Array.isArray(w) || !(w[0] instanceof Uint8Array) || !(w[1] instanceof Uint8Array) || w[0].length !== 32 || w[1].length !== 64) {
        return fail("INVALID_REQUEST", "a vkey witness is [32-byte key, 64-byte signature]");
      }
      out.push({ vkey: bytesToHex(w[0]), signature: bytesToHex(w[1]) });
    }
    return ok(out);
  } catch (e) {
    if (e instanceof TxCborError || e instanceof TypeError) return fail("INVALID_REQUEST", `malformed witness set: ${e.message}`);
    throw e;
  }
}

/**
 * The signatures someone brings back: a witness set (what CIP-30 signTx
 * returns) or a whole signed transaction (what other tools produce), whose
 * witness set is taken.
 */
export function witnessesFrom(bytes            )                        {
  if (bytes[0] === 0x84) {
    try {
      const top = read(bytes, 0, 0);
      if (Array.isArray(top.value) && top.value.length === 4) return decodeWitnessSet(encode(top.value[1] ));
    } catch (e) {
      if (e instanceof TxCborError || e instanceof TypeError) return fail("INVALID_REQUEST", `malformed transaction: ${e.message}`);
      throw e;
    }
  }
  return decodeWitnessSet(bytes);
}

                         
               
                        
                           
                                
                                             
                             
               
  

/** Read a transaction, keeping the body's bytes as they came. Anything beyond payments, native-script mints and stake certificates and withdrawals is refused (`inspectTx` reads anything). */
export function decodeTx(bytes            )                    {
  try {
    const top = read(bytes, 0, 0);
    if (top.end !== bytes.length || !Array.isArray(top.value) || top.value.length !== 4) return fail("INVALID_REQUEST", "a transaction is [body, witnesses, valid, auxiliary data]");
    // Where the body sits inside the outer array: right after its one-byte head.
    const bodySpan = read(bytes, 1, 1);
    const bodyBytes = bytes.slice(bodySpan.start, bodySpan.end);
    const body = bodySpan.value;
    if (!isMap(body)) return fail("INVALID_REQUEST", "a transaction body is a map");
    for (const [k] of body.map) {
      if (k !== 0n && k !== 1n && k !== 2n && k !== 3n && k !== 4n && k !== 5n && k !== 7n && k !== 9n && k !== 14n) return fail("INVALID_REQUEST", `transaction body field ${String(k)} is not supported here`);
    }
    const inputs = (setItems(mapGet(body, 0)) ?? []).map((i) => {
      if (!Array.isArray(i) || !(i[0] instanceof Uint8Array) || i[0].length !== 32 || typeof i[1] !== "bigint") throw new TxCborError("an input is [tx id, index]");
      return { txHash: bytesToHex(i[0]), outputIndex: Number(i[1]) };
    });
    const rawOutputs = mapGet(body, 1);
    if (!Array.isArray(rawOutputs)) return fail("INVALID_REQUEST", "outputs must be a list");
    const outputs = rawOutputs.map((o) => {
      if (Array.isArray(o) && o[0] instanceof Uint8Array && o.length === 2) return { address: addressFromBytes(o[0]), assets: decodeValue(o[1] ) };
      if (isMap(o)) {
        const a = mapGet(o, 0);
        const v = mapGet(o, 1);
        if (a instanceof Uint8Array && v !== undefined && o.map.length === 2) return { address: addressFromBytes(a), assets: decodeValue(v) };
      }
      throw new TxCborError("only plain outputs (an address and a value) are supported");
    });
    const fee = mapGet(body, 2);
    if (typeof fee !== "bigint") return fail("INVALID_REQUEST", "the fee must be a number");
    const signers = (setItems(mapGet(body, 14)) ?? []).map((s) => {
      if (!(s instanceof Uint8Array) || s.length !== 28) throw new TxCborError("a required signer is a 28-byte key hash");
      return bytesToHex(s);
    });
    const witnessSet = top.value[1];
    const witnesses = decodeWitnessSet(encode(witnessSet ));
    if (!witnesses.ok) return witnesses;
    const nativeScripts = isMap(witnessSet) ? (setItems(mapGet(witnessSet, 1)) ?? []).map((c) => scriptFromCbor(c)) : [];
    const ttl = mapGet(body, 3);
    if (ttl !== undefined && typeof ttl !== "bigint") return fail("INVALID_REQUEST", "the ttl must be a slot number");
    const auxHash = mapGet(body, 7);
    if (auxHash !== undefined && (!(auxHash instanceof Uint8Array) || auxHash.length !== 32)) return fail("INVALID_REQUEST", "the metadata hash is 32 bytes");
    const mint = mapGet(body, 9);
    const rawCerts = mapGet(body, 4);
    const certificates                = [];
    if (rawCerts !== undefined) {
      const items = setItems(rawCerts);
      if (!items) return fail("INVALID_REQUEST", "certificates must be a list");
      for (const c of items) {
        const cert = certificateFromCbor(c);
        if (!cert) return fail("INVALID_REQUEST", `certificate type ${String((c          )[0])} is not supported here`);
        certificates.push(cert);
      }
    }
    const rawWithdrawals = mapGet(body, 5);
    // The CDDL says { + reward_account => coin }: an empty map is not a Conway body.
    if (isMap(rawWithdrawals) && rawWithdrawals.map.length === 0) return fail("INVALID_REQUEST", "transaction body field 5 is not supported here when empty: withdrawals name at least one account");
    if (Array.isArray(rawCerts) && rawCerts.length === 0) return fail("INVALID_REQUEST", "transaction body field 4 is not supported here when empty: certificates are a non-empty list");
    const withdrawals = rawWithdrawals === undefined ? [] : withdrawalsFromCbor(rawWithdrawals);
    // The metadata, as its exact bytes: after the body, the witness set and the validity flag.
    const witnessSpan = read(bytes, bodySpan.end, 1);
    const validSpan = read(bytes, witnessSpan.end, 1);
    const auxSpan = read(bytes, validSpan.end, 1);
    const auxData = auxSpan.value === null ? null : bytes.slice(auxSpan.start, auxSpan.end);
    return ok({
      body: {
        inputs,
        outputs,
        fee,
        requiredSigners: signers,
        ...(ttl !== undefined ? { ttl: Number(ttl) } : {}),
        ...(auxHash instanceof Uint8Array ? { auxDataHash: bytesToHex(auxHash) } : {}),
        ...(mint !== undefined ? { mint: decodeMint(mint) } : {}),
        ...(rawCerts !== undefined ? { certificates } : {}),
        ...(rawWithdrawals !== undefined ? { withdrawals } : {}),
      },
      bodyBytes,
      witnesses: witnesses.value,
      nativeScripts,
      auxData,
      hash: txHash(bodyBytes),
    });
  } catch (e) {
    if (e instanceof TxCborError || e instanceof TypeError || e instanceof RangeError) return fail("INVALID_REQUEST", `malformed transaction: ${e.message}`);
    throw e;
  }
}

/** The hash a vkey is known by in an address. */
export const keyHashOf = (vkeyHex        )         => bytesToHex(blake2b224(hexToBytes(vkeyHex)));

// --- any transaction, read for a person to approve ------------------------------------------------
//
// `decodeTx` refuses what this codec cannot build, which is right for the
// test network. A wallet asked by a site to sign must instead read whatever
// it is given — scripts, datums, collateral, governance — say plainly what
// it understood, and leave the rest as bytes. Parts it does not interpret
// are skipped by a reader that tolerates indefinite lengths (Plutus data
// uses them), never decoded.

function skip(bytes            , pos        , depth = 0)         {
  if (depth > 64) throw new TxCborError("nested too deeply");
  if (pos >= bytes.length) throw new TxCborError("unexpected end");
  const first = bytes[pos++] ;
  const major = first >> 5;
  const info = first & 0x1f;
  const untilBreak = (pairs         )         => {
    for (;;) {
      if (pos >= bytes.length) throw new TxCborError("unexpected end");
      if (bytes[pos] === 0xff) return pos + 1;
      pos = skip(bytes, pos, depth + 1);
      if (pairs) pos = skip(bytes, pos, depth + 1);
    }
  };
  if (info === 31) {
    if (major === 2 || major === 3 || major === 4) return untilBreak(false);
    if (major === 5) return untilBreak(true);
    throw new TxCborError("an unexpected break");
  }
  let arg = 0n;
  if (info < 24) arg = BigInt(info);
  else if (info <= 27) {
    const len = 1 << (info - 24);
    if (pos + len > bytes.length) throw new TxCborError("unexpected end");
    for (let i = 0; i < len; i++) arg = (arg << 8n) | BigInt(bytes[pos++] );
  } else throw new TxCborError("reserved length");
  switch (major) {
    case 2:
    case 3:
      if (arg > BigInt(bytes.length - pos)) throw new TxCborError("unexpected end");
      return pos + Number(arg);
    case 4:
    case 5: {
      const n = Number(arg) * (major === 5 ? 2 : 1);
      if (n > bytes.length - pos) throw new TxCborError("length beyond the input");
      for (let i = 0; i < n; i++) pos = skip(bytes, pos, depth + 1);
      return pos;
    }
    case 6:
      return skip(bytes, pos, depth + 1);
    default:
      return pos;
  }
}

/** The spans of [body, witness set, valid, auxiliary data] in a whole transaction. */
function txSpans(bytes            )                                                                                  {
  if (bytes[0] !== 0x84) throw new TxCborError("a transaction is [body, witnesses, valid, auxiliary data]");
  const bodyEnd = skip(bytes, 1);
  const witEnd = skip(bytes, bodyEnd);
  const validEnd = skip(bytes, witEnd);
  const auxEnd = skip(bytes, validEnd);
  if (auxEnd !== bytes.length) throw new TxCborError("bytes after the transaction");
  return { body: [1, bodyEnd], witnesses: [bodyEnd, witEnd], rest: [witEnd, auxEnd] };
}

/** A definite or indefinite map's entries, as spans: [keyStart, valueStart, valueEnd]. */
function mapSpans(bytes            , start        , end        )                             {
  const first = bytes[start] ;
  if (first >> 5 !== 5) throw new TxCborError("expected a map");
  const info = first & 0x1f;
  let pos = start + 1;
  let count = Infinity;
  if (info < 24) count = info;
  else if (info <= 27) {
    const len = 1 << (info - 24);
    count = 0;
    for (let i = 0; i < len; i++) count = count * 256 + bytes[pos++] ;
  } else if (info !== 31) throw new TxCborError("reserved length");
  const out                             = [];
  while (out.length < count) {
    if (count === Infinity && bytes[pos] === 0xff) break;
    const k = pos;
    const v = skip(bytes, k);
    pos = skip(bytes, v);
    out.push([k, v, pos]);
  }
  if (pos + (count === Infinity ? 1 : 0) !== end) throw new TxCborError("a map's length does not match its contents");
  return out;
}

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes            )         {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = "";
  while (n > 0n) {
    out = BASE58[Number(n % 58n)]  + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = "1" + out;
  }
  return out;
}

/** Any address's text form: bech32 for Shelley addresses, base58 for Byron ones. */
export function anyAddressFromBytes(bytes            )         {
  const type = (bytes[0] ?? 0) >> 4;
  // A Byron address is CBOR ([tag 24 bytes, crc]): its first byte is an array head, 0x82.
  if (type === 8) return base58(bytes);
  return addressFromBytes(bytes);
}

                                                                                
                                                                                 

                           
               
                        
                    
                             
              
                     
                           
               
                                       
                            
                            
                        
                                           
                                 
                             
                          
                                                                                                   
                   
                                                             
                      
                                                                               
                        
                           
                   
                             
  

function inputsFrom(v                  )            {
  if (v === undefined) return [];
  const items = setItems(v);
  if (!items) throw new TxCborError("inputs are a list");
  return items.map((i) => {
    if (!Array.isArray(i) || !(i[0] instanceof Uint8Array) || i[0].length !== 32 || typeof i[1] !== "bigint") throw new TxCborError("an input is [tx id, index]");
    return { txHash: bytesToHex(i[0]), outputIndex: Number(i[1]) };
  });
}

function inspectOutput(bytes            , start        , end        )                  {
  const first = bytes[start] ;
  if (first >> 5 === 4) {
    // [address, value] or the Alonzo [address, value, datum_hash]
    let pos = start + 1;
    const n = first & 0x1f;
    if (n < 2 || n > 3) throw new TxCborError("an output list is [address, value, ? datum hash]");
    const a = read(bytes, pos, 2);
    pos = a.end;
    const v = read(bytes, pos, 2);
    if (!(a.value instanceof Uint8Array)) throw new TxCborError("an output's address is bytes");
    return { address: anyAddressFromBytes(a.value), assets: decodeValue(v.value), datum: n === 3, scriptRef: false };
  }
  let address                    ;
  let assets                    ;
  let datum = false;
  let scriptRef = false;
  for (const [k, v, e] of mapSpans(bytes, start, end)) {
    const key = read(bytes, k, 2).value;
    if (key === 0n) {
      const a = read(bytes, v, 2).value;
      if (!(a instanceof Uint8Array)) throw new TxCborError("an output's address is bytes");
      address = anyAddressFromBytes(a);
    } else if (key === 1n) assets = decodeValue(read(bytes, v, 2).value);
    else if (key === 2n) datum = true;
    else if (key === 3n) scriptRef = true;
    void e;
  }
  if (address === undefined || assets === undefined) throw new TxCborError("an output names an address and a value");
  return { address, assets, datum, scriptRef };
}

function outputsFrom(bytes            , start        , end        )                    {
  const first = bytes[start] ;
  if (first >> 5 !== 4) throw new TxCborError("outputs are a list");
  const info = first & 0x1f;
  let pos = start + 1;
  let count = Infinity;
  if (info < 24) count = info;
  else if (info <= 27) {
    const len = 1 << (info - 24);
    count = 0;
    for (let i = 0; i < len; i++) count = count * 256 + bytes[pos++] ;
  } else if (info !== 31) throw new TxCborError("reserved length");
  const out                    = [];
  while (out.length < count && pos < end) {
    if (count === Infinity && bytes[pos] === 0xff) break;
    const e = skip(bytes, pos);
    out.push(inspectOutput(bytes, pos, e));
    pos = e;
  }
  return out;
}

/** Read any Conway transaction for approval. Fails only on bytes that are not a transaction. */
export function inspectTx(bytes            )                      {
  try {
    const spans = txSpans(bytes);
    const [bs, be] = spans.body;
    const bodyBytes = bytes.slice(bs, be);
    const tx              = {
      hash: txHash(bodyBytes),
      bodyBytes,
      inputs: [],
      outputs: [],
      fee: 0n,
      ttl: null,
      validFrom: null,
      mint: {},
      certificates: [],
      withdrawals: [],
      requiredSigners: [],
      collateral: [],
      collateralReturn: null,
      totalCollateral: null,
      referenceInputs: [],
      donation: null,
      scripts: false,
      governance: false,
      otherFields: [],
      witnesses: [],
      isValid: true,
      auxData: null,
    };
    let sawFee = false;
    for (const [k, v, e] of mapSpans(bytes, bs, be)) {
      const key = read(bytes, k, 1).value;
      if (typeof key !== "bigint") throw new TxCborError("body keys are numbers");
      const val = () => read(bytes, v, 1).value;
      switch (key) {
        case 0n: tx.inputs = inputsFrom(val()); break;
        case 1n: tx.outputs = outputsFrom(bytes, v, e); break;
        case 2n: {
          const f = val();
          if (typeof f !== "bigint") throw new TxCborError("the fee is a number");
          tx.fee = f;
          sawFee = true;
          break;
        }
        case 3n: case 8n: {
          const s = val();
          if (typeof s !== "bigint") throw new TxCborError("a validity bound is a slot");
          if (key === 3n) tx.ttl = Number(s);
          else tx.validFrom = Number(s);
          break;
        }
        case 4n: {
          const items = setItems(val());
          if (!items) throw new TxCborError("certificates are a list");
          tx.certificates = items.map((c) => certificateFromCbor(c) ?? { type: "other", code: Number((c          )[0]) });
          break;
        }
        case 5n: tx.withdrawals = withdrawalsFromCbor(val()); break;
        case 7n: break;
        case 9n: tx.mint = decodeMint(val()); break;
        case 11n: tx.scripts = true; break;
        case 13n: tx.collateral = inputsFrom(val()); break;
        case 14n:
          tx.requiredSigners = (setItems(val()) ?? []).map((s) => {
            if (!(s instanceof Uint8Array) || s.length !== 28) throw new TxCborError("a required signer is a 28-byte key hash");
            return bytesToHex(s);
          });
          break;
        case 15n: break;
        case 16n: tx.collateralReturn = inspectOutput(bytes, v, e); break;
        case 17n: {
          const c = val();
          if (typeof c === "bigint") tx.totalCollateral = c;
          break;
        }
        case 18n: tx.referenceInputs = inputsFrom(val()); break;
        case 19n: case 20n: tx.governance = true; break;
        case 22n: {
          const d = val();
          if (typeof d === "bigint") tx.donation = d;
          break;
        }
        default: tx.otherFields.push(Number(key));
      }
    }
    if (!sawFee) throw new TxCborError("a transaction body has a fee");
    const [ws, we] = spans.witnesses;
    for (const [k, v] of mapSpans(bytes, ws, we)) {
      const key = read(bytes, k, 1).value;
      if (key === 0n) {
        const w = decodeWitnessSet(encode({ map: [[0n, read(bytes, v, 1).value]] }));
        if (!w.ok) throw new TxCborError(w.error.message);
        tx.witnesses = w.value;
      } else if (key !== 2n && key !== 1n) tx.scripts = true;
    }
    const valid = read(bytes, spans.rest[0], 1);
    tx.isValid = valid.value !== false;
    if (bytes[valid.end] !== 0xf6) tx.auxData = bytes.slice(valid.end, spans.rest[1]);
    return ok(tx);
  } catch (e) {
    if (e instanceof TxCborError || e instanceof TypeError || e instanceof RangeError) return fail("INVALID_REQUEST", `not a transaction this wallet can read: ${e.message}`);
    throw e;
  }
}

/**
 * Add vkey witnesses to a transaction, keeping every other byte as it was:
 * the body (so the id, and every signature over it, stay valid), the other
 * parts of the witness set (redeemers and datums are hashed into the body's
 * script data hash, so they must not be re-encoded), the validity flag and
 * the metadata. A witness for a key already there is not added twice.
 */
export function addVkeyWitnesses(txBytes            , added                        )                     {
  try {
    const spans = txSpans(txBytes);
    const [ws, we] = spans.witnesses;
    const entries = mapSpans(txBytes, ws, we);
    let existing                = [];
    let tagged = false;
    let at = -1;
    entries.forEach(([k, v], i) => {
      if (read(txBytes, k, 1).value !== 0n) return;
      at = i;
      const raw = read(txBytes, v, 1).value;
      tagged = isTag(raw) && raw.tag === 258;
      const w = decodeWitnessSet(encode({ map: [[0n, raw]] }));
      if (!w.ok) throw new TxCborError(w.error.message);
      existing = w.value;
    });
    for (const w of added) {
      if (!/^[0-9a-f]{64}$/i.test(w.vkey) || !/^[0-9a-f]{128}$/i.test(w.signature)) return fail("INVALID_REQUEST", "a vkey witness is a 32-byte key and a 64-byte signature, in hex");
    }
    const merged = [...existing];
    for (const w of added) if (!merged.some((m) => m.vkey.toLowerCase() === w.vkey.toLowerCase())) merged.push({ vkey: w.vkey.toLowerCase(), signature: w.signature.toLowerCase() });
    const list       = merged.map((w) => [hexToBytes(w.vkey), hexToBytes(w.signature)]);
    const vkeyEntry = Uint8Array.from([0x00, ...encode(tagged ? { tag: 258, value: list } : list)]);
    const parts               = entries.map(([k, , e], i) => (i === at ? vkeyEntry : txBytes.slice(k, e)));
    if (at === -1 && merged.length > 0) parts.unshift(vkeyEntry);
    const count = parts.length;
    const head = Uint8Array.from(headBytes(5, BigInt(count)));
    const out           = [0x84, ...txBytes.slice(...spans.body), ...head];
    for (const p of parts) out.push(...p);
    out.push(...txBytes.slice(...spans.rest));
    return ok(Uint8Array.from(out));
  } catch (e) {
    if (e instanceof TxCborError || e instanceof TypeError || e instanceof RangeError) return fail("INVALID_REQUEST", `not a transaction this wallet can sign: ${e.message}`);
    throw e;
  }
}
