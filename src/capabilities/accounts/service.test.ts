// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Wallet management on the seeded test network. Each test wallet was built
// to exercise one thing: Frank hides funds deep, Carol uses enterprise
// addresses, Erin sits on the gap-limit edges with four accounts, Bob
// collects NFTs. The accounts' public keys come from the public fixture;
// signatures (for delegation) from a fake verifier — this module never
// imports identity or the wallet.

import test from "node:test";
import assert from "node:assert/strict";

import { seededTestnet, testWalletAccount, poolByTicker } from "../../adapters/testnet/scenario.ts";
import { TEST_WALLETS } from "../../adapters/testnet/test-wallets.ts";
import { SqliteDatabase } from "../../adapters/sqlite/database.ts";
import { parseBip32PublicKey } from "../../core/bip32.ts";
import { fail } from "../../core/errors.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import type { ChallengePurpose } from "../../ports/challenges.ts";
import type { IdentityVerifier, VerifiedIdentity, VerifyRequest } from "../../ports/identity.ts";
import type { AccountLinkStore, LinkedAccount, Session } from "../../ports/sessions.ts";
import { migrate } from "../../services/migrations.ts";
import { ACCOUNTS_MIGRATIONS } from "./migrations.ts";
import type { StakeAccountView } from "./service.ts";
import { AccountsService } from "./service.ts";
import { SqlWalletStore } from "./store.ts";

const OWNER = "acct_owner";
const SESSION: Session = { id: "s", accountId: OWNER, client: "web", credential: { kind: "email", email: "o@example.com" }, issuedAt: 0, expiresAt: 1e15 };
const OTHER = "acct_other";
const OTHER_SESSION: Session = { ...SESSION, id: "s2", accountId: OTHER, credential: { kind: "email", email: "x@example.com" } };

function keyOf(wallet: string, account: number): string {
  return TEST_WALLETS.find((w) => w.id === wallet)!.accounts[account]!.accountPublicKeyHex;
}

/** Verifies whatever it is told: "<rewardAddress>|<purpose>|<nonce>". */
class FakeVerifier implements IdentityVerifier {
  async verify(req: VerifyRequest): Promise<Result<VerifiedIdentity>> {
    const [rewardAddress, purpose, nonce] = req.signature.signature.split("|");
    if (rewardAddress === "bad") return fail("INVALID_SIGNATURE", "bad");
    return ok({ rewardAddress: rewardAddress!, publicKeyHex: "", network: req.network, nonce: nonce!, purpose: purpose as ChallengePurpose, verifiedAt: req.now });
  }
}

async function setup(linked: { wallet: string; account: number }[], opts: { delegator?: boolean } = {}) {
  const db = new SqliteDatabase(":memory:");
  await migrate(db, ACCOUNTS_MIGRATIONS);
  const net = seededTestnet();
  const credentials = linked.map(({ wallet, account }, i) => ({
    ref: { kind: "wallet" as const, rewardAddress: testWalletAccount(wallet, account).rewardAddress },
    linkedAt: i,
    label: "Cardafin Web Wallet",
  }));
  let account: LinkedAccount = { accountId: OWNER, createdAt: 0, credentials: [{ ref: { kind: "email", email: "o@example.com" }, linkedAt: 0 }, ...credentials] };
  const other: LinkedAccount = { accountId: OTHER, createdAt: 0, credentials: [{ ref: { kind: "email", email: "x@example.com" }, linkedAt: 0 }] };
  const unlink = (wallet: string, n: number) => {
    const reward = testWalletAccount(wallet, n).rewardAddress;
    account = { ...account, credentials: account.credentials.filter((c) => c.ref.kind !== "wallet" || c.ref.rewardAddress !== reward) };
  };
  const links: AccountLinkStore = {
    get: async (id) => (id === OWNER ? account : id === OTHER ? other : undefined),
    findByCredential: async () => undefined,
    create: async () => ok(account),
    link: async () => ok(account),
    unlink: async () => ok(account),
    touch: async () => {},
  };
  const service = new AccountsService({
    store: new SqlWalletStore(db),
    links,
    chain: { accounts: net, stake: net, assets: net, ...(opts.delegator === false ? {} : { delegator: net }) },
    identity: new FakeVerifier(),
    network: "Preview",
    clock: { now: (() => { let t = 1000; return () => (t += 1); })() },
  });
  const register = async (wallet: string, account: number, extra: { withKey?: boolean } = {}) => {
    const r = await service.register(SESSION, {
      rewardAddress: testWalletAccount(wallet, account).rewardAddress,
      ...(extra.withKey === false ? {} : { accountPublicKeyHex: keyOf(wallet, account), accountIndex: account }),
    });
    assert.ok(r.ok, r.ok ? "" : r.error.message);
    return r.value;
  };
  return { service, net, register, account, credentials, unlink };
}

