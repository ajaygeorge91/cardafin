// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Bech32 (BIP-173) without the 90-character limit, which Cardano keys and
// addresses exceed.

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values) {
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i += 1) if ((top >> i) & 1) chk ^= GEN[i];
  }
  return chk;
}

const expand = (hrp) => [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];

function convert(data, from, to, pad) {
  let acc = 0;
  let bits = 0;
  const out = [];
  const max = (1 << to) - 1;
  for (const value of data) {
    acc = (acc << from) | value;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & max);
    }
  }
  if (pad) {
    if (bits > 0) out.push((acc << (to - bits)) & max);
  } else if (bits >= from || ((acc << (to - bits)) & max) !== 0) {
    throw new Error('bech32: bad padding');
  }
  return out;
}

export function encode(hrp, bytes) {
  const data = convert(bytes, 8, 5, true);
  const mod = polymod([...expand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = [0, 1, 2, 3, 4, 5].map((i) => (mod >> (5 * (5 - i))) & 31);
  return `${hrp}1${[...data, ...checksum].map((v) => CHARSET[v]).join('')}`;
}

export function decode(text) {
  const s = text.trim();
  if (s !== s.toLowerCase() && s !== s.toUpperCase()) throw new Error('bech32: mixed case');
  const lower = s.toLowerCase();
  const sep = lower.lastIndexOf('1');
  if (sep < 1 || lower.length - sep - 1 < 6) throw new Error('bech32: no separator or too short');
  const hrp = lower.slice(0, sep);
  const values = [...lower.slice(sep + 1)].map((c) => {
    const i = CHARSET.indexOf(c);
    if (i === -1) throw new Error(`bech32: invalid character "${c}"`);
    return i;
  });
  if (polymod([...expand(hrp), ...values]) !== 1) throw new Error('bech32: checksum mismatch');
  return { hrp, bytes: Uint8Array.from(convert(values.slice(0, -6), 5, 8, false)) };
}
