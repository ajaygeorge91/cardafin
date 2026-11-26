// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The full view's pure logic (ui/app/logic.js), and that every page module loads.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRoute, routeHash, parseAmount, plainAmount, explorerTxUrl, mintUrl, shortPolicy, whenText, untilText,
  activityTitle, headlineDelta, saturationBar, percent, filterAssets, recipientError, confirmsName, confirmsMainnet,
  NAV, PAGES,
} from '../ui/app/logic.js';

test('parseRoute: pages, args, queries, and the portfolio fallback', () => {
  assert.deepEqual(parseRoute('#/activity'), { page: 'activity', arg: null, query: {} });
  assert.deepEqual(parseRoute('#/nfts/abc%2Fdef'), { page: 'nfts', arg: 'abc/def', query: {} });
  assert.deepEqual(parseRoute('#/send?unit=lovelace&to=%40heidi'), { page: 'send', arg: null, query: { unit: 'lovelace', to: '@heidi' } });
  assert.deepEqual(parseRoute('#/address-book'), { page: 'address-book', arg: null, query: {} });
  for (const h of ['', '#', '#/', '#/nope', undefined, '#/../settings']) assert.equal(parseRoute(h).page, 'portfolio', String(h));
  for (const [page] of NAV) assert.ok(PAGES.includes(page));
});

test('routeHash round-trips through parseRoute', () => {
  const hash = routeHash('send', null, { unit: 'abc', to: '@heidi', empty: '' });
  assert.equal(hash, '#/send?unit=abc&to=%40heidi');
  assert.deepEqual(parseRoute(hash), { page: 'send', arg: null, query: { unit: 'abc', to: '@heidi' } });
  assert.equal(parseRoute(routeHash('nfts', 'x y')).arg, 'x y');
  assert.equal(routeHash('staking'), '#/staking');
});

test('parseAmount: typed text to base units, no floats', () => {
  assert.deepEqual(parseAmount('12.5', 6), { ok: true, value: '12500000' });
  assert.deepEqual(parseAmount('1,234.000001', 6), { ok: true, value: '1234000001' });
  assert.deepEqual(parseAmount('.5', 2), { ok: true, value: '50' });
  assert.deepEqual(parseAmount('007', 0), { ok: true, value: '7' });
  assert.deepEqual(parseAmount('0.1', 1), { ok: true, value: '1' });
  assert.deepEqual(parseAmount('45000000000.000001', 6), { ok: true, value: '45000000000000001' });
  assert.equal(parseAmount('', 6).ok, false);
  assert.equal(parseAmount('0', 6).ok, false);
  assert.equal(parseAmount('0.000', 6).ok, false);
  assert.equal(parseAmount('-1', 6).ok, false);
  assert.equal(parseAmount('1e6', 6).ok, false);
  assert.equal(parseAmount('.', 6).ok, false);
  assert.equal(parseAmount('1.2.3', 6).ok, false);
  assert.match(parseAmount('1.5', 0).error, /no fractions/);
  assert.match(parseAmount('1.234', 2).error, /At most 2/);
});

test('plainAmount is the inverse for the input field', () => {
  assert.equal(plainAmount('12500000', 6), '12.5');
  assert.equal(plainAmount('25000000', 6), '25');
  assert.equal(plainAmount('800', 0), '800');
  assert.equal(plainAmount('1', 6), '0.000001');
  for (const [q, d] of [['1234000001', 6], ['50', 2], ['7', 0]]) assert.equal(parseAmount(plainAmount(q, d), d).value, q);
});

test('explorerTxUrl: the dev console on dev, cexplorer elsewhere', () => {
  const h = 'ab'.repeat(32);
  assert.equal(explorerTxUrl('dev', h), `http://localhost:8787/explorer/tx/${h}`);
  assert.equal(explorerTxUrl('dev', h, 'http://127.0.0.1:9000/'), `http://127.0.0.1:9000/explorer/tx/${h}`);
  assert.equal(explorerTxUrl('preview', h), `https://preview.cexplorer.io/tx/${h}`);
  assert.equal(explorerTxUrl('preprod', h), `https://preprod.cexplorer.io/tx/${h}`);
  assert.equal(explorerTxUrl('mainnet', h), `https://cexplorer.io/tx/${h}`);
  assert.equal(explorerTxUrl('other', h), null);
});

