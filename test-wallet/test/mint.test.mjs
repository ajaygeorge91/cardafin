// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Making a token from start to finish, with real keys: cardafin builds the
// mint under a policy locked to Alice's own key, the test wallet shows
// "Mint 1,000 …" and signs, the test network checks the policy script, the
// signature, the time limit and the metadata, and the token exists — named,
// in Alice's account, in the explorer. Then she mints more, burns some, and
// finds a locked policy locked.

import assert from 'node:assert/strict';
import test from 'node:test';

import { seededTestnet, testWalletAccount } from '../../src/adapters/testnet/scenario.ts';
import { TEST_WALLETS as PUBLIC_WALLETS } from '../../src/adapters/testnet/test-wallets.ts';
import { SqliteDatabase } from '../../src/adapters/sqlite/database.ts';
import { ok } from '../../src/core/result.ts';
import { migrate } from '../../src/services/migrations.ts';
import { ACCOUNTS_MIGRATIONS } from '../../src/capabilities/accounts/migrations.ts';
import { ASSETS_MIGRATIONS } from '../../src/capabilities/assets/migrations.ts';
import { AccountsFunds } from '../../src/capabilities/accounts/funds.ts';
import { AccountsService } from '../../src/capabilities/accounts/service.ts';
import { SqlWalletStore } from '../../src/capabilities/accounts/store.ts';
import { SqlPaymentStore } from '../../src/capabilities/accounts/payments-store.ts';
import { TokensService } from '../../src/capabilities/assets/service.ts';
import { SqlTokenStore } from '../../src/capabilities/assets/store.ts';
import { createWalletService } from '../lib/service.js';

const ORIGIN = 'http://localhost:8787';
const stake = (w, a = 0) => testWalletAccount(w, a).rewardAddress;
const keyOf = (w, a) => PUBLIC_WALLETS.find((x) => x.id === w).accounts[a].accountPublicKeyHex;

async function setup() {
  const db = new SqliteDatabase(':memory:');
  await migrate(db, [...ACCOUNTS_MIGRATIONS, ...ASSETS_MIGRATIONS]);
  let now = Date.now();
  const clock = { now: () => now };
  const net = seededTestnet({ now: () => now });
  const account = { accountId: 'acct_alice', createdAt: 0, credentials: [{ ref: { kind: 'wallet', rewardAddress: stake('alice') }, linkedAt: 1, label: 'Cardafin Web Wallet' }] };
  const links = { get: async () => account, findByCredential: async () => account, create: async () => ok(null), link: async () => ok(null), unlink: async () => ok(null), touch: async () => {} };
  const chain = { accounts: net, stake: net, assets: net, submitter: net, explorer: net };
  const acc = new AccountsService({ store: new SqlWalletStore(db), links, chain, network: 'Preview', clock, payments: new SqlPaymentStore(db) });
  const session = { id: 's', accountId: 'acct_alice', client: 'web', credential: { kind: 'email', email: 'x' }, issuedAt: 0, expiresAt: 1e15 };
  assert.ok((await acc.connect(session, { rewardAddress: stake('alice'), accounts: [0, 1].map((i) => ({ index: i, publicKeyHex: keyOf('alice', i) })), walletName: 'Alice' })).ok);
  const funds = new AccountsFunds({ db, links, chain, network: 'Preview', clock });
  const tokens = new TokensService({ store: new SqlTokenStore(db), funds, chain, clock });
  let data = {};
  const asked = [];
  const wallet = createWalletService({
    storage: { async get() { return structuredClone(data); }, async set(p) { data = { ...data, ...structuredClone(p) }; } },
    askUser: async (request) => { asked.push(request); return true; },
  });
  await wallet.wallet('loadTestWallets');
  await wallet.page(ORIGIN, 'enable');
  await wallet.wallet('selectWallet', ['alice']);
  const sign = async (q) => tokens.submit(session, { id: q.value.id, witnessSetHex: await wallet.page(ORIGIN, 'signTx', [q.value.txHex, false]) });
  return { net, tokens, session, sign, asked, advance: (ms) => { now += ms; } };
}

