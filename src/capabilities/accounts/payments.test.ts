// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Paying people, on the seeded test network: who can be found, where a
// payment lands (a one-time inbox address, never handed out twice), the
// limits, who cannot be paid, moving money between one's own
// accounts. Signing and submitting, with the test wallet's real keys, is in
// test-wallet/test/payments.test.mjs.

import test from "node:test";
import assert from "node:assert/strict";

import { seededTestnet, testWalletAccount } from "../../adapters/testnet/scenario.ts";
import { TEST_WALLETS } from "../../adapters/testnet/test-wallets.ts";
import { SqliteDatabase } from "../../adapters/sqlite/database.ts";
import { ok } from "../../core/result.ts";
import { decodeTx } from "../../core/tx.ts";
import type { OutgoingEmail } from "../../ports/mailer.ts";
import type { PeopleDirectory, Person } from "../../ports/people.ts";
import type { AccountLinkStore, CredentialRef, LinkedAccount, Session } from "../../ports/sessions.ts";
import { migrate } from "../../services/migrations.ts";
import { ACCOUNTS_MIGRATIONS } from "./migrations.ts";
import { MAX_OPEN_PER_PAYER, PaymentsService } from "./payments.ts";
import { SqlPaymentStore } from "./payments-store.ts";
import { AccountsService, INBOX_SIZE } from "./service.ts";
import { SqlWalletStore } from "./store.ts";

const keyOf = (wallet: string, account: number) => TEST_WALLETS.find((w) => w.id === wallet)!.accounts[account]!.accountPublicKeyHex;
const shared = (wallet: string, ...accounts: number[]) => accounts.map((index) => ({ index, publicKeyHex: keyOf(wallet, index) }));
const stake = (wallet: string, account = 0) => testWalletAccount(wallet, account).rewardAddress;

type Who = { id: string; username: string; email: string; wallet?: string; displayName?: string };

async function world(people: Who[]) {
  const db = new SqliteDatabase(":memory:");
  await migrate(db, ACCOUNTS_MIGRATIONS);
  const net = seededTestnet();
  const accounts = new Map<string, LinkedAccount>();
  for (const p of people) {
    accounts.set(p.id, {
      accountId: p.id,
      createdAt: 0,
      credentials: [
        { ref: { kind: "email", email: p.email }, linkedAt: 0 },
        ...(p.wallet ? [{ ref: { kind: "wallet" as const, rewardAddress: stake(p.wallet) }, linkedAt: 1, label: "Cardafin Web Wallet" }] : []),
      ],
    });
  }
  const links: AccountLinkStore = {
    get: async (id) => accounts.get(id),
    findByCredential: async (ref: CredentialRef) =>
      [...accounts.values()].find((a) => a.credentials.some((c) => c.ref.kind === ref.kind && JSON.stringify(c.ref) === JSON.stringify(ref))),
    create: async () => ok(accounts.values().next().value!),
    link: async () => ok(accounts.values().next().value!),
    unlink: async () => ok(accounts.values().next().value!),
    touch: async () => {},
  };
  const directory: PeopleDirectory = {
    get: async (id) => people.filter((p) => p.id === id).map((p): Person => ({ accountId: p.id, username: p.username, displayName: p.displayName ?? null }))[0],
    byUsername: async (u) => people.filter((p) => p.username === u).map((p): Person => ({ accountId: p.id, username: p.username, displayName: p.displayName ?? null }))[0],
    searchUsernames: async (prefix) => people.filter((p) => p.username.startsWith(prefix)).map((p): Person => ({ accountId: p.id, username: p.username, displayName: p.displayName ?? null })),
  };
  const sent: OutgoingEmail[] = [];
  let now = 1_000_000;
  const clock = { now: () => now };
  const store = new SqlPaymentStore(db);
  const chain = { accounts: net, stake: net, assets: net, delegator: net, submitter: net };
  const accountsService = new AccountsService({ store: new SqlWalletStore(db), links, chain, network: "Preview", clock, payments: store });
  const payments = new PaymentsService({ payments: store, accounts: accountsService, links, people: directory, chain, mailer: { send: async (e) => { sent.push(e); } }, network: "Preview", clock });
  const session = (id: string): Session => ({ id: `s-${id}`, accountId: id, client: "web", credential: { kind: "email", email: "x" }, issuedAt: 0, expiresAt: 1e15 });
  const connect = async (id: string, wallet: string, ...idx: number[]) => {
    const r = await accountsService.connect(session(id), { rewardAddress: stake(wallet), accounts: shared(wallet, ...idx), walletName: wallet, walletApp: "Cardafin Web Wallet" });
    assert.ok(r.ok, r.ok ? "" : r.error.message);
    return r.value;
  };
  return { db, net, store, payments, accounts: accountsService, session, connect, sent, tick: (ms: number) => { now += ms; }, linksMap: accounts };
}

