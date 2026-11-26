// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The Koios provider against a fake fetch answering with Koios-shaped rows:
// every call, batching, 1000-row pages, the timeout, one retry, and errors.

import test from 'node:test';
import assert from 'node:assert/strict';

import { createKoiosProvider, KOIOS_URLS } from '../lib/providers/koios.js';
import { labelPrefix } from '../lib/assets.js';

const ADDR = 'addr_test1qqzkxpwrnvu3ylqvj6wupde0pjk4w28zu9893wu55z4upfcuafluqtl6qqeua5h8m66l6mxpvvqh0w7gfuwrs6npgtus705qux';
const STAKE = 'stake_test1uqww5l7q9laqqv7w6tnaad0adnqkxqthh0yy78pcdfs597gejrlds';
const POLICY = 'ab'.repeat(28);
const POOL = 'pool1pu5jlj4q9w9jlxeu370a3c9myx47md5j5m2str0naunn2q3lkdy';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A fake fetch: routes { 'POST /address_utxos': (url, body) => Response }, and the calls it saw. */
function fake(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const path = u.pathname.replace('/api/v1', '');
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    calls.push({ method, path, query: Object.fromEntries(u.searchParams), body, headers: init.headers ?? {} });
    const route = routes[`${method} ${path}`];
    if (!route) return json({ message: `no route ${method} ${path}` }, 404);
    return route(u, body, calls.length);
  };
  return { fetch, calls };
}

const provider = (routes, opts = {}) => {
  const f = fake(routes);
  return { p: createKoiosProvider({ network: 'preview', fetch: f.fetch, sleep: async () => {}, ...opts }), calls: f.calls };
};

const TIP = [{ hash: 'aa'.repeat(32), epoch_no: 1100, abs_slot: 95_000_000, epoch_slot: 1000, block_height: 3_400_000, block_time: 1_760_000_000 }];

test('the networks point at Koios v1', () => {
  assert.equal(KOIOS_URLS.preview, 'https://preview.koios.rest/api/v1');
  assert.equal(KOIOS_URLS.preprod, 'https://preprod.koios.rest/api/v1');
  assert.equal(KOIOS_URLS.mainnet, 'https://api.koios.rest/api/v1');
  assert.equal(createKoiosProvider({ network: 'mainnet', fetch: async () => json([]) }).networkId, 1);
});

test('tip and params: epoch_params for the tip epoch, numbers as the core wants them, cached per epoch', async () => {
  const { p, calls } = provider({
    'GET /tip': () => json(TIP),
    'GET /epoch_params': (u) => json([{ epoch_no: Number(u.searchParams.get('_epoch_no')), min_fee_a: 44, min_fee_b: 155381, max_tx_size: 16384, max_val_size: '5000', key_deposit: '2000000', pool_deposit: '500000000', coins_per_utxo_size: '4310' }]),
  });
  assert.deepEqual(await p.tip(), { slot: 95_000_000, epoch: 1100, time: 1_760_000_000_000, block: 3_400_000 });
  const params = await p.params();
  assert.deepEqual(params, { minFeeA: 44, minFeeB: 155381, coinsPerUtxoByte: 4310, maxTxSize: 16384, maxValSize: 5000, keyDeposit: 2_000_000, poolDeposit: 500_000_000 });
  assert.equal(calls.find((c) => c.path === '/epoch_params').query._epoch_no, '1100');
  await p.params();
  assert.equal(calls.filter((c) => c.path === '/epoch_params').length, 1);
});

const utxoRow = (i, extra = []) => ({ tx_hash: i.toString(16).padStart(64, '0'), tx_index: i % 3, address: ADDR, value: String(1_000_000 + i), stake_address: STAKE, asset_list: extra });