const shared = (wallet: string, ...accounts: number[]) => accounts.map((index) => ({ index, publicKeyHex: keyOf(wallet, index) }));
const where = (rows: StakeAccountView["elsewhere"]) => rows.map((r) => `${r.kind} ${r.role ?? "?"}/${r.index ?? "?"}`).sort();

test("an account key must derive the very stake address it is registered for", async () => {
  const { service } = await setup([{ wallet: "alice", account: 0 }]);
  const wrongKey = await service.register(SESSION, { rewardAddress: testWalletAccount("alice", 0).rewardAddress, accountPublicKeyHex: keyOf("bob", 0), accountIndex: 0 });
  assert.match(wrongKey.ok ? "" : wrongKey.error.message, /does not belong to this stake address/);
  const wrongIndex = await service.register(SESSION, { rewardAddress: testWalletAccount("alice", 0).rewardAddress, accountPublicKeyHex: keyOf("alice", 1), accountIndex: 0 });
  assert.equal(wrongIndex.ok, false, "account 1's key is not account 0's");
  const notLinked = await service.register(SESSION, { rewardAddress: testWalletAccount("bob", 0).rewardAddress, accountPublicKeyHex: keyOf("bob", 0), accountIndex: 0 });
  assert.match(notLinked.ok ? "" : notLinked.error.message, /link this wallet/);
});

const TRACK = (external: number, internal: number, enterprise: number, enterpriseInternal: number) => ({ external, internal, enterprise, enterpriseInternal });

test("Frank: funds at receive 50 and 99 and change 75 are found through the stake key; enterprise 99 once enterprise is tracked to 100", async () => {
  const { service, register } = await setup([{ wallet: "frank", account: 0 }]);
  const wallet = await register("frank", 0);
  const [frank] = wallet.stakeAccounts;
  assert.equal(frank!.path, "m/1852'/1815'/0'");
  assert.equal(frank!.addresses.external.length, 20);
  assert.equal(frank!.addresses.external[0]!.path, "m/1852'/1815'/0'/0/0");
  assert.deepEqual(where(frank!.elsewhere), ["base external/50", "base external/99", "base internal/75"]);
  assert.equal(frank!.portfolio.lovelace, 1_579_000_000n);
  assert.equal(frank!.stake.pool?.ticker, "ECO");
  assert.deepEqual([frank!.discovery.external.lastUsed, frank!.discovery.internal.lastUsed, frank!.discovery.enterprise.lastUsed], [99, 75, null], "furthest used, per chain");

  const reward = testWalletAccount("frank", 0).rewardAddress;
  assert.ok((await service.setTrack(SESSION, reward, TRACK(20, 20, 100, 20))).ok);
  const wide = await service.wallet(SESSION, wallet.id);
  assert.ok(wide.ok);
  const f = wide.value.stakeAccounts[0]!;
  assert.deepEqual(f.addresses.enterprise.filter((r) => r.used).map((r) => r.index), [99], "looked at 0–99: 99 is in the list");
  assert.deepEqual([f.discovery.enterprise.lookedAt, f.discovery.enterprise.stopped], [100, "max"], "and from 99 the 20-address rule would look on — but 100 is the most");
  assert.equal(f.portfolio.nfts.length, 1, "the badge at enterprise 99");
  assert.equal(f.portfolio.lovelace, 1_678_000_000n);
});

test("tracking 100 receive addresses brings index 50 and 99 into the list itself; 100 is the most", async () => {
  const { service, register } = await setup([{ wallet: "frank", account: 0 }]);
  const wallet = await register("frank", 0);
  const reward = testWalletAccount("frank", 0).rewardAddress;
  assert.ok((await service.setTrack(SESSION, reward, TRACK(100, 100, 100, 20))).ok);
  const view = await service.wallet(SESSION, wallet.id);
  assert.ok(view.ok);
  const frank = view.value.stakeAccounts[0]!;
  assert.equal(frank.addresses.external.length, 100);
  assert.deepEqual(frank.addresses.external.filter((r) => r.used).map((r) => r.index), [0, 50, 99]);
  assert.deepEqual(frank.addresses.internal.filter((r) => r.used).map((r) => r.index), [75]);
  assert.deepEqual(frank.addresses.enterprise.filter((r) => r.used).map((r) => r.index), [99]);
  assert.deepEqual(frank.elsewhere, [], "nothing is outside what is tracked");
  assert.ok((await service.setTrack(SESSION, reward, TRACK(100, 0, 0, 0))).ok);
  const most = await service.wallet(SESSION, wallet.id);
  assert.equal(most.ok && most.value.stakeAccounts[0]!.addresses.enterprise.length, 0, "0: not listed, not looked at");
  assert.equal((await service.setTrack(SESSION, reward, TRACK(101, 1, 1, 1))).ok, false);
  assert.equal((await service.setTrack(SESSION, reward, TRACK(1.5, 1, 1, 1))).ok, false);
});

