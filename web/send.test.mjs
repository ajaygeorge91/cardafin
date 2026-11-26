// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import assert from 'node:assert/strict';
import test from 'node:test';

const { recipientOf, amountsOf } = await import('./send.mjs');
const { toSmallest } = await import('./auth.mjs');

test('the “to” box: an address, an email, or a username — anything else is nothing', () => {
  assert.deepEqual(recipientOf(' @Alice_K '), { username: 'alice_k' });
  assert.deepEqual(recipientOf('Bob@Example.com'), { email: 'bob@example.com' });
  assert.deepEqual(recipientOf('addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgs68faae'), { address: 'addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgs68faae' });
  assert.equal(recipientOf('a b'), null);
  assert.equal(recipientOf('@x'), null, 'usernames are 3–30 characters');
});

test('amounts: whole units to the smallest, exactly; too many decimals, more than you have, or nothing at all are refused', () => {
  assert.equal(toSmallest('12.5', 6), '12500000');
  assert.equal(toSmallest('1,250', 0), '1250');
  assert.equal(toSmallest('0.0000001', 6), null);
  assert.equal(toSmallest('abc', 6), null);
  const ada = { unit: 'lovelace', name: 'Ada', decimals: 6, max: '20000000', maxText: '20.00 ₳' };
  const drip = { unit: `${'ab'.repeat(28)}44524950`, name: 'DRIP', decimals: 6, max: '1000000', maxText: '1' };
  assert.deepEqual(amountsOf([{ ...ada, value: '10' }, { ...drip, value: '0.5' }], toSmallest), { amounts: { lovelace: '10000000', [drip.unit]: '500000' } });
  assert.match(amountsOf([{ ...ada, value: '30' }], toSmallest).error, /you have 20\.00 ₳/);
  assert.match(amountsOf([{ ...ada, value: '' }], toSmallest).error, /Enter an amount/);
  assert.match(amountsOf([{ ...ada, value: '1.1234567' }], toSmallest).error, /at most 6 decimals/);
});
