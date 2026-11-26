// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The explorer page's words: who paid whom, amounts with their tokens,
// how long ago — what a person reads in every row.

import test from 'node:test';
import assert from 'node:assert/strict';

import { adaText, addressKindText, ownerName, personOf, splitAssets, storyLine, timeAgo, tokenText } from './explorer.mjs';

const grace = { owner: 'stake_test1upynltjghn9mrz4sjrm7z9ftgac65y7cwunhjmryp07sqcsd99mj2', label: 'Grace · account 0' };
const heidi = { owner: 'stake_test1upjy4lmarzlzqq0358ddn3m9h90hv5295k2ydfmjmc8a5mcg96sz5', label: 'Heidi' };
const judyAddr = { owner: 'addr_test1vr5hjyfktjpy0000000000000000000000000000000fjcs3xscng', label: 'Judy · account 0 · enterprise receive 2' };

test('a payment reads as "from → to", with names on or off', () => {
  const tx = { kind: 'payment', inputs: 1, movement: { from: [grace], to: [heidi] } };
  assert.equal(storyLine(tx, true), 'Grace · account 0 → Heidi');
  assert.equal(storyLine(tx, false), 'stake_test1upy…d99mj2 → stake_test1upj…g96sz5', 'without names, short ids — never a name');
  assert.equal(storyLine({ kind: 'payment', inputs: 1, movement: { from: [grace], to: [judyAddr] } }, true), 'Grace · account 0 → Judy · account 0', 'a person, not which of their addresses');
  assert.equal(storyLine({ kind: 'payment', inputs: 2, movement: { from: [grace], to: [] } }, true), 'Grace · account 0 → themselves');
});

test('faucet, mint, burn and return read as what they are', () => {
  assert.equal(storyLine({ kind: 'faucet', inputs: 0, movement: { from: [], to: [heidi] } }, true), 'Faucet → Heidi');
  assert.equal(storyLine({ kind: 'mint', inputs: 0, movement: { from: [], to: [heidi] } }, true), 'Faucet → Heidi');
  assert.equal(storyLine({ kind: 'mint', inputs: 1, mint: { u: '-5' }, movement: { from: [heidi], to: [] } }, true), 'Heidi burned tokens');
  assert.equal(storyLine({ kind: 'mint', inputs: 1, mint: { u: '5' }, movement: { from: [heidi], to: [] } }, true), 'Heidi minted tokens');
  assert.equal(storyLine({ kind: 'return', inputs: 1, movement: { from: [heidi], to: [] } }, true), 'Heidi → Faucet');
});

test('amounts: ada with a sign when asked, tokens by their decimals and ticker, NFTs by name', () => {
  assert.equal(adaText('12500000'), '12.50 ₳');
  assert.equal(adaText(-3_000_000n, { signed: true }), '−3.00 ₳');
  assert.equal(adaText(3_000_000n, { signed: true }), '+3.00 ₳');
  assert.equal(tokenText('aa'.repeat(28) + '44', '1250000000', { ticker: 'DRIP', decimals: 6 }), '1,250 DRIP');
  assert.equal(tokenText('aa'.repeat(28) + '44', '-500', { ticker: 'IVN', decimals: 2 }, { signed: true }), '−5 IVN');
  assert.equal(tokenText('aa'.repeat(28) + '44', '1', { kind: 'nft', name: 'IvanArt01' }), 'IvanArt01');
  assert.equal(tokenText('abcdef0123'.repeat(6), '3', undefined), '3 abcdef01…', 'an unknown asset by its policy');
  const { lovelace, tokens } = splitAssets({ lovelace: '2000000', x: '5' });
  assert.equal(lovelace, 2_000_000n);
  assert.deepEqual(tokens, [['x', 5n]]);
});

test('time ago, owner names, address kinds', () => {
  const now = 1_000_000_000_000;
  assert.equal(timeAgo(now - 30_000, now), '30 s ago');
  assert.equal(timeAgo(now - 5 * 60_000, now), '5 min ago');
  assert.equal(timeAgo(now - 5 * 3_600_000, now), '5 h ago');
  assert.equal(timeAgo(now - 3 * 86_400_000, now), '3 days ago');
  assert.equal(ownerName(heidi.owner, 'Heidi', true), 'Heidi');
  assert.equal(ownerName(heidi.owner, 'Heidi', false).includes('Heidi'), false);
  assert.equal(personOf('Grace · account 0 · change 13'), 'Grace · account 0');
  assert.equal(personOf('Café customer 1'), 'Café customer 1');
  assert.match(addressKindText('enterprise'), /no stake part/);
});