test("Carol: enterprise addresses 0–9 in the first 20; 33, past a gap of 23, once enterprise is tracked to 50; enterprise change 4 on its own chain", async () => {
  const { service, register } = await setup([{ wallet: "carol", account: 0 }]);
  const wallet = await register("carol", 0);
  const carol = wallet.stakeAccounts[0]!;
  assert.deepEqual(carol.addresses.enterprise.filter((r) => r.used).map((r) => r.index), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(carol.discovery.enterprise, { tracked: 20, lookedAt: 30, lastUsed: 9, usedCount: 10, stopped: "gap" });
  assert.deepEqual(carol.addresses.enterpriseInternal.filter((r) => r.used).map((r) => [r.index, r.path, r.lovelace]), [[4, "m/1852'/1815'/0'/1/4", 44_000_000n]]);
  assert.ok(carol.addresses.enterpriseInternal[4]!.address.startsWith("addr_test1v"), "no stake part");
  assert.deepEqual(where(carol.elsewhere), []);

  const reward = testWalletAccount("carol", 0).rewardAddress;
  assert.ok((await service.setTrack(SESSION, reward, TRACK(20, 20, 50, 0))).ok);
  const wide = await service.wallet(SESSION, wallet.id);
  assert.ok(wide.ok);
  const c = wide.value.stakeAccounts[0]!;
  assert.deepEqual(c.addresses.enterprise.filter((r) => r.used).map((r) => r.index), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 33]);
  assert.deepEqual(c.discovery.enterpriseInternal, { tracked: 0, lookedAt: 0, lastUsed: null, usedCount: 0, stopped: "track" }, "tracked 0: the enterprise change chain is not looked at");
  assert.equal(c.portfolio.lovelace, wallet.portfolio.lovelace + 777_000_000n - 44_000_000n);
});

test("Erin: a gap of 19 is crossed, a gap of 20 is not; a used-then-emptied address shows as used and empty", async () => {
  const { service, register } = await setup([{ wallet: "erin", account: 0 }]);
  const wallet = await register("erin", 0);
  const erin = wallet.stakeAccounts[0]!;
  assert.deepEqual(erin.discovery.enterprise.lastUsed, 20);
  assert.deepEqual(where(erin.elsewhere), ["enterprise external/20"], "index 20 is found — and shown as elsewhere, past the 20 tracked");
  const emptied = erin.addresses.external[5]!;
  assert.deepEqual([emptied.used, emptied.lovelace], [true, 0n]);
  assert.ok((await service.setTrack(SESSION, testWalletAccount("erin", 0).rewardAddress, TRACK(20, 20, 50, 20))).ok);
  const wide = await service.wallet(SESSION, wallet.id);
  assert.ok(wide.ok);
  assert.deepEqual(wide.value.stakeAccounts[0]!.addresses.enterprise.filter((r) => r.used).map((r) => r.index), [0, 20, 41]);
  assert.deepEqual(where(wide.value.stakeAccounts[0]!.elsewhere), []);
});

test("Erin: four stake accounts in one wallet, each in its own pool, totals summed", async () => {
  const erin = [0, 1, 2, 3].map((account) => ({ wallet: "erin", account }));
  const { service } = await setup(erin);
  const connected = await service.connect(SESSION, { rewardAddress: testWalletAccount("erin", 0).rewardAddress, accounts: shared("erin", 0, 1, 2, 3) });
  assert.ok(connected.ok);
  const first = connected.value.wallet;
  assert.ok(first.stakeAccounts.every((a) => a.linked), "each signed a link message too: all four proven");
  const view = await service.wallet(SESSION, first.id);
  assert.ok(view.ok);
  assert.deepEqual(view.value.stakeAccounts.map((s) => [s.accountIndex, s.stake.pool?.ticker]), [[0, "STAR"], [1, "BLUE"], [2, "GOLD"], [3, "FULL"]]);
  assert.equal(view.value.portfolio.lovelace, 100_000_000n + 25_000_000n + 20_000_000n + 300_000_000n + 150_000_000n + 10_000_000n);
  const overview = await service.overview(SESSION);
  assert.equal(overview.wallets.length, 1, "one wallet, not four");
  assert.deepEqual(overview.wallets[0]!.stakeAccounts.map((s) => s.poolTicker), ["STAR", "BLUE", "GOLD", "FULL"]);
});

