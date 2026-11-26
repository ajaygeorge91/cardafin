// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The popup's and onboarding's pure helpers: amounts, recovery-phrase checks,
// the pick-three confirm step, and how things are put into words.

import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAmount, toInputText } from '../ui/lib/amount.js';
import {
  normalizePhrase, phraseStatus, pickIndexes, confirmChallenge, challengePassed, passwordStrength, stakeAddressError,
} from '../ui/lib/words.js';
import {
  recipientKind, addressNetworkMismatch, originLabel, activityTitle, when, explorerTxUrl, assetMark, hexToText, networkLabel,
} from '../ui/lib/present.js';
import { ENGLISH } from '../lib/wordlist.js';

// a seeded random, so picks are repeatable
function seeded(seed = 1) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

test('amounts parse to base units without floats', () => {
  assert.deepEqual(parseAmount('25', 6), { quantity: '25000000' });
  assert.deepEqual(parseAmount('1,234.5', 6), { quantity: '1234500000' });
  assert.deepEqual(parseAmount('.5', 6), { quantity: '500000' });
  assert.deepEqual(parseAmount('0.1', 6), { quantity: '100000' });
  assert.deepEqual(parseAmount('15.25', 2), { quantity: '1525' });
  assert.deepEqual(parseAmount('100', 0), { quantity: '100' });
  assert.deepEqual(parseAmount('  ', 6), { empty: true });
  assert.match(parseAmount('1.5', 0).error, /Whole numbers/);
  assert.match(parseAmount('1.234', 2).error, /At most 2 decimal places/);
  assert.match(parseAmount('0.1234567', 6).error, /At most 6/);
  assert.match(parseAmount('-1', 6).error, /number/);
  assert.match(parseAmount('1e3', 6).error, /number/);
  assert.match(parseAmount('.', 6).error, /number/);
  assert.match(parseAmount('0.000', 6).error, /more than zero/);
  assert.match(parseAmount('801', 0, '800').error, /More than you have/);
  assert.deepEqual(parseAmount('800', 0, '800'), { quantity: '800' });
  // bigger than a double holds exactly
  assert.deepEqual(parseAmount('45000000000.000001', 6), { quantity: '45000000000000001' });
});

test('base units go back into input text', () => {
  assert.equal(toInputText('25000000', 6), '25');
  assert.equal(toInputText('4577050000', 6), '4577.05');
  assert.equal(toInputText('1525', 2), '15.25');
  assert.equal(toInputText('800', 0), '800');
  assert.equal(toInputText('1', 6), '0.000001');
});

test('a pasted phrase normalizes, numbering and all', () => {
  assert.deepEqual(normalizePhrase('  Ocean  tackle\nPISTOL,gentle '), ['ocean', 'tackle', 'pistol', 'gentle']);
  assert.deepEqual(normalizePhrase('1. ocean 2. tackle 3) pistol 4 gentle'), ['ocean', 'tackle', 'pistol', 'gentle']);
  assert.deepEqual(normalizePhrase('1.ocean 2.tackle'), ['ocean', 'tackle']);
});

test('phrase status: counts, unknown words, accepted lengths', () => {
  const known = new Set(ENGLISH);
  assert.equal(ENGLISH.length, 2048);
  const twelve = ENGLISH.slice(0, 12);
  assert.equal(phraseStatus(twelve, known).complete, true);
  assert.equal(phraseStatus(ENGLISH.slice(0, 15), known).complete, true);
  assert.equal(phraseStatus(ENGLISH.slice(0, 24), known).complete, true);
  assert.equal(phraseStatus(ENGLISH.slice(0, 18), known).complete, false);
  assert.equal(phraseStatus(ENGLISH.slice(0, 18), known).message, '18 of 24 words');
  assert.equal(phraseStatus(ENGLISH.slice(0, 5), known).message, '5 of 12 words');
  assert.match(phraseStatus(ENGLISH.slice(0, 25), known).message, /too many/);
  const bad = [...twelve.slice(0, 3), 'bitcoin', ...twelve.slice(4)];
  const s = phraseStatus(bad, known);
  assert.deepEqual(s.unknown, [3]);
  assert.equal(s.complete, false);
  assert.match(s.message, /Word 4, “bitcoin”/);
  // while typing, the last (half-typed) word is not judged yet
  assert.deepEqual(phraseStatus(['ocean', 'tac'], known, { typing: true }).unknown, []);
  assert.deepEqual(phraseStatus(['ocean', 'tac'], known).unknown, [1]);
  // with no word list, only the count is judged
  assert.equal(phraseStatus(['x', ...ENGLISH.slice(0, 11)], null).complete, true);
});

