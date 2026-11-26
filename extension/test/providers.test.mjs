// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Choosing a provider by network, and that each has the contract's shape.

import test from 'node:test';
import assert from 'node:assert/strict';

import { createProvider, DEFAULT_DEV_SERVER, NETWORKS, ProviderError } from '../lib/providers/index.js';

const METHODS = ['tip', 'params', 'utxos', 'accountAddresses', 'account', 'txs', 'assets', 'pools', 'submit'];

test('each network gets a provider with every method of the contract', () => {
  const fetch = async () => new Response('[]');
  for (const network of NETWORKS) {
    const p = createProvider({ network, fetch });
    assert.equal(p.network, network);
    assert.equal(p.networkId, network === 'mainnet' ? 1 : 0);
    for (const m of METHODS) assert.equal(typeof p[m], 'function', `${network}.${m}`);
  }
  assert.throws(() => createProvider({ network: 'testnet', fetch }), /unknown network/);
});

test('dev points at the configured console; Koios networks at Koios', async () => {
  const seen = [];
  const fetch = async (url) => {
    seen.push(url);
    return new Response(JSON.stringify(url.includes('testnet') ? { slot: 1, epoch: 2, time: 3, block: 4 } : [{ abs_slot: 1, epoch_no: 2, block_time: 3, block_height: 4 }]));
  };
  await createProvider({ network: 'dev', fetch }).tip();
  await createProvider({ network: 'dev', fetch, devServer: 'http://localhost:8803' }).tip();
  await createProvider({ network: 'preprod', fetch }).tip();
  assert.deepEqual(seen, [`${DEFAULT_DEV_SERVER}/testnet/api/tip`, 'http://localhost:8803/testnet/api/tip', 'https://preprod.koios.rest/api/v1/tip']);
  assert.equal(DEFAULT_DEV_SERVER, 'http://localhost:8787');
});

test('errors are ProviderErrors with a code', async () => {
  const p = createProvider({ network: 'preview', fetch: async () => new Response('nope', { status: 404 }), sleep: async () => {} });
  await assert.rejects(p.tip(), (e) => e instanceof ProviderError && e.code === 'NETWORK');
});
