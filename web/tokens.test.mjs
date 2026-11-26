// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import test from 'node:test';
import assert from 'node:assert/strict';

import { mintRequest, policyText } from './tokens.mjs';
import { toSmallest } from './auth.mjs';

const base = { kind: 'token', payFrom: 'stake_test1u', name: 'Grace Coin', ticker: 'grc', decimals: '2', amount: '1,000.5', lock: 'open' };

test('a token: the amount in its smallest unit, the ticker in capitals, an open policy', () => {
  assert.deepEqual(mintRequest(base, toSmallest).body, { payFrom: 'stake_test1u', kind: 'token', name: 'Grace Coin', quantity: '100050', decimals: 2, ticker: 'GRC', policy: { lockAfter: null } });
});

test('a token with a fixed supply locks at the chosen moment — at least 10 minutes away', () => {
  const now = Date.UTC(2026, 10, 21, 12);
  assert.deepEqual(mintRequest({ ...base, lock: 'fixed', lockAt: '2026-11-22T12:00:00Z', now }, toSmallest).body.policy, { lockAfter: Date.UTC(2026, 10, 22, 12) });
  assert.match(mintRequest({ ...base, lock: 'fixed', lockAt: '2026-11-21T12:05:00Z', now }, toSmallest).error, /10 minutes/);
});

test('an NFT is one, under the server-chosen lock; mistakes are explained', () => {
  assert.deepEqual(mintRequest({ kind: 'nft', payFrom: 'stake_test1u', nftName: 'Art 01', image: ' ipfs://abc ' }, toSmallest).body, { payFrom: 'stake_test1u', kind: 'nft', name: 'Art 01', quantity: '1', image: 'ipfs://abc', policy: { lockAfter: null } });
  assert.match(mintRequest({ ...base, name: '' }, toSmallest).error, /name/);
  assert.match(mintRequest({ ...base, amount: '1.234' }, toSmallest).error, /at most 2 decimals/);
  assert.match(mintRequest({ ...base, ticker: 'TOO-LONG-TICKER' }, toSmallest).error, /ticker/);
  assert.match(mintRequest({ ...base, name: 'ünïcode' }, toSmallest).error, /plain characters/);
});

test('the policy, in words', () => {
  assert.match(policyText({ lockedAfter: null, open: true }), /^Open/);
  assert.match(policyText({ lockedAfter: Date.now() + 1e6, open: true }), /^Fixed after/);
  assert.match(policyText({ lockedAfter: Date.now() - 1e6, open: false }), /^Locked since/);
});
