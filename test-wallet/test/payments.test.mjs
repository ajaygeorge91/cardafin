// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A payment from start to finish, with real keys: cardafin builds it, the
// test wallet shows it and signs it, the test network checks every
// signature and applies it. Then the recipient moves it out of the inbox —
// signed by the wallet with the inbox account's keys.

import assert from 'node:assert/strict';
import test from 'node:test';

import { seededTestnet, testWalletAccount } from '../../src/adapters/testnet/scenario.ts';
import { TEST_WALLETS as PUBLIC_WALLETS } from '../../src/adapters/testnet/test-wallets.ts';
import { SqliteDatabase } from '../../src/adapters/sqlite/database.ts';
import { ok } from '../../src/core/result.ts';
import { migrate } from '../../src/services/migrations.ts';
import { ACCOUNTS_MIGRATIONS } from '../../src/capabilities/accounts/migrations.ts';
import { PaymentsService } from '../../src/capabilities/accounts/payments.ts';
import { SqlPaymentStore } from '../../src/capabilities/accounts/payments-store.ts';
import { AccountsService } from '../../src/capabilities/accounts/service.ts';
import { SqlWalletStore } from '../../src/capabilities/accounts/store.ts';
import { DRIP } from '../../src/adapters/testnet/scenario.ts';
import { createWalletService } from '../lib/service.js';

const ORIGIN = 'http://localhost:8787';
const stake = (w, a = 0) => testWalletAccount(w, a).rewardAddress;
const keyOf = (w, a) => PUBLIC_WALLETS.find((x) => x.id === w).accounts[a].accountPublicKeyHex;

async function setup() {
  const db = new SqliteDatabase(':memory:');
  await migrate(db, ACCOUNTS_MIGRATIONS);
  const net = seededTestnet();
  const people = [
    { id: 'acct_alice', username: 'alice_k', email: 'alice@example.com', wallet: 'alice' },
    { id: 'acct_bob', username: 'bob', email: 'bob@example.com', wallet: 'bob' },
  ];
  const accounts = new Map(people.map((p) => [p.id, { accountId: p.id, createdAt: 0, credentials: [{ ref: { kind: 'email', email: p.email }, linkedAt: 0 }, { ref: { kind: 'wallet', rewardAddress: stake(p.wallet) }, linkedAt: 1, label: 'Cardafin Web Wallet' }] }]));
  const links = {
    get: async (id) => accounts.get(id),
    findByCredential: async (ref) => [...accounts.values()].find((a) => a.credentials.some((c) => JSON.stringify(c.ref) === JSON.stringify(ref))),
    create: async () => ok(null), link: async () => ok(null), unlink: async () => ok(null), touch: async () => {},
  };
  const person = (p) => p && { accountId: p.id, username: p.username, displayName: null };
  const directory = {
    get: async (id) => person(people.find((p) => p.id === id)),
    byUsername: async (u) => person(people.find((p) => p.username === u)),
    searchUsernames: async () => [],
  };
  const mail = [];
  const clock = { now: () => Date.now() };
  const store = new SqlPaymentStore(db);
  const chain = { accounts: net, stake: net, assets: net, delegator: net, submitter: net };
  const acc = new AccountsService({ store: new SqlWalletStore(db), links, chain, network: 'Preview', clock, payments: store });
  const pay = new PaymentsService({ payments: store, accounts: acc, links, people: directory, chain, mailer: { send: async (e) => { mail.push(e); } }, network: 'Preview', clock });
  const session = (id) => ({ id: `s-${id}`, accountId: id, client: 'web', credential: { kind: 'email', email: 'x' }, issuedAt: 0, expiresAt: 1e15 });
  for (const [id, w, idx] of [['acct_alice', 'alice', [0, 1]], ['acct_bob', 'bob', [0, 1]]]) {
    const r = await acc.connect(session(id), { rewardAddress: stake(w), accounts: idx.map((i) => ({ index: i, publicKeyHex: keyOf(w, i) })), walletName: w });
    assert.ok(r.ok, r.ok ? '' : r.error.message);
  }

  let data = {};
  const asked = [];
  const wallet = createWalletService({
    storage: { async get() { return structuredClone(data); }, async set(p) { data = { ...data, ...structuredClone(p) }; } },
    askUser: async (request) => { asked.push(request); return true; },
  });
  await wallet.wallet('loadTestWallets');
  await wallet.page(ORIGIN, 'enable');
  return { net, store, pay, acc, session, mail, wallet, asked };
}

