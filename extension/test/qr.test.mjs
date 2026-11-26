// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The QR encoder (ui/lib/qr.js) against values published in ISO/IEC 18004 and
// its common references, and against a small independent decoder written here:
// every symbol is read back module by module, unmasked, de-interleaved, its
// Reed-Solomon blocks re-checked, and its bytes compared with the input.

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  encode, toSvg, byteCapacity, formatInfo, versionInfo, alignmentPositions,
  reedSolomon, blockLayout, rawDataModules,
} from '../ui/lib/qr.js';

test('byte-mode capacities match the published table', () => {
  const table = {
    1: [17, 14, 11, 7], 2: [32, 26, 20, 14], 7: [154, 122, 86, 64],
    10: [271, 213, 151, 119], 15: [520, 412, 292, 220], 40: [2953, 2331, 1663, 1273],
  };
  for (const [v, caps] of Object.entries(table)) {
    assert.deepEqual(['L', 'M', 'Q', 'H'].map((l) => byteCapacity(Number(v), l)), caps, `version ${v}`);
  }
});

test('format information bits match the published strings', () => {
  assert.equal(formatInfo('L', 0).toString(2).padStart(15, '0'), '111011111000100');
  assert.equal(formatInfo('M', 0).toString(2).padStart(15, '0'), '101010000010010');
  assert.equal(formatInfo('Q', 0).toString(2).padStart(15, '0'), '011010101011111');
  assert.equal(formatInfo('H', 0).toString(2).padStart(15, '0'), '001011010001001');
});

test('version information bits match the published values', () => {
  assert.equal(versionInfo(7), 0x07c94);
  assert.equal(versionInfo(8), 0x085bc);
  assert.equal(versionInfo(9), 0x09a99);
  assert.equal(versionInfo(10), 0x0a4d3);
});

test('alignment pattern centres match the published table', () => {
  assert.deepEqual(alignmentPositions(1), []);
  assert.deepEqual(alignmentPositions(2), [6, 18]);
  assert.deepEqual(alignmentPositions(7), [6, 22, 38]);
  assert.deepEqual(alignmentPositions(15), [6, 26, 48, 70]);
  assert.deepEqual(alignmentPositions(32), [6, 34, 60, 86, 112, 138]);
  assert.deepEqual(alignmentPositions(40), [6, 30, 58, 86, 114, 142, 170]);
});

