// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import assert from 'node:assert/strict';
import test from 'node:test';

test('every sample version matches its recorded hash, and a changed price fails verification', async () => {
  const { samples, verifyRecord } = await import('./record.mjs');
  for (const sample of samples) {
    assert.equal(await verifyRecord(sample.payload, sample.hash), true);
    assert.equal(await verifyRecord({ ...sample.payload, askAmount: 1 }, sample.hash), false);
  }
});

test('the picker lists injected wallet providers and reports the connected network', async () => {
  const { discoverWallets, connectWallet } = await import('./wallet.mjs');
  const extension = {
    name: 'Lace',
    apiVersion: '1.0.0',
    async enable() { return { async getNetworkId() { return 0; } }; },
  };
  assert.deepEqual(discoverWallets({ unrelated: {}, lace: extension }).map(({ name }) => name), ['Lace']);
  assert.deepEqual(discoverWallets(undefined), []);
  assert.deepEqual(await connectWallet(extension), { name: 'Lace', network: 'Testnet' });
});

test('denied wallet access leaves the connection unresolved', async () => {
  const { connectWallet } = await import('./wallet.mjs');
  await assert.rejects(connectWallet({ name: 'Lace', async enable() { throw { code: -3 }; } }),
    /connection was declined/i);
});

