// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A CBOR encoder for what a CIP-30 wallet writes: integers, byte and text
// strings, arrays, maps (Map, insertion order kept), booleans and null.
// Shortest-form lengths throughout. The wallet never decodes CBOR.

function head(major, n) {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError(`bad CBOR argument ${n}`);
  const m = major << 5;
  if (n < 24) return [m | n];
  if (n < 0x100) return [m | 24, n];
  if (n < 0x10000) return [m | 25, n >> 8, n & 0xff];
  if (n < 0x100000000) return [m | 26, (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
  throw new RangeError('lengths beyond 2^32 are not needed here');
}

function write(value, out) {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new RangeError(`not an integer: ${value}`);
    out.push(...(value >= 0 ? head(0, value) : head(1, -1 - value)));
  } else if (typeof value === 'string') {
    const bytes = new TextEncoder().encode(value);
    out.push(...head(3, bytes.length));
    for (const b of bytes) out.push(b);
  } else if (value instanceof Uint8Array) {
    out.push(...head(2, value.length));
    for (const b of value) out.push(b);
  } else if (Array.isArray(value)) {
    out.push(...head(4, value.length));
    for (const item of value) write(item, out);
  } else if (value instanceof Map) {
    out.push(...head(5, value.size));
    for (const [k, v] of value) {
      write(k, out);
      write(v, out);
    }
  } else if (value === true) {
    out.push(0xf5);
  } else if (value === false) {
    out.push(0xf4);
  } else if (value === null) {
    out.push(0xf6);
  } else {
    throw new TypeError(`cannot encode ${typeof value}`);
  }
}

export function encode(value) {
  const out = [];
  write(value, out);
  return Uint8Array.from(out);
}