const PEOPLE: Who[] = [
  { id: "acct_alice", username: "alice_k", email: "alice@example.com", wallet: "alice", displayName: "Alice Kim" },
  { id: "acct_bob", username: "bob", email: "bob@example.com", wallet: "bob" },
  { id: "acct_frank", username: "frank", email: "frank@example.com", wallet: "frank" },
  { id: "acct_dave", username: "dave", email: "dave@example.com", wallet: "dave" },
];
const TEN_ADA = { lovelace: "10000000" };

test("finding people: usernames by prefix (never yourself, never someone hidden); emails and addresses are recognised, never looked up", async () => {
  const w = await world([...PEOPLE, { id: "acct_ali2", username: "alice_hidden", email: "h@example.com" }]);
  await w.payments.saveSettings(w.session("acct_ali2"), { findByUsername: false });
  const found = await w.payments.search(w.session("acct_bob"), "@ali");
  assert.deepEqual(found, { kind: "username", people: [{ username: "alice_k", displayName: "Alice Kim" }] });
  assert.deepEqual((await w.payments.search(w.session("acct_alice"), "ali")).people, [], "not yourself");
  assert.deepEqual(await w.payments.search(w.session("acct_bob"), "someone@example.com"), { kind: "email", people: [] });
  const addr = testWalletAccount("carol", 0).address("base", "external", 0).address;
  assert.deepEqual(await w.payments.search(w.session("acct_bob"), addr), { kind: "address", people: [], address: { valid: true } });
  const bad = await w.payments.search(w.session("acct_bob"), "addr1qxyz");
  assert.equal(bad.address?.valid, false);
});

test("paying @alice_k: a one-time address in her inbox — an unused account — never the same twice, and nothing is handed out before the payer's funds are checked", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  const receiving = await w.payments.settings(w.session("acct_alice"));
  assert.equal(receiving.canReceive, true);
  assert.deepEqual([receiving.inbox?.accountIndex, receiving.inbox?.handedOut, receiving.receiveInto?.accountIndex, receiving.receiveInto?.private], [2, 0, 0, true], "into account 0, privately: account 2 is the spare");

  const q1 = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA, note: "for lunch" });
  assert.ok(q1.ok && q1.value.status === "open", q1.ok ? "" : q1.error.message);
  const inbox = testWalletAccount("alice", 2);
  const p1 = await w.store.get(q1.value.id);
  assert.equal(p1?.toAddress, inbox.address("enterprise", "external", 0).address, "Alice's account 2, enterprise #0: no stake part");
  assert.equal(q1.value.summary.to.oneTime, true);
  assert.equal(q1.value.summary.to.displayName, "Alice Kim");
  assert.equal(q1.value.summary.sends["lovelace"], "10000000");

  const q2 = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.ok(q2.ok && q2.value.status === "open");
  assert.equal((await w.store.get(q2.value.id))?.toAddress, inbox.address("enterprise", "external", 1).address);
  assert.ok((await w.payments.cancel(w.session("acct_bob"), q2.value.id)).ok);
  const q3 = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.ok(q3.ok && q3.value.status === "open");
  assert.equal((await w.store.get(q3.value.id))?.toAddress, inbox.address("enterprise", "external", 2).address, "a cancelled slot is never handed out again");

  const tooMuch = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: { lovelace: "999000000000" } });
  assert.equal(tooMuch.ok ? "" : tooMuch.error.code, "INSUFFICIENT_FUNDS");
  assert.deepEqual(await w.store.allocated(stake("alice", 2)), [0, 1, 2], "no funds, no address");

  const settings = await w.payments.settings(w.session("acct_alice"));
  assert.equal(settings.inbox?.accountIndex, 2);
  assert.equal(settings.inbox?.handedOut, 3);
});