test('utxos: address_utxos, extended, in batches of 100 addresses, every 1000-row page', async () => {
  const { p, calls } = provider({
    'POST /address_utxos': (u, body) => {
      const offset = Number(u.searchParams.get('offset'));
      assert.equal(u.searchParams.get('limit'), '1000');
      assert.equal(body._extended, true);
      if (body._addresses.length === 100 && offset === 0) return json(Array.from({ length: 1000 }, (_, i) => utxoRow(i)));
      if (body._addresses.length === 100) return json([utxoRow(5000, [{ policy_id: POLICY, asset_name: '44524950', quantity: '7', decimals: 0 }])]);
      return json([]);
    },
  });
  const addresses = Array.from({ length: 150 }, (_, i) => `${ADDR}${i}`);
  const utxos = await p.utxos(addresses);
  assert.equal(utxos.length, 1001);
  assert.deepEqual(utxos[1000], { txHash: (5000).toString(16).padStart(64, '0'), outputIndex: 5000 % 3, address: ADDR, assets: { lovelace: 1_005_000n, [`${POLICY}44524950`]: 7n } });
  assert.equal(typeof utxos[0].assets.lovelace, 'bigint');
  assert.deepEqual(calls.map((c) => [c.body._addresses.length, c.query.offset]), [[100, '0'], [100, '1000'], [50, '0']]);
});

test('utxosByCredentials: credential_utxos', async () => {
  const { p, calls } = provider({ 'POST /credential_utxos': () => json([utxoRow(1)]) });
  const u = await p.utxosByCredentials(['ee'.repeat(28)]);
  assert.equal(u.length, 1);
  assert.deepEqual(calls[0].body, { _payment_credentials: ['ee'.repeat(28)], _extended: true });
});

test('account: account_info; accountAddresses: account_addresses with empty ones; rewardHistory: account_rewards', async () => {
  const { p, calls } = provider({
    'POST /account_info': () => json([{ stake_address: STAKE, status: 'registered', delegated_pool: POOL, delegated_drep: 'drep_always_abstain', total_balance: '12500000', utxo: '10000000', rewards: '3000000', withdrawals: '500000', rewards_available: '2500000', deposit: '2000000', reserves: '0', treasury: '0' }]),
    'POST /account_addresses': () => json([{ stake_address: STAKE, addresses: [ADDR, `${ADDR}x`, ADDR] }]),
    'POST /account_rewards': () => json([{ stake_address: STAKE, rewards: [{ earned_epoch: 1098, spendable_epoch: 1100, amount: '1234', type: 'member', pool_id: POOL }] }]),
  });
  assert.deepEqual(await p.account(STAKE), { registered: true, poolId: POOL, rewards: 2_500_000n, controlled: 12_500_000n, drep: 'drep_always_abstain', deposit: 2_000_000n });
  assert.deepEqual(await p.accountAddresses(STAKE), [ADDR, `${ADDR}x`]);
  assert.deepEqual(calls[1].body, { _stake_addresses: [STAKE], _empty: true });
  assert.deepEqual(await p.rewardHistory(STAKE), [{ epoch: 1098, spendableEpoch: 1100, amount: 1234n, type: 'member', poolId: POOL }]);
});

test('an account Koios does not know is unregistered and empty', async () => {
  const { p } = provider({ 'POST /account_info': () => json([]) });
  assert.deepEqual(await p.account(STAKE), { registered: false, poolId: null, rewards: 0n, controlled: 0n, drep: null, deposit: 0n });
});

const txRow = (hash, height, extra = {}) => ({
  tx_hash: hash,
  block_height: height,
  block_time: 1_760_000_000 + height,
  fee: '180000',
  inputs: [{ payment_addr: { bech32: ADDR, cred: 'x' }, stake_addr: STAKE, tx_hash: 'cc'.repeat(32), tx_index: 0, value: '5000000', asset_list: [] }],
  outputs: [{ payment_addr: { bech32: `${ADDR}x`, cred: 'y' }, stake_addr: null, tx_hash: hash, tx_index: 0, value: '4820000', asset_list: [{ policy_id: POLICY, asset_name: '', quantity: '1' }] }],
  withdrawals: [],
  assets_minted: [],
  certificates: [],
  ...extra,
});