test('mintUrl only when linked', () => {
  assert.equal(mintUrl({ linked: true, server: 'https://cardafin.com/' }), 'https://cardafin.com/tokens');
  assert.equal(mintUrl({ linked: false, server: 'https://cardafin.com' }), null);
  assert.equal(mintUrl(null), null);
});

test('dates: whenText and untilText', () => {
  const now = new Date(2026, 10, 25, 10, 42).getTime();
  assert.equal(whenText(now, now), 'Today, 10:42');
  assert.equal(whenText(new Date(2026, 10, 24, 9, 5).getTime(), now), 'Yesterday, 09:05');
  assert.equal(whenText(new Date(2026, 10, 23, 23, 0).getTime(), now), 'Nov 23');
  assert.equal(whenText(new Date(2025, 0, 2).getTime(), now), 'Jan 2, 2025');
  assert.equal(untilText(now + 48 * 3600e3, now), 'in 2 days');
  assert.equal(untilText(now + 5 * 3600e3, now), 'in 5 hours');
  assert.equal(untilText(now + 60 * 60e3, now), 'in 1 hour');
  assert.equal(untilText(now + 12 * 60e3, now), 'in 12 minutes');
  assert.equal(untilText(now - 1, now), 'soon');
});

test('activity words', () => {
  assert.equal(activityTitle({ kind: 'sent', counterparty: '@heidi' }), 'Sent to @heidi');
  assert.equal(activityTitle({ kind: 'received', counterparty: null }), 'Received');
  assert.equal(activityTitle({ kind: 'contract', counterparty: 'plotmap.com' }), 'Signed for plotmap.com');
  assert.equal(activityTitle({ kind: 'self' }), 'Between your addresses');
  const ada = { unit: 'lovelace', quantity: '-1' };
  const tok = { unit: 'abc', quantity: '-100' };
  assert.equal(headlineDelta([ada, tok]), tok);
  assert.equal(headlineDelta([ada]), ada);
  assert.equal(headlineDelta([]), null);
});

test('saturation bars and percentages', () => {
  assert.deepEqual(saturationBar(0.38), { pct: 38, width: 38, over: false });
  assert.deepEqual(saturationBar(1.12), { pct: 112, width: 100, over: true });
  assert.deepEqual(saturationBar(1), { pct: 100, width: 100, over: false });
  assert.equal(percent(0.015), '1.5%');
  assert.equal(percent(0), '0%');
});

test('filterAssets by name, ticker, policy', () => {
  const assets = [
    { unit: 'lovelace', name: 'ADA', ticker: 'ADA', policyId: '' },
    { unit: 'dc6a', name: 'IvanCoin', ticker: 'IVN', policyId: 'dc6a0d' },
  ];
  assert.equal(filterAssets(assets, '').length, 2);
  assert.deepEqual(filterAssets(assets, 'ivn').map((a) => a.unit), ['dc6a']);
  assert.deepEqual(filterAssets(assets, 'DC6A').map((a) => a.unit), ['dc6a']);
  assert.deepEqual(filterAssets(assets, 'cardano').map((a) => a.unit), ['lovelace']);
});

test('recipients and confirmations', () => {
  assert.equal(recipientError('@heidi'), null);
  assert.equal(recipientError('grace@example.com'), null);
  assert.equal(recipientError('addr_test1qr4v7yp7lmavf0q2ygyz6r8fu4dgxwqnd7a2rgrs8ufyq8n0t3c9e2vdw8yqh8j7s2swftxa8'), null);
  assert.ok(recipientError(''));
  assert.ok(recipientError('heidi'));
  assert.ok(recipientError('addr_test1short'));
  assert.ok(recipientError('stake_test1urqdh6gch0wvaq0d4c9cjxr0wl3fvkvt9tvnh5u2l4qvwkcw8gnvg'));
  assert.equal(confirmsName(' Grace ', 'Grace'), true);
  assert.equal(confirmsName('grace', 'Grace'), false);
  assert.equal(confirmsName('', ''), false);
  assert.equal(confirmsMainnet('I UNDERSTAND'), true);
  assert.equal(confirmsMainnet('i understand'), false);
  assert.equal(shortPolicy('dc6a0d3e9b1f4c7a2d5e8b0f3c6a9d1e4b7f0c2a5d8e1b4f7a0c3d2465'), 'dc6a0d…2465');
});

test('every page module loads and exports render', async () => {
  for (const page of PAGES) {
    const mod = await import(`../ui/app/${page}.js`);
    assert.equal(typeof mod.render, 'function', page);
  }
});