test("tokens and NFTs: they travel with their ada, which is added and shown", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  const spend = await w.accounts.spendable("acct_bob", stake("bob"));
  assert.ok(spend.ok);
  const nft = Object.keys(spend.value.utxos.find((u) => Object.keys(u.assets).length > 1)!.assets).find((u) => u !== "lovelace")!;
  const q = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: { [nft]: "1" } });
  assert.ok(q.ok && q.value.status === "open", q.ok ? "" : q.error.message);
  assert.equal(q.value.summary.sends[nft], "1");
  assert.ok(BigInt(q.value.summary.minAdaAdded) > 1_000_000n);
  assert.equal(q.value.summary.assets[0]?.kind, "nft");
});

test("limits: a payer has at most 5 payments open; expired ones free the payer, never the addresses", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  for (let i = 0; i < MAX_OPEN_PER_PAYER; i++) assert.ok((await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA })).ok);
  const sixth = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.equal(sixth.ok ? "" : sixth.error.code, "RATE_LIMITED");
  w.tick(16 * 60 * 1000);
  const later = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.ok(later.ok);
  assert.deepEqual(await w.store.allocated(stake("alice", 2)), [0, 1, 2, 3, 4, 5]);
  assert.equal((await w.payments.settings(w.session("acct_alice"))).attemptsToday, 5, "Alice sees five that were started and dropped");
});

test("an inbox hands out 100, then the next unused account takes over; with none left, the account's own next address", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2, 3);
  await w.connect("acct_bob", "bob", 0);
  assert.ok((await w.payments.saveSettings(w.session("acct_alice"), { inboxRewardAddress: stake("alice", 2) })).ok);
  // A connection offers one unused account; with 2 now the inbox, the next connection offers 3.
  await w.connect("acct_alice", "alice", 0, 1, 2, 3);
  for (let i = 0; i < INBOX_SIZE; i++) {
    await w.store.insert({ id: w.store.newId(), kind: "receive", payerId: "acct_alice", payFrom: null, recipientId: "acct_alice", recipientVia: "self", recipientLabel: "x", recipientEmail: null, toAddress: null, inboxRewardAddress: stake("alice", 2), assets: {}, note: null, status: "shared", bodyHex: null, fee: null, txHash: null, createdAt: 1, expiresAt: null, paidAt: null });
  }
  const q = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.ok(q.ok && q.value.status === "open");
  assert.equal((await w.store.get(q.value.id))?.toAddress, testWalletAccount("alice", 3).address("enterprise", "external", 0).address, "account 3, from #0");
  assert.equal((await w.payments.settings(w.session("acct_alice"))).inbox?.accountIndex, 3);
  // Dave's wallet shared no spare account: he still receives — at his account's next address.
  await w.connect("acct_dave", "dave", 0);
  const plain = await w.payments.quote(w.session("acct_bob"), { to: { username: "dave" }, amounts: TEN_ADA });
  assert.ok(plain.ok && plain.value.status === "open");
  assert.equal(plain.value.summary.to.oneTime, false);
  assert.equal((await w.store.get(plain.value.id))?.toAddress, testWalletAccount("dave", 0).address("base", "external", 0).address);
});