test("Bob: twenty NFTs on twenty addresses, and the twenty-first found at 57 through the stake key", async () => {
  const { register } = await setup([{ wallet: "bob", account: 0 }]);
  const bob = (await register("bob", 0)).stakeAccounts[0]!;
  assert.equal(bob.portfolio.nfts.length, 21);
  assert.deepEqual(where(bob.elsewhere), ["base external/57"]);
  assert.equal(bob.addresses.external.filter((r) => r.nfts === 1).length, 20);
  assert.equal(bob.stake.registered, false);
  assert.ok(bob.portfolio.lockedLovelace > 0n, "ADA held with NFTs is locked as min-ADA");
});

test("without the account key: the chain's base addresses, no paths, no enterprise", async () => {
  const { register } = await setup([{ wallet: "frank", account: 0 }]);
  const frank = (await register("frank", 0, { withKey: false })).stakeAccounts[0]!;
  assert.equal(frank.hasAccountKey, false);
  assert.equal(frank.path, null);
  assert.deepEqual(frank.addresses, { external: [], internal: [], enterprise: [], enterpriseInternal: [] });
  assert.equal(frank.key, null);
  assert.equal(frank.elsewhere.length, 4);
  assert.ok(frank.elsewhere.every((r) => r.path === null && r.kind === "base"));
});

test("a linked wallet shows up even before anything is registered for it", async () => {
  const { service } = await setup([{ wallet: "alice", account: 0 }]);
  const overview = await service.overview(SESSION);
  assert.equal(overview.wallets.length, 1);
  assert.equal(overview.wallets[0]!.name, "Cardafin Web Wallet");
  assert.equal(overview.wallets[0]!.stakeAccounts[0]!.hasAccountKey, false);
  assert.ok(overview.portfolio.lovelace > 0n);
});

test("delegation: a proof-of-holding from that stake key moves it; anything else is refused", async () => {
  const { service, register } = await setup([{ wallet: "alice", account: 0 }]);
  await register("alice", 0);
  const reward = testWalletAccount("alice", 0).rewardAddress;
  const gold = poolByTicker("GOLD").poolId;
  const proof = (address: string, purpose: string) => ({ nonce: "n", domain: "localhost", signature: { signature: `${address}|${purpose}|n`, key: "a4" } });

  const wrongPurpose = await service.delegate(SESSION, { rewardAddress: reward, poolId: gold, proof: proof(reward, "login") });
  assert.equal(wrongPurpose.ok ? "" : wrongPurpose.error.code, "INVALID_SIGNATURE");
  const otherKey = await service.delegate(SESSION, { rewardAddress: reward, poolId: gold, proof: proof(testWalletAccount("bob", 0).rewardAddress, "proof-of-holding") });
  assert.equal(otherKey.ok ? "" : otherKey.error.code, "INVALID_SIGNATURE");

  const moved = await service.delegate(SESSION, { rewardAddress: reward, poolId: gold, proof: proof(reward, "proof-of-holding") });
  assert.ok(moved.ok, moved.ok ? "" : moved.error.message);
  assert.equal(moved.value.stake.pool?.ticker, "GOLD");
  assert.equal(moved.value.stake.delegatedSinceEpoch, 502);

  const notMine = await service.delegate(SESSION, { rewardAddress: testWalletAccount("bob", 0).rewardAddress, poolId: gold, proof: proof(reward, "proof-of-holding") });
  assert.equal(notMine.ok, false);
});

test("on a network where delegation needs a transaction, it says so instead of pretending", async () => {
  const { service, register } = await setup([{ wallet: "alice", account: 0 }], { delegator: false });
  await register("alice", 0);
  const reward = testWalletAccount("alice", 0).rewardAddress;
  const r = await service.delegate(SESSION, { rewardAddress: reward, poolId: poolByTicker("GOLD").poolId, proof: { nonce: "n", domain: "d", signature: { signature: `${reward}|proof-of-holding|n`, key: "a4" } } });
  assert.equal(r.ok ? "" : r.error.code, "NOT_IMPLEMENTED");
});