test('the confirm step asks 3 distinct words, each with the right one among plausible options', () => {
  const words = ENGLISH.slice(100, 124);
  const random = seeded(7);
  for (let round = 0; round < 50; round++) {
    const challenge = confirmChallenge(words, { random });
    assert.equal(challenge.length, 3);
    const idx = challenge.map((c) => c.index);
    assert.equal(new Set(idx).size, 3);
    assert.deepEqual(idx, [...idx].sort((a, b) => a - b));
    for (const { index, options } of challenge) {
      assert.ok(index >= 0 && index < 24);
      assert.equal(options.length, 6);
      assert.equal(new Set(options).size, 6);
      assert.ok(options.includes(words[index]));
      assert.ok(options.every((o) => words.includes(o)), 'decoys come from the phrase');
    }
    const right = Object.fromEntries(challenge.map((c) => [c.index, words[c.index]]));
    assert.equal(challengePassed(words, challenge, right), true);
    const wrong = { ...right, [challenge[1].index]: challenge[1].options.find((o) => o !== words[challenge[1].index]) };
    assert.equal(challengePassed(words, challenge, wrong), false);
    assert.equal(challengePassed(words, challenge, {}), false);
  }
  // the right answer is not always in the same slot
  const slots = new Set();
  for (let i = 0; i < 30; i++) for (const c of confirmChallenge(words, { random })) slots.add(c.options.indexOf(words[c.index]));
  assert.ok(slots.size >= 4);
  // a phrase with repeated words still yields distinct options
  const repeats = [...Array(12).fill('ocean'), ...ENGLISH.slice(0, 12)];
  for (const c of confirmChallenge(repeats, { random })) assert.equal(new Set(c.options).size, c.options.length);
});

test('pickIndexes covers every position over many draws', () => {
  const random = seeded(3);
  const hit = new Set();
  for (let i = 0; i < 200; i++) pickIndexes(24, 3, random).forEach((x) => hit.add(x));
  assert.equal(hit.size, 24);
});

test('password strength is a plain hint', () => {
  assert.equal(passwordStrength('').ok, false);
  assert.equal(passwordStrength('short').ok, false);
  assert.match(passwordStrength('short').label, /at least 10/);
  assert.equal(passwordStrength('aaaaaaaaaaaa').score, 1);
  assert.equal(passwordStrength('lowercaseonly').score, 1);
  assert.equal(passwordStrength('lowercase123').score, 2);
  assert.equal(passwordStrength('Correct-Horse9').score, 3);
  assert.equal(passwordStrength('a long passphrase of words').score, 3);
});

test('watch-only stake addresses', () => {
  assert.equal(stakeAddressError('stake_test1urqdh6gch0wvaq0d4c9cjxr0wl3fvkvt9tvnh5u2l4qvwkcw8gnvg'), null);
  assert.match(stakeAddressError(''), /Enter/);
  assert.match(stakeAddressError('addr_test1qr4v7y'), /starts with stake/);
});

test('the To field: what it holds and whether it fits the network', () => {
  assert.equal(recipientKind('@heidi'), 'username');
  assert.equal(recipientKind('heidi@example.com'), 'email');
  assert.equal(recipientKind('$heidi'), 'handle');
  assert.equal(recipientKind('addr_test1qr4v7yp7lmavf0q2ygyz6r8fu4dgxwqnd7a2rgrs8ufyq8n0t3c9e2vdw8yqh8j7s2swftxa8'), 'address');
  assert.equal(recipientKind('hello there'), 'unknown');
  assert.equal(recipientKind(' '), 'empty');
  assert.match(addressNetworkMismatch('addr1qx…', 'preview'), /Mainnet address/);
  assert.match(addressNetworkMismatch('addr_test1qr…', 'mainnet'), /test-network/);
  assert.equal(addressNetworkMismatch('addr_test1qr…', 'preprod'), null);
});

test('origins show plainly, http keeps its scheme', () => {
  assert.equal(originLabel('https://plotmap.com'), 'plotmap.com');
  assert.equal(originLabel('http://localhost:8787'), 'http://localhost:8787');
  assert.equal(originLabel('https://xn--80ak6aa92e.com'), 'xn--80ak6aa92e.com'); // punycode stays punycode
});

test('activity, dates, explorer links, marks', () => {
  assert.equal(activityTitle({ kind: 'sent', counterparty: '@heidi' }), 'Sent to @heidi');
  assert.equal(activityTitle({ kind: 'received', counterparty: 'Aurora Labs' }), 'Received from Aurora Labs');
  assert.equal(activityTitle({ kind: 'stake', counterparty: 'Staking reward · epoch 499' }), 'Staking reward · epoch 499');
  assert.equal(activityTitle({ kind: 'self' }), 'Moved between your addresses');
  const now = Date.UTC(2026, 10, 25, 10, 42);
  assert.equal(when(now, now, 0), 'Today, 10:42');
  assert.equal(when(now - 24 * 3600e3, now, 0), 'Yesterday');
  assert.equal(when(Date.UTC(2026, 10, 21), now, 0), 'Nov 21');
  assert.equal(when(Date.UTC(2025, 10, 21), now, 0), 'Nov 21, 2025');
  assert.equal(when(Date.UTC(2026, 10, 24, 23), now, -120), 'Today, 01:00'); // UTC+2
  assert.equal(explorerTxUrl('preview', 'ab'), 'https://preview.cardanoscan.io/transaction/ab');
  assert.equal(explorerTxUrl('mainnet', 'ab'), 'https://cardanoscan.io/transaction/ab');
  assert.equal(explorerTxUrl('dev', 'ab', 'http://localhost:8787/'), 'http://localhost:8787/explorer?tx=ab');
  assert.equal(assetMark({ unit: 'lovelace', name: 'ADA' }), '₳');
  assert.equal(assetMark({ unit: 'x', ticker: '', name: 'drip' }), 'D');
  assert.equal(networkLabel('dev'), 'Dev console');
});

test('signData payloads: UTF-8 text or not', () => {
  assert.equal(hexToText('68656c6c6f0a776f726c64'), 'hello\nworld');
  assert.equal(hexToText('ff00'), null);
  assert.equal(hexToText('0001'), null); // control characters are not text
  assert.equal(hexToText('abc'), null);
});