test("someone with no wallet yet cannot be paid: refused, nothing waits, nobody is emailed", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_bob", "bob", 0, 1);
  const refused = await w.payments.quote(w.session("acct_bob"), { to: { username: "dave" }, amounts: TEN_ADA });
  assert.equal(refused.ok ? "" : (refused.error.details as { reason: string }).reason, "cannot-receive");
  assert.match(refused.ok ? "" : refused.error.message, /@dave cannot receive yet/);
  assert.equal(w.sent.length, 0, "no email");
  assert.deepEqual((await w.payments.activity(w.session("acct_bob"))).items, [], "nothing recorded");
  await w.connect("acct_dave", "dave", 0, 1);
  const now = await w.payments.quote(w.session("acct_bob"), { to: { username: "dave" }, amounts: TEN_ADA });
  assert.ok(now.ok && now.value.status === "open", "once he adds a wallet, he can be paid");
  assert.equal(now.value.summary.to.oneTime, true, "his wallet shared a spare: private");
});

test("paying an email: a member who can receive is paid like a username; anyone else is refused — the same words either way", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  const known = await w.payments.quote(w.session("acct_bob"), { to: { email: "Alice@Example.com" }, amounts: TEN_ADA });
  assert.ok(known.ok && known.value.status === "open");
  assert.equal(known.value.summary.to.label, "alice@example.com");
  const unknown = await w.payments.quote(w.session("acct_bob"), { to: { email: "newcomer@example.com" }, amounts: TEN_ADA });
  assert.equal(unknown.ok ? "" : (unknown.error.details as { reason: string }).reason, "not-found");
  assert.equal(w.sent.filter((e) => e.to === "newcomer@example.com").length, 0, "no invitation");
  const walletless = await w.payments.quote(w.session("acct_bob"), { to: { email: "dave@example.com" }, amounts: TEN_ADA });
  assert.equal(walletless.ok ? "" : walletless.error.message, unknown.ok ? "x" : unknown.error.message, "a member with no wallet, by email: the same answer as no one");
  await w.payments.saveSettings(w.session("acct_alice"), { findByEmail: false });
  const hidden = await w.payments.quote(w.session("acct_bob"), { to: { email: "alice@example.com" }, amounts: TEN_ADA });
  assert.equal(hidden.ok ? "" : hidden.error.message, unknown.ok ? "x" : unknown.error.message, "hidden by email: the same answer as no one");
});

test("who can pay: only people you have paid; paying from a big account warns; paying yourself is a move", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0, 1);
  await w.connect("acct_frank", "frank", 0, 1);
  await w.payments.saveSettings(w.session("acct_alice"), { whoCanPay: "paid-before" });
  const refused = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.equal(refused.ok ? "" : (refused.error.details as { reason: string }).reason, "not-accepted");
  const big = await w.payments.quote(w.session("acct_frank"), { to: { username: "bob" }, amounts: TEN_ADA });
  assert.ok(big.ok && big.value.status === "open", big.ok ? "" : big.error.message);
  assert.match(big.value.summary.warning ?? "", /holding 1,579 ₳/);
  const self = await w.payments.quote(w.session("acct_bob"), { to: { username: "bob" }, amounts: TEN_ADA });
  assert.equal(self.ok ? "" : (self.error.details as { reason: string }).reason, "self");
});

test("an inbox's one-time addresses are always looked at, however far apart: nothing handed out is ever lost", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  let last = "";
  for (let i = 0; i < 35; i++) {
    const q = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA });
    assert.ok(q.ok && q.value.status === "open");
    last = (await w.store.get(q.value.id))!.toAddress!;
    await w.payments.cancel(w.session("acct_bob"), q.value.id);
  }
  w.net.fund(last, { lovelace: 33_000_000n });
  const wallet = (await w.accounts.overview(w.session("acct_alice"))).wallets[0]!;
  const view = await w.accounts.wallet(w.session("acct_alice"), wallet.id);
  assert.ok(view.ok);
  const inbox = view.value.stakeAccounts.find((a) => a.accountIndex === 2)!;
  assert.deepEqual(inbox.inbox, { handedOut: 35, size: INBOX_SIZE });
  assert.deepEqual([...inbox.addresses.enterprise, ...inbox.elsewhere].filter((r) => r.used).map((r) => r.index), [34], "#34, 34 past the last used — found");
  assert.equal(inbox.portfolio.lovelace, 33_000_000n);
});

