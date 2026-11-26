// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// lib/assets.js: units, fingerprints, CIP-67 labels, names from CIP-25 and
// CIP-68, images, quantities, and the asset list.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ADA, assetInfoFrom, cip67Of, describeAssets, displayName, fingerprintOf, formatQuantity, imageUrl, isUnit,
  labelPrefix, parseQuantity, readCip25, readCip68, referenceUnitOf, splitUnit, unitOf,
} from '../lib/assets.js';

const POLICY = 'ab'.repeat(28);

test('units: built, split and checked', () => {
  assert.equal(unitOf(POLICY.toUpperCase(), '4E4654'), `${POLICY}4e4654`);
  assert.deepEqual(splitUnit(`${POLICY}4e4654`), { policyId: POLICY, assetNameHex: '4e4654' });
  assert.deepEqual(splitUnit('lovelace'), { policyId: '', assetNameHex: '' });
  assert.throws(() => unitOf('ab', ''), /56-hex/);
  assert.throws(() => unitOf(POLICY, 'a'), /56-hex/);
  assert.ok(isUnit('lovelace') && isUnit(POLICY) && !isUnit('ab') && !isUnit(`${POLICY}zz`));
});

test('fingerprints are CIP-14 (the CIP\'s own vectors)', () => {
  assert.equal(fingerprintOf('7eae28af2208be856f7a119668ae52a49b73725e326dc16579dcc373'), 'asset1rjklcrnsdzqp65wjgrg55sy9723kw09mlgvlc3');
  assert.equal(fingerprintOf('1e349c9bdea19fd6c147626a5260bc44b71635f398b67c59881df209504154415445'), 'asset1hv4p5tv2a837mzqrst04d0dcptdjmluqvdx9k3');
  assert.equal(fingerprintOf('lovelace'), null);
});

test('CIP-67 labels: the prefixes, the checksum, and the reference token of a user token', () => {
  assert.equal(labelPrefix(100), '000643b0');
  assert.equal(labelPrefix(222), '000de140');
  assert.equal(labelPrefix(333), '0014df10');
  assert.deepEqual(cip67Of('000de140426164676531'), { label: 222, nameHex: '426164676531' });
  assert.equal(cip67Of('000de141426164676531'), null, 'a wrong checksum is no label');
  assert.equal(cip67Of('4e4654'), null);
  assert.equal(referenceUnitOf(`${POLICY}000de140426164676531`), `${POLICY}000643b0426164676531`);
  assert.equal(referenceUnitOf(`${POLICY}0014df10426164676531`), `${POLICY}000643b0426164676531`);
  assert.equal(referenceUnitOf(`${POLICY}000643b0426164676531`), null);
  assert.equal(referenceUnitOf(`${POLICY}4e4654`), null);
});

test('display names: text without its label, hex when not text', () => {
  assert.equal(displayName('000de140426164676531'), 'Badge1');
  assert.equal(displayName('4e4654'), 'NFT');
  assert.equal(displayName('00ff01'), '00ff01');
  assert.equal(displayName(''), '(no name)');
});