test('Reed-Solomon codewords match the worked 1-M example ("HELLO WORLD")', () => {
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  assert.deepEqual(reedSolomon(data, 10), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
});

// --- an independent decoder ------------------------------------------------------------

function isFunctionModule(x, y, version) {
  const size = version * 4 + 17;
  if (x < 9 && y < 9) return true; // top-left finder, separator, format
  if (x >= size - 8 && y < 9) return true; // top-right
  if (x < 9 && y >= size - 8) return true; // bottom-left, with the dark module
  if (x === 6 || y === 6) return true; // timing
  if (version >= 7 && ((x >= size - 11 && x < size - 8 && y < 6) || (y >= size - 11 && y < size - 8 && x < 6))) return true;
  const pos = alignmentPositions(version);
  for (const cy of pos) {
    for (const cx of pos) {
      const nearFinder = (cx < 9 && cy < 9) || (cx > size - 9 && cy < 9) || (cx < 9 && cy > size - 9);
      if (!nearFinder && Math.abs(x - cx) <= 2 && Math.abs(y - cy) <= 2) return true;
    }
  }
  return false;
}

const MASK = [
  (x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function decode(m) {
  const size = m.length;
  const version = (size - 17) / 4;
  assert.ok(Number.isInteger(version) && version >= 1 && version <= 40, 'a valid size');

  // finder patterns and timing
  const finderOk = (ox, oy) => {
    for (let dy = 0; dy < 7; dy++) {
      for (let dx = 0; dx < 7; dx++) {
        const d = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
        if (m[oy + dy][ox + dx] !== (d !== 2)) return false;
      }
    }
    return true;
  };
  assert.ok(finderOk(0, 0) && finderOk(size - 7, 0) && finderOk(0, size - 7), 'three finder patterns');
  for (let i = 8; i < size - 8; i++) assert.equal(m[6][i], i % 2 === 0, 'timing row');
  assert.equal(m[size - 8][8], true, 'the dark module');

  // format: read both copies, they must agree, and the BCH code must check
  let a = 0;
  let b = 0;
  const at = (x, y) => (m[y][x] ? 1 : 0);
  const first = [];
  for (let i = 0; i <= 5; i++) first.push([8, i]);
  first.push([8, 7], [8, 8], [7, 8]);
  for (let i = 9; i < 15; i++) first.push([14 - i, 8]);
  const second = [];
  for (let i = 0; i < 8; i++) second.push([size - 1 - i, 8]);
  for (let i = 8; i < 15; i++) second.push([8, size - 15 + i]);
  first.forEach(([x, y], i) => { a |= at(x, y) << i; });
  second.forEach(([x, y], i) => { b |= at(x, y) << i; });
  assert.equal(a, b, 'both format copies agree');
  const data5 = (a ^ 0x5412) >>> 10;
  const ecl = { 1: 'L', 0: 'M', 3: 'Q', 2: 'H' }[data5 >>> 3];
  const mask = data5 & 7;
  assert.equal(formatInfo(ecl, mask), a, 'format BCH checks');

  if (version >= 7) {
    let v = 0;
    for (let i = 0; i < 18; i++) v |= at(size - 11 + (i % 3), Math.floor(i / 3)) << i;
    assert.equal(v, versionInfo(version), 'version information');
  }

  // codewords in placement order, unmasked
  const bits = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
        if (isFunctionModule(x, y, version)) continue;
        bits.push(m[y][x] !== MASK[mask](x, y) ? 1 : 0);
      }
    }
  }
  assert.equal(bits.length, rawDataModules(version), 'data module count');
  const total = Math.floor(bits.length / 8);
  const codewords = [];
  for (let i = 0; i < total; i++) codewords.push(bits.slice(i * 8, i * 8 + 8).reduce((s, x) => (s << 1) | x, 0));

  // de-interleave and check each block's error correction
  const { blocks, eccPerBlock } = blockLayout(version, ecl);
  const shortLen = Math.floor(total / blocks);
  const shortBlocks = blocks - (total % blocks);
  const dataLen = (i) => shortLen - eccPerBlock + (i < shortBlocks ? 0 : 1);
  const dataBlocks = Array.from({ length: blocks }, () => []);
  const eccBlocks = Array.from({ length: blocks }, () => []);
  let k = 0;
  for (let i = 0; i < shortLen - eccPerBlock + 1; i++) {
    for (let j = 0; j < blocks; j++) if (i < dataLen(j)) dataBlocks[j].push(codewords[k++]);
  }
  for (let i = 0; i < eccPerBlock; i++) for (let j = 0; j < blocks; j++) eccBlocks[j].push(codewords[k++]);
  dataBlocks.forEach((d, j) => assert.deepEqual(eccBlocks[j], reedSolomon(d, eccPerBlock), `block ${j} error correction`));

  // parse: byte mode, count, bytes
  const stream = dataBlocks.flat().flatMap((c) => [7, 6, 5, 4, 3, 2, 1, 0].map((s) => (c >>> s) & 1));
  let p = 0;
  const read = (n) => { let v = 0; for (let i = 0; i < n; i++) v = (v << 1) | stream[p++]; return v; };
  assert.equal(read(4), 0b0100, 'byte mode');
  const count = read(version <= 9 ? 8 : 16);
  const bytes = Uint8Array.from({ length: count }, () => read(8));
  return { version, ecl, mask, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
}

test('symbols decode back to their text, every level, mask and version 1–15', () => {
  const unit = 'addr_test1qr4v7yp7lmavf0q2ygyz6r8fu4dgxwqnd7a2rgrs8ufyq8n0t3c9e2vdw8yqh8j7s2swftxa8 ₳ é ';
  const seen = new Set();
  for (const ecl of ['L', 'M', 'Q', 'H']) {
    for (let v = 1; v <= 15; v++) {
      const len = byteCapacity(v, ecl) - 2; // UTF-8 may run a byte or two long; trim to fit
      let text = unit.repeat(Math.ceil(len / unit.length) + 1);
      while (new TextEncoder().encode(text).length > byteCapacity(v, ecl)) text = text.slice(0, -1);
      for (const mask of [-1, v % 8]) {
        const qr = encode(text, { ecl, mask });
        assert.equal(qr.version, v, `${ecl} ${text.length} chars fits version ${v}`);
        const back = decode(qr.modules);
        assert.equal(back.text, text);
        assert.equal(back.ecl, ecl);
        assert.equal(back.mask, qr.mask);
        seen.add(qr.mask);
      }
    }
  }
  assert.equal(seen.size, 8, 'every mask pattern was exercised');
});

test('a receive address picks the smallest version that fits at level M', () => {
  const addr = 'addr_test1qr4v7yp7lmavf0q2ygyz6r8fu4dgxwqnd7a2rgrs8ufyq8n0t3c9e2vdw8yqh8j7s2swftxa8';
  const qr = encode(addr, { ecl: 'M' });
  assert.equal(addr.length, 83);
  assert.equal(qr.version, 5); // 4-M holds 62 bytes, 5-M holds 84
  assert.equal(decode(qr.modules).text, addr);
});

test('too much data throws; the SVG is numbers only', () => {
  assert.throws(() => encode('x'.repeat(2332), { ecl: 'M' }), /too long/);
  assert.equal(encode('x'.repeat(2331), { ecl: 'M' }).version, 40);
  const svg = toSvg(encode('hi'), { label: '<script>' });
  assert.match(svg, /^<svg [^>]*viewBox="0 0 29 29"/);
  assert.doesNotMatch(svg, /<script/);
});