test("a one-time address to share yourself; moving everything from the inbox to your account", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  const a = await w.payments.receiveAddress(w.session("acct_alice"));
  const b = await w.payments.receiveAddress(w.session("acct_alice"));
  assert.ok(a.ok && b.ok);
  assert.notEqual(a.value.address, b.value.address);
  assert.deepEqual([a.value.oneTime, a.value.accountIndex], [true, 2]);
  w.net.fund(a.value.address, { lovelace: 40_000_000n });
  w.net.fund(b.value.address, { lovelace: 2_000_000n });
  const move = await w.payments.move(w.session("acct_alice"), { from: stake("alice", 2), to: stake("alice", 0) });
  assert.ok(move.ok, move.ok ? "" : move.error.message);
  assert.equal(move.value.summary.coins, 2);
  assert.equal(move.value.summary.remaining, 0);
  assert.equal(BigInt(move.value.summary.moves["lovelace"]!) + BigInt(move.value.summary.fee), 42_000_000n);
  assert.equal(move.value.summary.toAddress, testWalletAccount("alice", 0).address("base", "external", 5).address, "Alice's next receive address");
  const into = await w.payments.move(w.session("acct_alice"), { from: stake("alice", 0), to: stake("alice", 2) });
  assert.match(into.ok ? "" : into.error.message, /only receives payments/);
  const used = await w.payments.saveSettings(w.session("acct_alice"), { inboxRewardAddress: stake("alice", 0) });
  assert.equal(used.ok ? "" : (used.error.details as { reason: string }).reason, "used");
});

// --- no setup: any wallet receives and pays ----------------------------------------------------

test("a wallet cardafin has no key for still pays: its coins by stake key, its change to the address its wallet gives", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_frank", "frank"); // linked only: no keys shared
  const noChange = await w.accounts.spendable("acct_frank", stake("frank"));
  assert.ok(noChange.ok);
  assert.equal(noChange.value.utxos.length, 4, "found through the stake key");
  const q = await w.payments.quote(w.session("acct_frank"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.ok(q.ok && q.value.status === "open", q.ok ? "" : q.error.message);
  const fromWallet = testWalletAccount("frank", 0).address("base", "internal", 3).address;
  const q2 = await w.payments.quote(w.session("acct_frank"), { to: { username: "alice_k" }, amounts: TEN_ADA, changeAddress: fromWallet });
  assert.ok(q2.ok && q2.value.status === "open");
  const decoded = decodeTx(Buffer.from(q2.value.txHex, "hex"));
  assert.ok(decoded.ok);
  assert.equal(decoded.value.body.outputs.at(-1)?.address, fromWallet, "the change goes where Frank's wallet said");
  const foreign = await w.payments.quote(w.session("acct_frank"), { to: { username: "alice_k" }, amounts: TEN_ADA, changeAddress: testWalletAccount("bob", 0).address("base", "external", 0).address });
  assert.ok(foreign.ok, "someone else's address is never used for change: cardafin falls back to one of Frank's");
});

test("a wallet cardafin has no key for still receives: at an address it already uses, or one its wallet gives", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_bob", "bob", 0, 1);
  await w.connect("acct_frank", "frank");
  const frank = await w.payments.quote(w.session("acct_bob"), { to: { username: "frank" }, amounts: TEN_ADA });
  assert.ok(frank.ok && frank.value.status === "open");
  assert.equal(frank.value.summary.to.oneTime, false);
  assert.ok(w.accounts.belongsTo(stake("frank"), (await w.store.get(frank.value.id))!.toAddress!), "one of Frank's own addresses");
  // Dave, linked only and never used: nothing known — until his wallet gives an address.
  await w.connect("acct_dave", "dave");
  const need = await w.payments.receiveAddress(w.session("acct_dave"));
  assert.equal(need.ok ? "" : (need.error.details as { reason: string }).reason, "need-wallet-address");
  const given = testWalletAccount("dave", 0).address("base", "external", 0).address;
  const wrong = await w.payments.receiveAddress(w.session("acct_dave"), { walletAddress: testWalletAccount("bob", 0).address("base", "external", 0).address });
  assert.equal(wrong.ok, false, "an address that is not his is refused");
  const got = await w.payments.receiveAddress(w.session("acct_dave"), { walletAddress: given });
  assert.ok(got.ok);
  assert.deepEqual([got.value.address, got.value.oneTime], [given, false]);
  const paid = await w.payments.quote(w.session("acct_bob"), { to: { username: "dave" }, amounts: TEN_ADA });
  assert.ok(paid.ok && paid.value.status === "open");
  assert.equal((await w.store.get(paid.value.id))?.toAddress, given);
});