test('txs: address_txs newest first (before as block_time), then tx_info in batches, as TxSummary', async () => {
  const { p, calls } = provider({
    'POST /address_txs': (u) => {
      assert.equal(u.searchParams.get('order'), 'block_height.desc');
      assert.equal(u.searchParams.get('block_time'), 'lt.1760000500');
      return json([{ tx_hash: '01'.repeat(32), epoch_no: 1, block_height: 10, block_time: 1 }, { tx_hash: '02'.repeat(32), epoch_no: 1, block_height: 20, block_time: 2 }]);
    },
    'POST /tx_info': (u, body) => {
      assert.equal(body._inputs, true);
      assert.equal(body._certs, true);
      assert.equal(body._withdrawals, true);
      return json(body._tx_hashes.map((h) => txRow(h, h === '02'.repeat(32) ? 20 : 10, h === '02'.repeat(32) ? {
        withdrawals: [{ amount: '777', stake_addr: STAKE }],
        certificates: [{ index: 0, type: 'stake_registration', info: { stake_address: STAKE } }, { index: 1, type: 'delegation', info: { stake_address: STAKE, pool_id_bech32: POOL } }, { index: 2, type: 'pool_update', info: {} }],
        assets_minted: [{ policy_id: POLICY, asset_name: '44', quantity: '-3' }],
      } : {})));
    },
  });
  const txs = await p.txs([ADDR], { before: 1_760_000_500_999, limit: 5 });
  assert.deepEqual(txs.map((t) => t.hash), ['02'.repeat(32), '01'.repeat(32)]);
  const t = txs[0];
  assert.equal(t.at, (1_760_000_000 + 20) * 1000);
  assert.equal(t.fee, 180_000n);
  assert.deepEqual(t.inputs[0], { address: ADDR, assets: { lovelace: 5_000_000n } });
  assert.deepEqual(t.outputs[0].assets, { lovelace: 4_820_000n, [POLICY]: 1n });
  assert.deepEqual(t.withdrawals, [{ rewardAddress: STAKE, amount: 777n }]);
  assert.deepEqual(t.certs.map((c) => c.type), ['registration', 'delegation', 'other']);
  assert.equal(t.certs[1].poolId, POOL);
  assert.deepEqual(t.mint, { [`${POLICY}44`]: -3n });
  assert.equal(calls.filter((c) => c.path === '/tx_info').length, 1);
});

test('assets: asset_info with the CIP-68 reference token asked for too; registry, CIP-25 and CIP-68 folded', async () => {
  const ft = `${POLICY}44524950`;
  const nft = `${POLICY}4e465431`;
  const user222 = `${'cd'.repeat(28)}${labelPrefix(222)}426164676531`;
  const ref100 = `${'cd'.repeat(28)}${labelPrefix(100)}426164676531`;
  const { p, calls } = provider({
    'POST /asset_info': (u, body) => json(body._asset_list.map(([policy, name]) => {
      const unit = policy + name;
      if (unit === ft) return { policy_id: policy, asset_name: name, total_supply: '1000000000', token_registry_metadata: { name: 'Drip', ticker: 'DRIP', decimals: 6, logo: 'iVBORw0KGgo=', description: 'A token' }, minting_tx_metadata: null, cip68_metadata: null };
      if (unit === nft) return { policy_id: policy, asset_name: name, total_supply: '1', token_registry_metadata: null, minting_tx_metadata: { 721: { [POLICY]: { NFT1: { name: 'Night One', image: ['ipfs://QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG', ''] } } } }, cip68_metadata: null };
      if (unit === user222) return { policy_id: policy, asset_name: name, total_supply: '1', cip68_metadata: null };
      if (unit === ref100) return { policy_id: policy, asset_name: name, total_supply: '1', cip68_metadata: { 100: { constructor: 0, fields: [{ map: [{ k: { bytes: '6e616d65' }, v: { bytes: '4261646765204f6e65' } }, { k: { bytes: '696d616765' }, v: { bytes: Buffer.from('ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi').toString('hex') } }] }, { int: 1 }] } } };
      return null;
    }).filter(Boolean)),
  });
  const info = await p.assets([ft, nft, user222, 'lovelace']);
  assert.deepEqual(calls[0].body._asset_list.map((x) => x.join('')).sort(), [ft, nft, user222, ref100].sort());
  assert.deepEqual(info[ft], { name: 'Drip', ticker: 'DRIP', decimals: 6, image: 'data:image/png;base64,iVBORw0KGgo=', isNft: false, description: 'A token' });
  assert.equal(info[nft].name, 'Night One');
  assert.equal(info[nft].image, 'https://ipfs.io/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG');
  assert.equal(info[nft].isNft, true);
  assert.equal(info[user222].name, 'Badge One');
  assert.equal(info[user222].image, 'https://ipfs.io/ipfs/bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi');
  assert.equal(info[user222].isNft, true);
  assert.equal('lovelace' in info, false);
});

