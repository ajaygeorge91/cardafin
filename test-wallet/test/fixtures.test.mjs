// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The test wallets live in two files: the phrases here, the public keys in
// src/adapters/testnet/test-wallets.ts (which seeds the test network). If
// they ever disagree, the test network funds addresses no wallet can sign
// for. Regenerate with `node scripts/test-wallets.mjs`.

import assert from 'node:assert/strict';
import test from 'node:test';

import { TEST_WALLETS as PUBLIC } from '../../src/adapters/testnet/test-wallets.ts';
import { mnemonicToEntropy } from '../lib/bip39.js';
import { createHdWallet } from '../lib/cip30.js';
import { TEST_WALLETS } from '../fixtures/test-wallets.js';

test('every test wallet\'s public file matches its recovery phrase, account by account', async () => {
  assert.deepEqual(TEST_WALLETS.map((w) => w.id), PUBLIC.map((w) => w.id));
  for (const w of TEST_WALLETS) {
    const entropy = await mnemonicToEntropy(w.mnemonic);
    const pub = PUBLIC.find((p) => p.id === w.id);
    for (const a of pub.accounts) {
      const hd = await createHdWallet(entropy, a.index, 0);
      assert.equal(hd.accountPublicKeyHex, a.accountPublicKeyHex, `${w.id} account ${a.index}`);
      assert.equal(hd.rewardAddress, a.rewardAddress, `${w.id} account ${a.index}`);
    }
  }
});

test('no phrase leaks into the public file', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../../src/adapters/testnet/test-wallets.ts', import.meta.url), 'utf8');
  for (const w of TEST_WALLETS) {
    assert.ok(!source.includes(w.mnemonic.split(' ').slice(0, 4).join(' ')), `${w.id}'s words`);
  }
});
