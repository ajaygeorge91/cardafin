// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import test from 'node:test';
import assert from 'node:assert/strict';

import { sinceText, usernameFrom } from './person.mjs';
import { currentNav, DEV_NAV, MAIN_NAV } from './nav.mjs';

test('a public profile is found by /@username or ?u=, in any case; anything else is no one', () => {
  assert.equal(usernameFrom('/@Grace_K'), 'grace_k');
  assert.equal(usernameFrom('/person', '?u=@heidi'), 'heidi');
  assert.equal(usernameFrom('/@bad name'), null);
  assert.equal(usernameFrom('/person', '?u=<script>'), null);
  assert.equal(sinceText(Date.UTC(2026, 10, 20)), 'On cardafin since November 2026');
});

test('the header: the same four places everywhere; the pages under Wallets light up Wallets; dev tools are separate', () => {
  assert.deepEqual(MAIN_NAV.map((n) => n.label), ['Profile', 'Wallets', 'Explorer', 'Help']);
  assert.equal(currentNav('/wallets'), '/wallets');
  assert.equal(currentNav('/wallet'), '/wallets');
  assert.equal(currentNav('/send.html'), '/wallets');
  assert.equal(currentNav('/explorer'), '/explorer');
  assert.equal(currentNav('/@grace'), undefined);
  assert.deepEqual(DEV_NAV.map((d) => d.href), ['/testnet', '/inbox', '/drafts', '/build']);
  assert.equal(MAIN_NAV.some((n) => DEV_NAV.some((d) => d.href === n.href)), false, 'no dev tool among the main places');
});