test("wallet names: renamed, and kept within 1–40 characters", async () => {
  const { service, register } = await setup([{ wallet: "alice", account: 0 }]);
  const wallet = await register("alice", 0);
  assert.ok((await service.rename(SESSION, wallet.id, "  My   everyday wallet ")).ok);
  const view = await service.wallet(SESSION, wallet.id);
  assert.equal(view.ok && view.value.name, "My everyday wallet");
  assert.equal((await service.rename(SESSION, wallet.id, "")).ok, false);
  assert.equal((await service.rename(SESSION, "wal_nope", "x")).ok, false);
});

test("a wallet's own name wins over the app's, even after the profile page named it first", async () => {
  const { service } = await setup([{ wallet: "frank", account: 0 }]);
  await service.overview(SESSION); // auto-grouped as "Cardafin Web Wallet"
  const r = await service.register(SESSION, { rewardAddress: testWalletAccount("frank", 0).rewardAddress, accountPublicKeyHex: keyOf("frank", 0), accountIndex: 0, walletName: "Frank" });
  assert.ok(r.ok);
  assert.equal(r.value.name, "Frank");
  const overview = await service.overview(SESSION);
  assert.deepEqual(overview.wallets.map((w) => w.name), ["Frank"]);
});

// --- what a wallet shares at once, pasted keys, watch-only --------------------------------


test("connect: the wallet shares its accounts at once; used ones are listed, the first unused one is available", async () => {
  const { service } = await setup([{ wallet: "alice", account: 0 }]);
  const alice0 = testWalletAccount("alice", 0).rewardAddress;
  const r = await service.connect(SESSION, { rewardAddress: alice0, accounts: shared("alice", 0, 1, 2, 3), walletName: "Alice", walletApp: "Cardafin Web Wallet" });
  assert.ok(r.ok, r.ok ? "" : r.error.message);
  assert.deepEqual([r.value.listed, r.value.available], [[0, 1], [2]], "account 3, past the first unused, is not offered");
  const w = r.value.wallet;
  assert.equal(w.name, "Alice");
  assert.equal(w.kind, "browser");
  assert.deepEqual(w.provenance, { sourceWallets: ["Cardafin Web Wallet"], sources: ["connect"] });
  assert.equal(w.watchingLovelace, w.stakeAccounts[1]!.portfolio.lovelace, "account 1 did not sign: watched, not proven");
  assert.deepEqual(w.stakeAccounts.map((a) => [a.accountIndex, a.linked, a.source, a.stake.pool?.ticker]), [[0, true, "connect", "STAR"], [1, false, "connect", "BLUE"]]);
  assert.deepEqual(w.available.map((a) => a.accountIndex), [2]);
  assert.equal(w.portfolio.lovelace, w.stakeAccounts[0]!.portfolio.lovelace + w.stakeAccounts[1]!.portfolio.lovelace, "available accounts are not counted");

  const again = await service.connect(SESSION, { rewardAddress: alice0, accounts: shared("alice", 0, 1, 2), walletApp: "Cardafin Web Wallet" });
  assert.ok(again.ok);
  assert.equal(again.value.wallet.id, w.id, "connecting again lands in the same wallet");
  assert.equal((await service.overview(SESSION)).wallets.length, 1);
});

test("an available account that gets used is listed from then on", async () => {
  const { service, net } = await setup([{ wallet: "dave", account: 0 }]);
  const r = await service.connect(SESSION, { rewardAddress: testWalletAccount("dave", 0).rewardAddress, accounts: shared("dave", 0, 1, 2), walletApp: "Cardafin Web Wallet" });
  assert.ok(r.ok);
  assert.deepEqual([r.value.listed, r.value.available], [[0], [1]], "Dave is brand new: his signed account 0 is in; 1 is the next");
  net.fund(testWalletAccount("dave", 1).address("base", "external", 0).address, { lovelace: 5_000_000n });
  const after = await service.wallet(SESSION, r.value.wallet.id);
  assert.ok(after.ok);
  assert.deepEqual(after.value.stakeAccounts.map((a) => a.accountIndex), [0, 1]);
  assert.deepEqual(after.value.available, []);
  assert.equal(after.value.portfolio.lovelace, 5_000_000n);
});

