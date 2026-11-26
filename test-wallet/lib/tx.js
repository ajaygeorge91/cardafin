// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Reading a transaction a site asks this wallet to sign: enough to show the
// person what it does (who gets what, the fee) and to know which keys must
// sign (the body's required signers). The body's bytes are kept exactly as
// they came: the signature is over their hash.

import { bech32Address } from './cip30.js';
import { blake2b } from './blake2b.js';
import { toHex } from './bytes.js';

class TxReadError extends Error {}

function read(bytes, pos, depth) {
  if (depth > 24) throw new TxReadError('nested too deeply');
  if (pos >= bytes.length) throw new TxReadError('unexpected end');
  const start = pos;
  const first = bytes[pos++];
  const major = first >> 5;
  const info = first & 0x1f;
  let arg;
  if (info < 24) arg = BigInt(info);
  else if (info <= 27) {
    const len = 1 << (info - 24);
    if (pos + len > bytes.length) throw new TxReadError('unexpected end');
    arg = 0n;
    for (let i = 0; i < len; i++) arg = (arg << 8n) | BigInt(bytes[pos++]);
  } else throw new TxReadError('indefinite lengths are not accepted');
  const n = () => {
    if (arg > BigInt(bytes.length)) throw new TxReadError('length beyond the input');
    return Number(arg);
  };
  switch (major) {
    case 0: return { value: arg, start, end: pos };
    case 1: return { value: -1n - arg, start, end: pos };
    case 2: { const len = n(); return { value: bytes.slice(pos, pos + len), start, end: pos + len }; }
    case 3: { const len = n(); return { value: new TextDecoder().decode(bytes.slice(pos, pos + len)), start, end: pos + len }; }
    case 4: {
      const items = [];
      for (let i = 0, len = n(); i < len; i++) { const d = read(bytes, pos, depth + 1); items.push(d.value); pos = d.end; }
      return { value: items, start, end: pos };
    }
    case 5: {
      const map = new Map();
      for (let i = 0, len = n(); i < len; i++) {
        const k = read(bytes, pos, depth + 1);
        const v = read(bytes, k.end, depth + 1);
        map.set(typeof k.value === 'bigint' ? Number(k.value) : k.value, v.value);
        pos = v.end;
      }
      return { value: map, start, end: pos };
    }
    case 6: { const inner = read(bytes, pos, depth + 1); return { value: { tag: Number(arg), value: inner.value }, start, end: inner.end }; }
    default:
      if (info === 20) return { value: false, start, end: pos };
      if (info === 21) return { value: true, start, end: pos };
      if (info === 22) return { value: null, start, end: pos };
      throw new TxReadError('unsupported simple value');
  }
}

const items = (v) => (Array.isArray(v) ? v : v && v.tag === 258 && Array.isArray(v.value) ? v.value : []);

function assetName(bytes) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    // eslint-disable-next-line no-control-regex
    if (text && !/[\u0000-\u001f\u007f]/.test(text)) return text;
  } catch {
    // not text
  }
  return toHex(bytes);
}

function readValue(v) {
  if (typeof v === 'bigint') return { lovelace: v, tokens: [] };
  if (!Array.isArray(v) || typeof v[0] !== 'bigint' || !(v[1] instanceof Map)) throw new TxReadError('a malformed value');
  const tokens = [];
  for (const [policy, names] of v[1]) {
    for (const [name, qty] of names) tokens.push({ unit: toHex(policy) + toHex(name), policy: toHex(policy), name: assetName(name), quantity: qty });
  }
  return { lovelace: v[0], tokens };
}

function readMint(v) {
  if (v === undefined) return [];
  if (!(v instanceof Map)) throw new TxReadError('a malformed mint');
  const out = [];
  for (const [policy, names] of v) {
    for (const [name, qty] of names) out.push({ unit: toHex(policy) + toHex(name), policy: toHex(policy), name: assetName(name), quantity: qty });
  }
  return out;
}

/**
 * Parse a transaction (hex). Returns its body bytes and hash, inputs,
 * outputs (address, ada, tokens), fee, and the key hashes that must sign.
 */
export function readTx(hex) {
  const bytes = Uint8Array.from(String(hex ?? '').match(/../g)?.map((b) => parseInt(b, 16)) ?? []);
  if (bytes[0] !== 0x84) throw new TxReadError('a transaction is a four-item array');
  const body = read(bytes, 1, 1);
  if (!(body.value instanceof Map)) throw new TxReadError('the body is a map');
  const bodyBytes = bytes.slice(body.start, body.end);
  const outputs = (body.value.get(1) ?? []).map((o) => {
    const addressBytes = Array.isArray(o) ? o[0] : o.get(0);
    const value = Array.isArray(o) ? o[1] : o.get(1);
    return { address: bech32Address(addressBytes), addressBytes, ...readValue(value) };
  });
  return {
    bodyBytes,
    bodyHash: blake2b(bodyBytes, 32),
    inputs: items(body.value.get(0)).length,
    outputs,
    fee: body.value.get(2) ?? 0n,
    requiredSigners: items(body.value.get(14)).map((k) => toHex(k)),
    // Tokens minted (positive) or burned (negative) — shown to the person before they sign.
    mint: readMint(body.value.get(9)),
    ttl: body.value.get(3) ?? null,
    // 3 ttl, 7 metadata hash, 9 mint: what a payment or a native-script mint uses. Anything else is refused.
    hasOtherFields: [...body.value.keys()].some((k) => ![0, 1, 2, 3, 7, 9, 14].includes(k)),
  };
}

export { TxReadError };