test('Alice pays @bob ada and a token; her wallet signs; the network accepts; Bob gets it at a one-time address and an email', async () => {
  const { net, store, pay, session, mail, wallet, asked } = await setup();
  const q = await pay.quote(session('acct_alice'), { to: { username: 'bob' }, amounts: { lovelace: '25000000', [DRIP.unit]: '100000000' }, note: 'thanks for dinner' });
  assert.ok(q.ok && q.value.status === 'open', q.ok ? '' : q.error.message);
  await wallet.wallet('selectWallet', ['alice']);
  const witnessSetHex = await wallet.page(ORIGIN, 'signTx', [q.value.txHex, false]);
  const shown = asked.at(-1);
  assert.equal(shown.kind, 'sign-tx');
  assert.equal(shown.outputs[0].yours, false);
  assert.deepEqual(shown.outputs[0].tokens.map((t) => [t.name, t.quantity]), [['DRIP', '100000000']]);
  assert.ok(shown.outputs.slice(1).every((o) => o.yours), 'the rest is change, back to Alice');

  const done = await pay.submit(session('acct_alice'), { id: q.value.id, witnessSetHex });
  assert.ok(done.ok, done.ok ? '' : done.error.message);
  const to = (await store.get(q.value.id)).toAddress;
  assert.equal(to, testWalletAccount('bob', 1).address('enterprise', 'external', 0).address, "Bob's inbox, account 1, #0");
  const there = (await net.getUtxosBatch([to])).get(to);
  assert.equal(there[0].assets.lovelace, 25_000_000n);
  assert.equal(there[0].assets[DRIP.unit], 100_000_000n);
  assert.match(mail.find((m) => m.to === 'bob@example.com')?.text ?? '', /@alice_k sent you 25\.00 ₳ \+ 100 DRIP[\s\S]*thanks for dinner/);
  const bobSees = (await pay.activity(session('acct_bob'))).items[0];
  assert.deepEqual([bobSees.direction, bobSees.counterpart, bobSees.status, bobSees.note], ['received', '@alice_k', 'paid', 'thanks for dinner']);
  const again = await pay.submit(session('acct_alice'), { id: q.value.id, witnessSetHex });
  assert.equal(again.ok, false, 'paid once');
});

test("Bob moves his inbox to his account: his wallet signs with the inbox account's keys", async () => {
  const { net, pay, acc, session, wallet } = await setup();
  const q = await pay.quote(session('acct_alice'), { to: { username: 'bob' }, amounts: { lovelace: '30000000' } });
  await wallet.wallet('selectWallet', ['alice']);
  assert.ok((await pay.submit(session('acct_alice'), { id: q.value.id, witnessSetHex: await wallet.page(ORIGIN, 'signTx', [q.value.txHex, false]) })).ok);

  const move = await pay.move(session('acct_bob'), { from: stake('bob', 1), to: stake('bob', 0) });
  assert.ok(move.ok, move.ok ? '' : move.error.message);
  await wallet.wallet('selectWallet', ['bob']);
  const signed = await wallet.page(ORIGIN, 'signTx', [move.value.txHex, false]);
  const moved = await pay.submit(session('acct_bob'), { id: move.value.id, witnessSetHex: signed });
  assert.ok(moved.ok, moved.ok ? '' : moved.error.message);
  const landed = (await net.getUtxosBatch([move.value.summary.toAddress])).get(move.value.summary.toAddress);
  assert.equal(landed[0].assets.lovelace, 30_000_000n - BigInt(move.value.summary.fee));
  const inbox = await acc.spendable('acct_bob', stake('bob', 1));
  assert.equal(inbox.value.utxos.length, 0, 'the inbox is empty');
});

test('a signature that is not for this payment is refused by the network, and the payment stays open', async () => {
  const { pay, session, wallet } = await setup();
  const a = await pay.quote(session('acct_alice'), { to: { username: 'bob' }, amounts: { lovelace: '5000000' } });
  const b = await pay.quote(session('acct_alice'), { to: { username: 'bob' }, amounts: { lovelace: '6000000' } });
  await wallet.wallet('selectWallet', ['alice']);
  const forB = await wallet.page(ORIGIN, 'signTx', [b.value.txHex, false]);
  const wrong = await pay.submit(session('acct_alice'), { id: a.value.id, witnessSetHex: forB });
  assert.match(wrong.ok ? '' : wrong.error.message, /does not verify|not signed/);
  assert.ok((await pay.submit(session('acct_alice'), { id: b.value.id, witnessSetHex: forB })).ok);
});