test('Alice makes 1,000.00 ALC: her wallet shows the mint and signs; the network checks the policy; the token is hers, named', async () => {
  const { net, tokens, session, sign, asked } = await setup();
  const q = await tokens.quoteMint(session, { payFrom: stake('alice'), kind: 'token', name: 'Alice Coin', ticker: 'alc', decimals: 2, quantity: '100000', policy: { lockAfter: null }, description: 'Made on the test network.' });
  assert.ok(q.ok, q.ok ? '' : q.error.message);
  assert.equal(q.value.summary.ticker, 'ALC');
  const done = await sign(q);
  assert.ok(done.ok, done.ok ? '' : done.error.message);
  const shown = asked.at(-1);
  assert.deepEqual(shown.mint.map((m) => [m.name, m.quantity]), [['Alice Coin', '100000']], 'the wallet shows what it mints');
  const info = (await net.describe([q.value.summary.unit])).get(q.value.summary.unit);
  assert.deepEqual([info.name, info.ticker, info.decimals, info.kind, info.description], ['Alice Coin', 'ALC', 2, 'token', 'Made on the test network.'], 'named from its CIP-25 metadata');
  const asset = await net.assetDetail(q.value.summary.unit, 5);
  assert.equal(asset.supply, 100_000n);
  assert.equal(asset.mints[0].quantity, 100_000n);
  const held = (await net.stakeDetail(stake('alice'), 5)).total[q.value.summary.unit];
  assert.equal(held, 100_000n, "in Alice's account");
  const list = (await tokens.list(session)).tokens;
  assert.deepEqual(list.map((t) => [t.name, t.supply, t.open]), [['Alice Coin', '100000', true]]);
});

test('more of it, some burned; the network refuses a signature from the wrong key', async () => {
  const { net, tokens, session, sign } = await setup();
  const first = await tokens.quoteMint(session, { payFrom: stake('alice'), kind: 'token', name: 'Alice Coin', quantity: '500', policy: { lockAfter: null } });
  assert.ok((await sign(first)).ok);
  const more = await tokens.quoteMint(session, { payFrom: stake('alice'), kind: 'token', name: 'Alice Coin', quantity: '250', policy: { id: first.value.summary.policyId } });
  assert.ok(more.ok, more.ok ? '' : more.error.message);
  assert.equal(more.value.summary.unit, first.value.summary.unit, 'the same token');
  assert.ok((await sign(more)).ok);
  const burn = await tokens.quoteBurn(session, { unit: first.value.summary.unit, quantity: '100', payFrom: stake('alice') });
  assert.ok(burn.ok, burn.ok ? '' : burn.error.message);
  assert.ok((await sign(burn)).ok);
  assert.equal((await net.assetDetail(first.value.summary.unit, 5)).supply, 650n);
  assert.deepEqual((await tokens.list(session)).tokens.map((t) => [t.supply, t.mints, t.burns]), [['650', 2, 1]]);
  const tooMuch = await tokens.quoteBurn(session, { unit: first.value.summary.unit, quantity: '9999', payFrom: stake('alice') });
  assert.equal(tooMuch.ok, false);
  const unsigned = await tokens.quoteMint(session, { payFrom: stake('alice'), kind: 'token', name: 'Alice Coin', quantity: '1', policy: { id: first.value.summary.policyId } });
  const forged = await tokens.submit(session, { id: unsigned.value.id, witnessSetHex: 'a0' });
  assert.match(forged.ok ? '' : forged.error.message, /not signed for|did not sign|does not allow/);
});

test('an NFT is one of a kind, under a policy that locks; after the lock nothing more can be minted or burned', async () => {
  const { net, tokens, session, sign, advance } = await setup();
  const lockAfter = Date.now() + 30 * 60 * 1000;
  const q = await tokens.quoteMint(session, { payFrom: stake('alice'), kind: 'nft', name: 'Alice Art 01', quantity: '1', policy: { lockAfter } });
  assert.ok(q.ok, q.ok ? '' : q.error.message);
  assert.ok((await sign(q)).ok);
  const info = (await net.describe([q.value.summary.unit])).get(q.value.summary.unit);
  assert.equal(info.kind, 'nft');
  assert.match(info.image, /^data:image\/svg\+xml;base64,/, 'a picture made for it');
  const twin = await tokens.quoteMint(session, { payFrom: stake('alice'), kind: 'nft', name: 'Alice Art 01', quantity: '1', policy: { id: q.value.summary.policyId } });
  assert.equal(twin.ok ? '' : twin.error.details.reason, 'exists');
  advance(31 * 60 * 1000);
  const late = await tokens.quoteBurn(session, { unit: q.value.summary.unit, quantity: '1', payFrom: stake('alice') });
  assert.equal(late.ok ? '' : late.error.details.reason, 'locked');
  assert.equal((await tokens.list(session)).tokens[0].open, false);
});