test('pools: pool_list (registered, by stake, ticker search) then pool_info, as Pool', async () => {
  const { p, calls } = provider({
    'GET /pool_list': () => json([{ pool_id_bech32: POOL, pool_id_hex: '0f'.repeat(28), ticker: 'STAR', margin: 0.015, fixed_cost: '340000000', pledge: '1000', pool_status: 'registered', active_stake: '42000000000000', retiring_epoch: null }]),
    'POST /pool_info': () => json([{ pool_id_bech32: POOL, margin: 0.015, fixed_cost: '340000000', pledge: '1000', meta_json: { name: 'Starlight', ticker: 'STAR' }, live_stake: '43000000000000', live_delegators: 812, live_saturation: 57.3, retiring_epoch: null }]),
  });
  const pools = await p.pools({ query: 'star' });
  assert.deepEqual(pools, [{ id: POOL, ticker: 'STAR', name: 'Starlight', saturation: 0.573, margin: 0.015, fixedCost: '340000000', pledge: '1000', liveStake: '43000000000000', delegators: 812, retiringEpoch: null, current: false }]);
  assert.equal(calls[0].query.ticker, 'ilike.*star*');
  assert.equal(calls[0].query.pool_status, 'eq.registered');
  assert.deepEqual(calls[1].body, { _pool_bech32_ids: [POOL] });
  await p.pools({ query: POOL });
  assert.equal(calls[2].query.pool_id_bech32, `eq.${POOL}`);
});

test('submit: POST submittx as application/cbor bytes; a refusal is INVALID with the node\'s reason', async () => {
  let n = 0;
  const { p, calls } = provider({
    'POST /submittx': () => (++n === 1 ? new Response(JSON.stringify('ab'.repeat(32)), { status: 202 }) : new Response('{"message":"ConwayUtxowFailure (MissingVKeyWitnessesUTXOW ...)"}', { status: 400 })),
  });
  assert.equal(await p.submit('84a0a0f5f6'), 'ab'.repeat(32));
  assert.equal(calls[0].headers['content-type'], 'application/cbor');
  assert.deepEqual([...calls[0].body], [0x84, 0xa0, 0xa0, 0xf5, 0xf6]);
  await assert.rejects(p.submit('84a0a0f5f6'), (e) => e.code === 'INVALID' && /MissingVKeyWitnesses/.test(e.message));
  await assert.rejects(p.submit('zz'), (e) => e.code === 'INVALID');
});

test('one retry on 429 and 5xx, then NETWORK', async () => {
  let n = 0;
  const { p } = provider({ 'GET /tip': () => (++n === 1 ? json({ message: 'slow down' }, 429) : json(TIP)) });
  assert.equal((await p.tip()).epoch, 1100);
  const down = provider({ 'GET /tip': () => json({ message: 'upstream' }, 503) });
  await assert.rejects(down.p.tip(), (e) => e.code === 'NETWORK' && /503/.test(e.message));
  assert.equal(down.calls.length, 2);
  const bad = provider({ 'GET /tip': () => json({ message: 'bad filter', hint: 'x' }, 400) });
  await assert.rejects(bad.p.tip(), (e) => e.code === 'NETWORK' && /bad filter/.test(e.message));
  assert.equal(bad.calls.length, 1, 'a 400 is not retried');
});

test('a request that does not answer times out as NETWORK; an unreachable host too', async () => {
  const hang = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  const p = createKoiosProvider({ network: 'preview', fetch: hang, timeoutMs: 5, sleep: async () => {} });
  await assert.rejects(p.tip(), (e) => e.code === 'NETWORK' && /in time/.test(e.message));
  const off = createKoiosProvider({ network: 'preview', fetch: async () => { throw new TypeError('fetch failed'); }, sleep: async () => {} });
  await assert.rejects(off.tip(), (e) => e.code === 'NETWORK' && /could not reach/.test(e.message));
});