test("Erin: all four accounts found in one connect, none offered past them", async () => {
  const { service } = await setup([{ wallet: "erin", account: 0 }]);
  const r = await service.connect(SESSION, { rewardAddress: testWalletAccount("erin", 0).rewardAddress, accounts: shared("erin", 0, 1, 2, 3), walletName: "Erin" });
  assert.ok(r.ok);
  assert.deepEqual(r.value.listed, [0, 1, 2, 3]);
  assert.deepEqual(r.value.wallet.stakeAccounts.map((a) => a.stake.pool?.ticker), ["STAR", "BLUE", "GOLD", "FULL"]);
  assert.deepEqual(r.value.wallet.stakeAccounts.map((a) => a.linked), [true, false, false, false], "only account 0 signed: the others show, but cannot sign in");
});

test("a wallet that shares no keys: the signed account alone, from its stake address", async () => {
  const { service } = await setup([{ wallet: "bob", account: 0 }]);
  const r = await service.connect(SESSION, { rewardAddress: testWalletAccount("bob", 0).rewardAddress, accounts: [], walletApp: "Cardafin Web Wallet" });
  assert.ok(r.ok);
  assert.deepEqual(r.value.wallet.stakeAccounts.map((a) => [a.hasAccountKey, a.source, a.sourceWallet]), [[false, "link", "Cardafin Web Wallet"]]);
  const notLinked = await service.connect(SESSION, { rewardAddress: testWalletAccount("alice", 0).rewardAddress, accounts: [] });
  assert.match(notLinked.ok ? "" : notLinked.error.message, /link this wallet/);
});

test("paste: an account key nobody linked is watch-only; Bob's NFTs in full, no way to sign in", async () => {
  const { service } = await setup([]);
  const bech32 = (await import("../../core/account-key.ts")).accountKeyBech32;
  const key = parseBip32PublicKey(keyOf("bob", 0));
  assert.ok(key.ok);
  const r = await service.addKey(SESSION, { key: bech32(key.value), accountIndex: 0 });
  assert.ok(r.ok, r.ok ? "" : r.error.message);
  assert.deepEqual([r.value.watchOnly, r.value.existing, r.value.rewardAddress], [true, false, testWalletAccount("bob", 0).rewardAddress]);
  assert.deepEqual([r.value.wallet.name.startsWith("Watched · "), r.value.wallet.kind], [true, "watch"]);
  const bob = r.value.wallet.stakeAccounts[0]!;
  assert.deepEqual([bob.linked, bob.source, bob.hasAccountKey], [false, "paste", true]);
  assert.equal(bob.portfolio.nfts.length, 21);
  assert.equal(bob.key?.bech32, bech32(key.value));
  assert.match(bob.key!.fingerprint, /^[0-9a-f]{4}·[0-9a-f]{4}·[0-9a-f]{4}$/);
  assert.equal(bob.key?.stakeKeyPath, "m/1852'/1815'/0'/2/0");

  const hex = await service.addKey(SESSION, { key: keyOf("bob", 0) });
  assert.ok(hex.ok);
  assert.deepEqual([hex.value.existing, (await service.overview(SESSION)).wallets.length], [true, 1], "the same key twice is one account");
});

test("paste: a key for a linked account without one gives it its key", async () => {
  const { service, register } = await setup([{ wallet: "frank", account: 0 }]);
  const linked = await register("frank", 0, { withKey: false });
  const r = await service.addKey(SESSION, { key: keyOf("frank", 0), accountIndex: 0 });
  assert.ok(r.ok);
  assert.deepEqual([r.value.watchOnly, r.value.existing, r.value.wallet.id], [false, true, linked.id]);
  const frank = r.value.wallet.stakeAccounts[0]!;
  assert.deepEqual([frank.hasAccountKey, frank.source, frank.linked], [true, "paste", true]);
  assert.equal(frank.addresses.external.length, 20);
});

test("paste: private keys, phrases and keys that cannot derive are refused, with the reason", async () => {
  const { service } = await setup([]);
  const reason = async (key: string) => {
    const r = await service.addKey(SESSION, { key });
    return r.ok ? "accepted" : (r.error.details as { reason: string }).reason;
  };
  assert.equal(await reason("abandon ".repeat(11) + "about"), "phrase");
  assert.equal(await reason("acct_xsk1" + "q".repeat(150)), "private");
  assert.equal(await reason("ab".repeat(63)), "length");
  assert.equal(await reason("stake_test1uqfu74w3wh4gfzu8m6e7j987h4lq9r3t7ef5gaw497uu85qsqfy27"), "prefix");
  assert.equal(await reason("nonsense"), "format");
  assert.equal(await reason(""), "empty");
});