test("receive into the account you choose (remembered); pay from the one you used last; pick coins by hand", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0, 1);
  await w.payments.saveSettings(w.session("acct_alice"), { mode: "open" });
  assert.ok((await w.payments.receiveAddress(w.session("acct_alice"), { rewardAddress: stake("alice", 1) })).ok);
  const r = await w.payments.settings(w.session("acct_alice"));
  assert.deepEqual([r.receiveInto?.accountIndex, r.receiveInto?.private], [1, false]);
  const q = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.ok(q.ok && q.value.status === "open");
  assert.ok(w.accounts.belongsTo(stake("alice", 1), (await w.store.get(q.value.id))!.toAddress!), "into Alice's account 1");

  const coins = await w.payments.coins(w.session("acct_bob"), stake("bob"));
  assert.ok(coins.ok);
  const small = coins.value.coins.filter((c) => BigInt(c.lovelace) < 2_000_000n).slice(0, 2).map((c) => c.ref);
  const tooSmall = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA, coins: small });
  assert.equal(tooSmall.ok ? "" : (tooSmall.error.details as { reason: string }).reason, "picked-coins");
  const big = coins.value.coins[0]!.ref;
  const picked = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA, coins: [big] });
  assert.ok(picked.ok && picked.value.status === "open");
  assert.equal((await w.payments.settings(w.session("acct_bob"))).payFrom?.accountIndex, 0);
});

test("between your own accounts: any amount, to the other account's next address; never to someone else's", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  const q = await w.payments.quote(w.session("acct_alice"), { to: { account: stake("alice", 1) }, amounts: TEN_ADA, payFrom: stake("alice", 0) });
  assert.ok(q.ok, q.ok ? "" : q.error.message);
  assert.equal(q.value.summary.to.via, "self");
  assert.match(q.value.summary.to.label, /· Account 1$/);
  assert.equal(q.value.summary.warning, null, "no privacy warning: it is your own money");
  const record = await w.store.get(q.value.id);
  assert.equal(record?.kind, "move");
  assert.equal(record?.toAddress?.startsWith("addr_test1q"), true, "a base address of account 1");
  const same = await w.payments.quote(w.session("acct_alice"), { to: { account: stake("alice", 0) }, amounts: TEN_ADA, payFrom: stake("alice", 0) });
  assert.equal(same.ok, false, "not to the paying account itself");
  const theirs = await w.payments.quote(w.session("acct_alice"), { to: { account: stake("bob", 0) }, amounts: TEN_ADA });
  assert.match(theirs.ok ? "" : theirs.error.message, /not on your profile/);
});

// --- a wallet paying by name: POST /v1/accounts/pay-address, GET /v1/accounts/notifications ---------

