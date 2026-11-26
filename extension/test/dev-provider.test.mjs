// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The dev provider against a fake fetch answering as the dev console does
// (bigints as strings, the router's and the harness's error shapes).

import test from 'node:test';
import assert from 'node:assert/strict';

import { createDevProvider } from '../lib/providers/dev.js';

const ADDR = 'addr_test1qqzkxpwrnvu3ylqvj6wupde0pjk4w28zu9893wu55z4upfcuafluqtl6qqeua5h8m66l6mxpvvqh0w7gfuwrs6npgtus705qux';
const STAKE = 'stake_test1uqww5l7q9laqqv7w6tnaad0adnqkxqthh0yy78pcdfs597gejrlds';
const POOL = 'pool1pu5jlj4q9w9jlxeu370a3c9myx47md5j5m2str0naunn2q3lkdy';
const UNIT = `${'ab'.repeat(28)}44524950`;

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function devFake() {
  const calls = [];
  const routes = {
    'GET /testnet/api/tip': () => json({ slot: 43_300_000, epoch: 501, time: 1_760_000_000_000, block: 2_165_000 }),
    'GET /testnet/api/params': () => json({ minFeeA: 44, minFeeB: 155381, coinsPerUtxoByte: 4310, maxTxSize: 16384, maxValSize: 5000, keyDeposit: 2000000, poolDeposit: 500000000 }),
    'POST /testnet/api/utxos': () => json({ utxos: [{ txHash: '11'.repeat(32), outputIndex: 2, address: ADDR, assets: { lovelace: '5000000', [UNIT]: '7' } }] }),
    'GET /testnet/api/account': () => json({ rewardAddress: STAKE, registered: true, poolId: POOL, rewards: '1500000', drep: null, controlled: '6500000', addresses: [ADDR] }),
    'POST /testnet/api/txs': () => json({ txs: [{ hash: '22'.repeat(32), at: 1_760_000_000_000, block: 9, inputs: [{ address: ADDR, assets: { lovelace: '9000000' } }], outputs: [{ address: ADDR, assets: { lovelace: '6800000' } }], fee: '200000', certs: [{ type: 'registration', rewardAddress: STAKE, poolId: null }, { type: 'delegation', rewardAddress: STAKE, poolId: POOL }], withdrawals: [{ rewardAddress: STAKE, amount: '10' }], mint: {} }] }),
    'GET /v1/explorer/assets': () => json({ assets: [{ unit: UNIT, policyId: 'ab'.repeat(28), assetNameHex: '44524950', fingerprint: 'asset1x', name: 'Drip', ticker: 'DRIP', decimals: 6, kind: 'token', image: null, description: null, supply: '100', holderCount: 1 }, { unit: `${UNIT}01`, name: 'Badge', ticker: null, decimals: 0, kind: 'nft', image: 'ipfs://QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG' }] }),
    'GET /v1/explorer/pools': () => json({ pools: [{ poolId: POOL, ticker: 'STAR', name: 'Starlight Stake', marginPercent: 1, fixedCostLovelace: '340000000', pledgeLovelace: '250000000000', liveStakeLovelace: '42300000000000', saturationPercent: 58, retiringEpoch: null, delegators: [{}, {}] }, { poolId: 'pool1other', ticker: 'BLUE', name: 'Blue Harbour', marginPercent: 2.5, fixedCostLovelace: '1', pledgeLovelace: '1', liveStakeLovelace: '1', saturationPercent: 86, retiringEpoch: null, delegators: [] }] }),
  };
  let submits = 0;
  routes['POST /testnet/api/submit'] = () => (++submits === 1 ? json({ hash: 'ab'.repeat(32) }) : json({ error: { code: 'INVALID_REQUEST', message: 'the test network refused the transaction: a signature does not verify' } }, 400));
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ method: init.method ?? 'GET', path: u.pathname, query: Object.fromEntries(u.searchParams), body: init.body ? JSON.parse(init.body) : undefined, origin: u.origin });
    const r = routes[`${init.method ?? 'GET'} ${u.pathname}`];
    return r ? r() : json({ error: { message: 'no' } }, 404);
  };
  return { fetch, calls };
}

test('every call, against the console\'s routes, with amounts as bigints', async () => {
  const { fetch, calls } = devFake();
  const p = createDevProvider({ server: 'http://localhost:8803', fetch, sleep: async () => {} });
  assert.equal(p.network, 'dev');
  assert.equal(p.networkId, 0);
  assert.deepEqual(await p.tip(), { slot: 43_300_000, epoch: 501, time: 1_760_000_000_000, block: 2_165_000 });
  assert.equal((await p.params()).keyDeposit, 2_000_000);
  const [u] = await p.utxos([ADDR, ADDR]);
  assert.deepEqual(u, { txHash: '11'.repeat(32), outputIndex: 2, address: ADDR, assets: { lovelace: 5_000_000n, [UNIT]: 7n } });
  assert.deepEqual(calls.at(-1).body, { addresses: [ADDR] });
  const a = await p.account(STAKE);
  assert.equal(a.registered, true);
  assert.equal(a.rewards, 1_500_000n);
  assert.equal(a.controlled, 6_500_000n);
  assert.equal(calls.at(-1).query.stake, STAKE);
  assert.deepEqual(await p.accountAddresses(STAKE), [ADDR]);
  const [t] = await p.txs([ADDR], { before: 5, limit: 3 });
  assert.deepEqual(calls.at(-1).body, { addresses: [ADDR], limit: 3, before: 5 });
  assert.equal(t.fee, 200_000n);
  assert.deepEqual(t.certs, [{ type: 'registration', stakeAddress: STAKE, poolId: null }, { type: 'delegation', stakeAddress: STAKE, poolId: POOL }]);
  assert.deepEqual(t.withdrawals, [{ rewardAddress: STAKE, amount: 10n }]);
  const info = await p.assets([UNIT, `${UNIT}01`, 'lovelace', 'cd'.repeat(28)]);
  assert.deepEqual(info[UNIT], { name: 'Drip', ticker: 'DRIP', decimals: 6, image: null, isNft: false, description: null });
  assert.equal(info[`${UNIT}01`].image, 'https://ipfs.io/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG');
  assert.equal(info[`${UNIT}01`].isNft, true);
  assert.equal(Object.keys(info).length, 2);
  const pools = await p.pools({ query: 'star' });
  assert.deepEqual(pools, [{ id: POOL, ticker: 'STAR', name: 'Starlight Stake', saturation: 0.58, margin: 0.01, fixedCost: '340000000', pledge: '250000000000', liveStake: '42300000000000', delegators: 2, retiringEpoch: null, current: false }]);
  assert.equal((await p.pools({})).length, 2);
  assert.ok(calls.every((c) => c.origin === 'http://localhost:8803'));
});

test('submit: the hash, or INVALID with the test network\'s reason', async () => {
  const { fetch, calls } = devFake();
  const p = createDevProvider({ fetch, sleep: async () => {} });
  assert.equal(await p.submit('84a0a0f5f6'), 'ab'.repeat(32));
  assert.deepEqual(calls[0].body, { cbor: '84a0a0f5f6' });
  assert.equal(calls[0].origin, 'http://localhost:8787');
  await assert.rejects(p.submit('84a0a0f5f6'), (e) => e.code === 'INVALID' && /signature does not verify/.test(e.message));
});

test('the console not running is NETWORK, said plainly', async () => {
  const p = createDevProvider({ fetch: async () => { throw new TypeError('fetch failed'); }, sleep: async () => {} });
  await assert.rejects(p.tip(), (e) => e.code === 'NETWORK' && /could not reach the dev console/.test(e.message));
});