test("two profiles can watch one account; each has its own numbers and wallets", async () => {
  const { service } = await setup([]);
  const mine = await service.addKey(SESSION, { key: keyOf("carol", 0) });
  const theirs = await service.addKey(OTHER_SESSION, { key: keyOf("carol", 0), walletName: "Carol (watched)" });
  assert.ok(mine.ok && theirs.ok);
  assert.notEqual(mine.value.wallet.id, theirs.value.wallet.id);
  assert.ok((await service.setTrack(OTHER_SESSION, mine.value.rewardAddress, TRACK(5, 5, 5, 5))).ok);
  const mineAgain = await service.wallet(SESSION, mine.value.wallet.id);
  assert.equal(mineAgain.ok && mineAgain.value.stakeAccounts[0]!.track.external, 20);
  assert.equal((await service.wallet(OTHER_SESSION, mine.value.wallet.id)).ok, false, "another profile's wallet id is not found");
});

test("only what is certain: a wallet is what one connection shared; a pasted key stands alone; nothing is moved by hand", async () => {
  const { service } = await setup([{ wallet: "alice", account: 0 }, { wallet: "bob", account: 0 }]);
  const alice = await service.connect(SESSION, { rewardAddress: testWalletAccount("alice", 0).rewardAddress, accounts: shared("alice", 0, 1), walletName: "Alice" });
  const bob = await service.connect(SESSION, { rewardAddress: testWalletAccount("bob", 0).rewardAddress, accounts: shared("bob", 0), walletName: "Bob" });
  assert.ok(alice.ok && bob.ok);
  assert.notEqual(alice.value.wallet.id, bob.value.wallet.id, "two connections, two wallets");
  const pasted = await service.addKey(SESSION, { key: keyOf("carol", 0) });
  const pasted2 = await service.addKey(SESSION, { key: keyOf("frank", 0) });
  assert.ok(pasted.ok && pasted2.ok);
  assert.notEqual(pasted.value.wallet.id, pasted2.value.wallet.id, "each pasted key on its own");
  assert.match(pasted.value.wallet.name, /^Watched · [0-9a-f]{4}$/);
  const again = await service.addKey(SESSION, { key: keyOf("alice", 1) });
  assert.ok(again.ok);
  assert.deepEqual([again.value.existing, again.value.wallet.id], [true, alice.value.wallet.id], "a key of an account already here stays where it is");
  const overview = await service.overview(SESSION);
  assert.equal(overview.wallets.length, 4);
  const proven = overview.wallets.flatMap((w) => w.stakeAccounts.filter((a) => a.linked));
  assert.equal(overview.portfolio.lovelace, proven.reduce((n, a) => n + a.lovelace, 0n), "the portfolio counts what is proven yours");
  assert.ok(overview.watching.lovelace > 0n, "what is watched is counted apart");
});

test("wallet kinds and labels", async () => {
  const { service } = await setup([{ wallet: "alice", account: 0 }]);
  const r = await service.connect(SESSION, { rewardAddress: testWalletAccount("alice", 0).rewardAddress, accounts: shared("alice", 0, 1), walletName: "Alice" });
  assert.ok(r.ok);
  assert.ok((await service.setKind(SESSION, r.value.wallet.id, "custom", "  Daily   driver ")).ok);
  assert.deepEqual((await service.overview(SESSION)).wallets.map((w) => [w.kind, w.kindLabel]), [["custom", "Daily driver"]]);
  assert.ok((await service.setKind(SESSION, r.value.wallet.id, "hardware")).ok);
  assert.deepEqual((await service.overview(SESSION)).wallets.map((w) => [w.kind, w.kindLabel]), [["hardware", null]]);
  assert.equal((await service.setKind(SESSION, r.value.wallet.id, "toaster")).ok, false);
  assert.equal((await service.setKind(SESSION, r.value.wallet.id, "custom", " ")).ok, false);
  assert.equal((await service.setKind(SESSION, "wal_nope", "phone")).ok, false);
});