test("pay-address: a wallet gets the same one-time inbox address a quote would hand out — never the same twice, never their other addresses", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  const inbox = testWalletAccount("alice", 2);
  const a = await w.payments.payAddress(w.session("acct_bob"), "@alice_k");
  assert.ok(a.ok, a.ok ? "" : a.error.message);
  assert.deepEqual({ ...a.value }, { display: "@alice_k", displayName: "Alice Kim", address: inbox.address("enterprise", "external", 0).address, oneTime: true, expiresAt: 1_000_000 + 15 * 60 * 1000 });
  const b = await w.payments.payAddress(w.session("acct_bob"), "ALICE_K");
  assert.ok(b.ok);
  assert.equal(b.value.address, inbox.address("enterprise", "external", 1).address, "the next slot");
  const byEmail = await w.payments.payAddress(w.session("acct_bob"), " Alice@Example.com ");
  assert.ok(byEmail.ok);
  assert.equal(byEmail.value.display, "alice@example.com");
  assert.equal(byEmail.value.address, inbox.address("enterprise", "external", 2).address);
  assert.deepEqual(await w.store.allocated(stake("alice", 2)), [0, 1, 2]);
  const rec = await w.store.get((await w.store.forOwner("acct_alice")).find((p) => p.inboxIndex === 0)!.id);
  assert.equal(rec?.status, "given");
  assert.equal(rec?.payerId, "acct_bob");
  // Not a quote: nothing to expire, no payer slot used, not in anyone's activity.
  w.tick(16 * 60 * 1000);
  assert.ok((await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA })).ok);
  assert.equal((await w.store.get(rec!.id))?.status, "given", "a given address is not expired: money may still arrive");
  assert.deepEqual((await w.payments.activity(w.session("acct_alice"))).items, []);
  assert.equal((await w.payments.settings(w.session("acct_alice"))).attemptsToday, 0);
  // Without a spare account: the account's own next address, as a quote would.
  await w.connect("acct_dave", "dave", 0);
  const dave = await w.payments.payAddress(w.session("acct_bob"), "@dave");
  assert.ok(dave.ok);
  assert.equal(dave.value.oneTime, false);
  assert.equal(dave.value.address, testWalletAccount("dave", 0).address("base", "external", 0).address);
});

test("pay-address: unknown, hidden, walletless, not accepting — one answer, whether or not they exist", async () => {
  const w = await world([...PEOPLE, { id: "acct_hid", username: "hidden", email: "hid@example.com", wallet: "carol" }]);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  await w.connect("acct_hid", "carol", 0, 1);
  await w.payments.saveSettings(w.session("acct_hid"), { findByUsername: false, findByEmail: false });
  const words = async (to: string) => {
    const r = await w.payments.payAddress(w.session("acct_bob"), to);
    assert.equal(r.ok, false, to);
    // The message names what was typed; the rest is the same for everyone.
    return r.ok ? "" : `${r.error.code} ${(r.error.details as { reason: string }).reason} ${r.error.message.replace(/^\S+/, "X")}`;
  };
  const answer = await words("@nobody_here");
  assert.equal(answer, "INVALID_REQUEST cannot-pay X cannot be paid through cardafin yet");
  assert.equal(await words("nobody@example.com"), answer, "no such email");
  assert.equal(await words("@dave"), answer, "a member with no wallet");
  assert.equal(await words("dave@example.com"), answer);
  assert.equal(await words("@hidden"), answer, "hidden from username search");
  assert.equal(await words("hid@example.com"), answer, "hidden from email search");
  await w.payments.saveSettings(w.session("acct_alice"), { whoCanPay: "paid-before" });
  assert.equal(await words("@alice_k"), answer, "only accepts from people she paid");
  assert.equal(w.sent.length, 0, "no one is emailed or invited");
  assert.deepEqual(await w.store.allocated(stake("alice", 2)), [], "nothing handed out");
  const self = await w.payments.payAddress(w.session("acct_bob"), "@bob");
  assert.equal(self.ok ? "" : (self.error.details as { reason: string }).reason, "self");
  const bad = await w.payments.payAddress(w.session("acct_bob"), "addr_test1xyz");
  assert.equal(bad.ok ? "" : bad.error.code, "INVALID_REQUEST");
});

