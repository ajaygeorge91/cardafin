// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Bech32 encoding, for turning the hex addresses CIP-30 hands over into the
// stake_test1… form the server and people use.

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

export function encodeBech32(hrp, bytes) {
  const data = [];
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      data.push((acc >> bits) & 31);
    }
  }
  if (bits > 0) data.push((acc << (5 - bits)) & 31);
  const expand = [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];
  const mod = polymod([...expand, ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = [0, 1, 2, 3, 4, 5].map((i) => (mod >> (5 * (5 - i))) & 31);
  return `${hrp}1${[...data, ...checksum].map((v) => CHARSET[v]).join('')}`;
}

/** A reward address as CIP-30 gives it (hex, header e0/e1) → stake_test1… / stake1… */
export function rewardAddressFromHex(hex) {
  const bytes = Uint8Array.from(hex.match(/../g) ?? [], (b) => Number.parseInt(b, 16));
  return encodeBech32((bytes[0] & 0x0f) === 1 ? 'stake' : 'stake_test', bytes);
}

/** A payment address as CIP-30 gives it (hex) → addr_test1… / addr1… (bech32 as given). */
export function addressFromHex(hex) {
  const text = String(hex ?? '');
  if (!/^[0-9a-fA-F]+$/.test(text)) return text;
  const bytes = Uint8Array.from(text.match(/../g) ?? [], (b) => Number.parseInt(b, 16));
  return encodeBech32((bytes[0] & 0x0f) === 1 ? 'addr' : 'addr_test', bytes);
}