test("forgetting a key, removing, and unlinking: a linked account keeps its stake address; a watch-only one goes", async () => {
  const { service, unlink } = await setup([{ wallet: "alice", account: 0 }]);
  const alice0 = testWalletAccount("alice", 0).rewardAddress;
  const alice1 = testWalletAccount("alice", 1).rewardAddress;
  const r = await service.connect(SESSION, { rewardAddress: alice0, accounts: shared("alice", 0, 1) });
  assert.ok(r.ok);
  assert.deepEqual((await service.forgetKey(SESSION, alice0)).ok && true, true);
  let w = await service.wallet(SESSION, r.value.wallet.id);
  assert.ok(w.ok);
  assert.deepEqual(w.value.stakeAccounts.map((a) => [a.accountIndex === null ? "?" : a.accountIndex, a.hasAccountKey]), [[0, false], [1, true]]);
  const gone = await service.forgetKey(SESSION, alice1);
  assert.deepEqual(gone.ok && gone.value, { removed: true });
  assert.match((await service.remove(SESSION, alice0)).ok ? "" : "refused", /refused/, "a linked account is unlinked first");

  // Unlinked elsewhere (the sessions module): with its key it stays, watch-only; without, it goes.
  const again = await service.connect(SESSION, { rewardAddress: alice0, accounts: shared("alice", 0, 1) });
  assert.ok(again.ok);
  unlink("alice", 0);
  w = await service.wallet(SESSION, again.value.wallet.id);
  assert.ok(w.ok);
  assert.deepEqual(w.value.stakeAccounts.map((a) => [a.accountIndex, a.linked]), [[0, false], [1, false]]);
  assert.ok((await service.remove(SESSION, alice0)).ok);
  assert.ok((await service.remove(SESSION, alice1)).ok);
  assert.deepEqual((await service.overview(SESSION)).wallets, []);
});

test("everything tracked, in one list: stake rows, every tracked address, and what was found further down", async () => {
  const { service, register } = await setup([{ wallet: "frank", account: 0 }]);
  await register("frank", 0);
  const t = await service.tracked(SESSION);
  assert.equal(t.accounts, 1);
  assert.equal(t.rows.length, 1 + 20 * 4 + 3);
  assert.deepEqual(t.rows[0]!.kind, "stake");
  assert.deepEqual([t.rows[0]!.status, t.rows[0]!.path, t.rows[0]!.rewardsLovelace], ["registered", "m/1852'/1815'/0'/2/0", 7_770_000n]);
  assert.deepEqual(t.rows.filter((r) => r.where === "found").map((r) => `${r.kind} ${r.path}`), ["receive m/1852'/1815'/0'/0/50", "receive m/1852'/1815'/0'/0/99", "change m/1852'/1815'/0'/1/75"]);
  assert.equal(t.rows.filter((r) => r.kind === "enterprise-change").length, 20);
  assert.deepEqual([t.used, t.funded], [4, 4]);
});

test("delegation: a watch-only account can be moved too, by a proof from its own stake key", async () => {
  const { service } = await setup([]);
  const r = await service.addKey(SESSION, { key: keyOf("bob", 0) });
  assert.ok(r.ok);
  const reward = r.value.rewardAddress;
  const moved = await service.delegate(SESSION, { rewardAddress: reward, poolId: poolByTicker("ECO").poolId, proof: { nonce: "n", domain: "d", signature: { signature: `${reward}|proof-of-holding|n`, key: "a4" } } });
  assert.ok(moved.ok, moved.ok ? "" : moved.error.message);
  assert.equal(moved.value.stake.pool?.ticker, "ECO");
});

test("simple mode's pieces: the next receive address, what is proven, and the mode remembered per wallet", async () => {
  const { service } = await setup([{ wallet: "alice", account: 0 }, { wallet: "dave", account: 0 }]);
  const alice = await service.connect(SESSION, { rewardAddress: testWalletAccount("alice", 0).rewardAddress, accounts: shared("alice", 0, 1) });
  const dave = await service.connect(SESSION, { rewardAddress: testWalletAccount("dave", 0).rewardAddress, accounts: shared("dave", 0) });
  assert.ok(alice.ok && dave.ok);
  const a0 = alice.value.wallet.stakeAccounts[0]!;
  assert.deepEqual([a0.receive?.index, a0.receive?.path], [5, "m/1852'/1815'/0'/0/5"], "receive 0–4 are used: the next is 5");
  assert.equal(a0.receive?.address, testWalletAccount("alice", 0).address("base", "external", 5).address);
  assert.equal(dave.value.wallet.stakeAccounts[0]!.receive?.index, 0, "a new wallet starts at 0");
  assert.equal(alice.value.wallet.proven.lovelace, a0.portfolio.lovelace, "account 1 is watched: not in what is proven");
  assert.equal(alice.value.wallet.advanced, false, "simple, until turned on");
  assert.ok((await service.setAdvanced(SESSION, alice.value.wallet.id, true)).ok);
  const again = await service.wallet(SESSION, alice.value.wallet.id);
  const other = await service.wallet(SESSION, dave.value.wallet.id);
  assert.deepEqual([again.ok && again.value.advanced, other.ok && other.value.advanced], [true, false], "per wallet");
  assert.equal((await service.setAdvanced(OTHER_SESSION, alice.value.wallet.id, false)).ok, false);
});