test("pay-address: limited per session (refused asks count too), and per recipient as quotes are", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  await w.connect("acct_frank", "frank", 0);
  for (let i = 0; i < PaymentsService.PAY_ADDRESS_PER_SESSION - 1; i++) assert.ok((await w.payments.payAddress(w.session("acct_bob"), "@alice_k")).ok);
  assert.equal((await w.payments.payAddress(w.session("acct_bob"), "@nobody")).ok, false);
  const over = await w.payments.payAddress(w.session("acct_bob"), "@alice_k");
  assert.equal(over.ok ? "" : over.error.code, "RATE_LIMITED");
  const other = { ...w.session("acct_bob"), id: "s-bob-phone" };
  assert.ok((await w.payments.payAddress(other, "@alice_k")).ok, "another session has its own allowance");
  w.tick(PaymentsService.PAY_ADDRESS_WINDOW_MS + 1);
  assert.ok((await w.payments.payAddress(w.session("acct_bob"), "@alice_k")).ok, "and the window moves on");
  // 11 given to Alice inside 15 minutes would be fine; 20 is the cap, counted with open quotes.
  w.tick(16 * 60 * 1000);
  for (let i = 0; i < 4; i++) assert.ok((await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA })).ok);
  let n = 0;
  for (const id of ["a", "b", "c", "d", "e", "f"]) {
    for (let i = 0; i < PaymentsService.PAY_ADDRESS_PER_SESSION; i++) {
      const r = await w.payments.payAddress({ ...w.session("acct_frank"), id: `s-${id}` }, "@alice_k");
      if (!r.ok) {
        assert.equal((r.error.details as { reason: string }).reason, "recipient-open");
        assert.equal(n, 16, "4 open quotes + 16 given = 20");
        return;
      }
      n++;
    }
  }
  assert.fail("the recipient cap never applied");
});

test("notifications: payments paid to you since the cursor, and money waiting on one-time addresses whatever the cursor", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  assert.deepEqual(await w.payments.notifications(w.session("acct_alice")), { items: [], cursor: 0, waiting: 0 });

  // Bob's wallet paid a given address directly: cardafin sees the coins arrive.
  const given = await w.payments.payAddress(w.session("acct_bob"), "@alice_k");
  assert.ok(given.ok);
  w.net.fund(given.value.address, { lovelace: 7_000_000n });
  // And a payment through the site, paid.
  const q = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA, note: "lunch" });
  assert.ok(q.ok && q.value.status === "open");
  w.tick(1000);
  const paid = await w.store.update(q.value.id, { status: "paid", txHash: "ab".repeat(32), paidAt: 1_001_000 });
  w.net.fund(paid!.toAddress!, { lovelace: 10_000_000n });

  const first = await w.payments.notifications(w.session("acct_alice"));
  assert.equal(first.waiting, 2);
  assert.equal(first.cursor, 1_001_000);
  assert.deepEqual(first.items[0] && [first.items[0].kind, first.items[0].from, first.items[0].text, first.items[0].at], ["received", "@bob", "@bob sent you 10.00 ₳", 1_001_000]);
  assert.deepEqual(first.items.slice(1).map((i) => [i.kind, i.from, i.text]).sort(), [
    ["waiting", "@bob", "10.00 ₳ waiting to be moved from a one-time address"],
    ["waiting", "@bob", "7.00 ₳ waiting to be moved from a one-time address"],
  ]);
  assert.equal(first.items.find((i) => i.kind === "received")?.note, "lunch");
  assert.ok(first.items.every((i) => !JSON.stringify(i).includes(given.value.address)), "no address in the news");

  const again = await w.payments.notifications(w.session("acct_alice"), first.cursor);
  assert.deepEqual(again.items.map((i) => i.kind), ["waiting", "waiting"], "seen payments drop out; waiting money stays until moved");
  w.net.empty(given.value.address);
  assert.equal((await w.payments.notifications(w.session("acct_alice"), first.cursor)).waiting, 1, "moved: no longer waiting");
  assert.deepEqual((await w.payments.notifications(w.session("acct_bob"))).items, [], "the payer gets no news of it");
});
