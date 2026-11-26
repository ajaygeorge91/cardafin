// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import assert from 'node:assert/strict';
import test from 'node:test';

import { connect, connection, isConnected, list, normaliseOrigin, revoke, revokeWallet } from '../lib/permissions.js';
import { defaults } from '../lib/storage.js';

function state() {
  const s = defaults();
  s.vault = { wallets: [{ id: 'w1', name: 'Alice', kind: 'hd', accounts: [{ index: 0, name: 'Account 0' }, { index: 1, name: 'Savings' }] }] };
  return s;
}

test('origins are scheme://host[:port], web only', () => {
  assert.equal(normaliseOrigin('https://a.example/path?q'), 'https://a.example');
  assert.equal(normaliseOrigin('http://localhost:8787/x'), 'http://localhost:8787');
  assert.equal(normaliseOrigin('chrome-extension://abc'), undefined);
  assert.equal(normaliseOrigin('javascript:alert(1)'), undefined);
  assert.equal(normaliseOrigin('nonsense'), undefined);
});

test('connected per network; another network asks again; revoke ends it', () => {
  const s = state();
  connect(s, 'https://a.example', 'preview', 'w1', 0, 5);
  assert.ok(isConnected(s, 'https://a.example', 'preview'));
  assert.ok(!isConnected(s, 'https://a.example', 'preprod'));
  assert.ok(!isConnected(s, 'https://b.example', 'preview'));
  connect(s, 'https://a.example', 'preprod', 'w1', 0, 9);
  assert.deepEqual(s.sites['https://a.example'], { networks: ['preview', 'preprod'], walletId: 'w1', account: 0, connectedAt: 5 });
  // Another account replaces the grant.
  connect(s, 'https://a.example', 'preview', 'w1', 1, 10);
  assert.deepEqual(s.sites['https://a.example'].networks, ['preview']);
  revoke(s, 'https://a.example');
  assert.ok(!isConnected(s, 'https://a.example', 'preview'));
});

test('a removed wallet or account disconnects its sites', () => {
  const s = state();
  connect(s, 'https://a.example', 'preview', 'w1', 1, 1);
  s.vault.wallets[0].accounts.pop();
  assert.equal(connection(s, 'https://a.example', 'preview'), undefined);
  connect(s, 'https://b.example', 'preview', 'w1', 0, 1);
  revokeWallet(s, 'w1');
  assert.deepEqual(s.sites, {});
});

test('list names the account', () => {
  const s = state();
  connect(s, 'https://a.example', 'preview', 'w1', 1, 7);
  assert.deepEqual(list(s), [{ origin: 'https://a.example', networks: ['preview'], account: { walletId: 'w1', index: 1, name: 'Alice · Savings' }, connectedAt: 7 }]);
});