test('images: ipfs and arweave through gateways, https and data images as they are, the rest refused', () => {
  assert.equal(imageUrl('ipfs://QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG'), 'https://ipfs.io/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG');
  assert.equal(imageUrl('ipfs://ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG'), 'https://ipfs.io/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG');
  assert.equal(imageUrl(['ipfs://QmYwAPJzv5CZsnA625s3Xf2n', 'emtYgPpHdWEz79ojWnPbdG']), 'https://ipfs.io/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG');
  assert.equal(imageUrl('QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG'), 'https://ipfs.io/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG');
  assert.equal(imageUrl('ar://abc'), 'https://arweave.net/abc');
  assert.equal(imageUrl('https://x.example/a.png'), 'https://x.example/a.png');
  assert.equal(imageUrl('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA');
  assert.equal(imageUrl('http://x.example/a.png'), null);
  assert.equal(imageUrl('javascript:alert(1)'), null);
  assert.equal(imageUrl(42), null);
});

test('CIP-25: v1 text names and v2 hex names, split strings joined', () => {
  const meta = { 721: { [POLICY]: { NFT: { name: 'Night', image: ['ipfs://QmYwAPJzv5CZsnA625s3Xf2nemtYg', 'PpHdWEz79ojWnPbdG'], description: ['a ', 'night'] }, '00ff': { name: 'Binary' } } } };
  assert.deepEqual(readCip25(meta, POLICY, '4e4654'), { name: 'Night', image: 'https://ipfs.io/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG', description: 'a night', ticker: null, decimals: null });
  assert.equal(readCip25(meta, POLICY, '00ff').name, 'Binary');
  assert.equal(readCip25(meta[721], POLICY, '4e4654').name, 'Night');
  assert.equal(readCip25(meta, 'cd'.repeat(28), '4e4654'), null);
  assert.equal(readCip25(null, POLICY, '4e4654'), null);
});

test('CIP-68: plain, or the detailed datum schema', () => {
  const hex = (s) => Buffer.from(s).toString('hex');
  const datum = { constructor: 0, fields: [{ map: [{ k: { bytes: hex('name') }, v: { bytes: hex('Coin') } }, { k: { bytes: hex('ticker') }, v: { bytes: hex('CN') } }, { k: { bytes: hex('decimals') }, v: { int: 4 } }, { k: { bytes: hex('logo') }, v: { bytes: hex('https://x.example/c.png') } }] }, { int: 1 }] };
  assert.deepEqual(readCip68(datum), { name: 'Coin', image: 'https://x.example/c.png', description: null, ticker: 'CN', decimals: 4 });
  assert.deepEqual(readCip68({ name: 'Plain', decimals: 2 }), { name: 'Plain', image: null, description: null, ticker: null, decimals: 2 });
  assert.equal(readCip68({ fields: [{ int: 1 }] }), null);
});

test('assetInfoFrom: CIP-68 before CIP-25 before the registry for names; the registry first for tickers and decimals', () => {
  const unit = `${POLICY}4e4654`;
  const reg = { name: 'Reg', ticker: 'REG', decimals: 3, logo: 'AAAA' };
  assert.deepEqual(assetInfoFrom({ unit, registry: reg, cip25: { name: 'Twenty-five', decimals: 1 }, supply: '1000' }), { name: 'Twenty-five', ticker: 'REG', decimals: 3, image: 'data:image/png;base64,AAAA', isNft: false, description: null });
  assert.equal(assetInfoFrom({ unit, cip68: { name: 'Sixty-eight' }, cip25: { name: 'x' } }).name, 'Sixty-eight');
  assert.equal(assetInfoFrom({ unit, supply: '1' }).isNft, true, 'one of a kind with no decimals: an NFT');
  assert.equal(assetInfoFrom({ unit: `${POLICY}000de140aa`, supply: '5' }).isNft, true, 'label 222 is an NFT');
  assert.equal(assetInfoFrom({ unit: `${POLICY}0014df10aa`, supply: '1' }).isNft, false, 'label 333 is fungible');
  assert.equal(assetInfoFrom({ unit }).name, 'NFT');
});

test('quantities: formatted with decimals and grouping; parsed back exactly', () => {
  assert.equal(formatQuantity('1234567890', 6), '1,234.56789');
  assert.equal(formatQuantity(5_000_000n, 6), '5');
  assert.equal(formatQuantity('-1500000', 6), '-1.5');
  assert.equal(formatQuantity('1234', 0, { group: false }), '1234');
  assert.equal(formatQuantity('1234567', 6, { maxDecimals: 2 }), '1.23');
  assert.equal(parseQuantity('1,234.5', 6), '1234500000');
  assert.equal(parseQuantity('.5', 6), '500000');
  assert.equal(parseQuantity('7', 0), '7');
  assert.throws(() => parseQuantity('1.5', 0), /at most 0/);
  assert.throws(() => parseQuantity('abc', 6), /not an amount/);
  assert.throws(() => parseQuantity('', 6), /not an amount/);
});

test('describeAssets: ADA first by convention, tokens, then NFTs; strings kept; a failing provider still lists', async () => {
  const ft = `${POLICY}44524950`;
  const nft = `${POLICY}4e4654`;
  const zero = `${POLICY}5a`;
  const provider = { assets: async () => ({ [ft]: { name: 'Drip', ticker: 'DRIP', decimals: 6, image: null, isNft: false }, [nft]: { name: 'Night', ticker: null, decimals: 0, image: 'https://x.example/n.png', isNft: true } }) };
  const rows = await describeAssets(provider, { [nft]: '1', [ft]: '2500000', lovelace: '7000000', [zero]: '0' });
  assert.deepEqual(rows.map((r) => r.unit), ['lovelace', ft, nft]);
  assert.deepEqual(rows[0], { ...ADA, quantity: '7000000' });
  assert.deepEqual(rows[1], { unit: ft, policyId: POLICY, assetNameHex: '44524950', name: 'Drip', ticker: 'DRIP', decimals: 6, quantity: '2500000', fingerprint: fingerprintOf(ft), isNft: false, image: null });
  assert.equal(rows[2].image, 'https://x.example/n.png');
  const offline = await describeAssets({ assets: async () => { throw new Error('down'); } }, { [ft]: '1' });
  assert.equal(offline[0].name, 'DRIP');
  assert.equal(offline[0].decimals, 0);
});
