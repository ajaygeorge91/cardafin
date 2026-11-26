// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The test network's own rules, and the seeded scenario's promises: what the
// tests and the harness page say is where, is where.

import test from "node:test";
import assert from "node:assert/strict";

import { lovelaceOf } from "../../core/assets.ts";
import { PLACEMENTS, POOLS, poolByTicker, placementAddress, seededTestnet, testWalletAccount } from "./scenario.ts";
import { TEST_WALLETS } from "./test-wallets.ts";
import { Testnet } from "./testnet.ts";

const alice = () => testWalletAccount("alice", 0);

import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { encodeEnterpriseAddress as encEnt } from "../../core/address.ts";
import { blake2b224 as b224 } from "../../core/blake2b.ts";
import { bytesToHex as toHex, hexToBytes as fromHex } from "../../core/assets.ts";
import { encodeTx, encodeTxBody, txHash } from "../../core/tx.ts";
import { buildTx } from "../../core/tx-build.ts";

test("funding makes an address used; emptying keeps it used", async () => {
  const net = new Testnet("Preview");
  const addr = alice().address("base", "external", 7).address;
  assert.equal(await net.isUsed(addr), false);
  net.fund(addr, { lovelace: 5_000_000n });
  net.fund(addr, { lovelace: 1_000_000n });
  assert.equal((await net.getUtxosBatch([addr])).get(addr)?.length, 2);
  assert.deepEqual(net.empty(addr), { lovelace: 6_000_000n });
  assert.deepEqual((await net.getUtxosBatch([addr])).get(addr), []);
  assert.equal(await net.isUsed(addr), true, "used, then emptied, is still used");
});

test("a batch answers every address asked, empty ones with []", async () => {
  const net = new Testnet("Preview");
  const a = alice().address("base", "external", 0).address;
  const b = alice().address("base", "external", 1).address;
  net.fund(a, { lovelace: 1n });
  const batch = await net.getUtxosBatch([a, b]);
  assert.deepEqual([...batch.keys()], [a, b]);
  assert.deepEqual(batch.get(b), []);
});

test("a stake key finds its base addresses — and never enterprise ones", async () => {
  const net = new Testnet("Preview");
  const acct = alice();
  net.fund(acct.address("base", "external", 3).address, { lovelace: 1n });
  net.fund(acct.address("base", "internal", 88).address, { lovelace: 1n });
  net.fund(acct.address("enterprise", "external", 0).address, { lovelace: 1n });
  net.fund(testWalletAccount("bob", 0).address("base", "external", 0).address, { lovelace: 1n });
  const found = await net.getAccountAddresses(acct.rewardAddress);
  assert.deepEqual(found.sort(), [acct.address("base", "external", 3).address, acct.address("base", "internal", 88).address].sort());
});

test("funding refuses stake addresses and the wrong network", () => {
  const net = new Testnet("Preview");
  assert.throws(() => net.fund(alice().rewardAddress, { lovelace: 1n }), /not a payment address/);
  const mainnet = testWalletAccount("alice", 0, 1).address("base", "external", 0).address;
  assert.throws(() => net.fund(mainnet, { lovelace: 1n }), /another network/);
});

test("delegation: registers, takes effect two epochs on, refuses unknown and retired pools, and can stop", async () => {
  const net = new Testnet("Preview");
  for (const p of POOLS) net.addPool(p);
  const reward = alice().rewardAddress;
  assert.deepEqual(await net.getStakeAccount(reward), { rewardAddress: reward, registered: false, poolId: null, rewardsLovelace: 0n, delegatedSinceEpoch: null });
  const star = poolByTicker("STAR").poolId;
  const d = await net.delegate(reward, star);
  assert.ok(d.ok);
  assert.equal(d.value.registered, true);
  assert.equal(d.value.delegatedSinceEpoch, 502);
  assert.equal((await net.delegate(reward, "pool1nope")).ok, false);
  net.setEpoch(503);
  const retired = await net.delegate(reward, poolByTicker("BYE").poolId);
  assert.match(retired.ok ? "" : retired.error.message, /retired/);
  const stopped = await net.delegate(reward, null);
  assert.ok(stopped.ok);
  assert.deepEqual([stopped.value.registered, stopped.value.poolId], [false, null]);
});

test("each epoch pays delegated stake, less in an oversaturated pool", async () => {
  const net = new Testnet("Preview");
  for (const p of POOLS) net.addPool(p);
  const normal = testWalletAccount("alice", 0);
  const packed = testWalletAccount("alice", 1);
  net.fund(normal.address("base", "external", 0).address, { lovelace: 10_000_000_000n });
  net.fund(packed.address("base", "external", 0).address, { lovelace: 10_000_000_000n });
  net.applyDelegation(normal.rewardAddress, poolByTicker("STAR").poolId, 400);
  net.applyDelegation(packed.rewardAddress, poolByTicker("FULL").poolId, 400);
  assert.equal(net.nextEpoch(), 501);
  const a = (await net.getStakeAccount(normal.rewardAddress)).rewardsLovelace;
  const b = (await net.getStakeAccount(packed.rewardAddress)).rewardsLovelace;
  assert.ok(a > 0n && b > 0n && b < a, `${b} < ${a}`);
});

test("the seeded scenario: every placement is where the scenario says", async () => {
  const net = seededTestnet();
  for (const p of PLACEMENTS) {
    const address = placementAddress(p);
    const utxos = (await net.getUtxosBatch([address])).get(address) ?? [];
    assert.equal(await net.isUsed(address), true, `${p.wallet} ${p.account} ${p.kind} ${p.role}/${p.index}`);
    if (p.emptied) {
      assert.deepEqual(utxos, []);
    } else {
      assert.equal(lovelaceOf(utxos[0]!.assets), p.lovelace);
    }
  }
});

test("the seeded scenario: Dave has nothing, Frank reaches index 99, Erin's four accounts sit in four pools", async () => {
  const net = seededTestnet();
  const dave = testWalletAccount("dave", 0);
  assert.deepEqual(await net.getAccountAddresses(dave.rewardAddress), []);
  assert.equal((await net.getStakeAccount(dave.rewardAddress)).registered, false);
  assert.equal(await net.isUsed(testWalletAccount("frank", 0).address("enterprise", "external", 99).address), true);
  const erinPools = await Promise.all([0, 1, 2, 3].map(async (i) => (await net.getStakeAccount(testWalletAccount("erin", i).rewardAddress)).poolId));
  assert.deepEqual(erinPools, ["STAR", "BLUE", "GOLD", "FULL"].map((t) => poolByTicker(t).poolId));
  assert.equal(TEST_WALLETS.length, 10);
});

test("the seeded scenario is deterministic: same commands, same chain", () => {
  const a = seededTestnet().allUtxos().map((u) => `${u.txHash}#${u.outputIndex}@${u.address}`);
  const b = seededTestnet().allUtxos().map((u) => `${u.txHash}#${u.outputIndex}@${u.address}`);
  assert.deepEqual(a, b);
});

test("asset info comes back only for units the network knows", async () => {
  const net = seededTestnet();
  const [unit] = net.allUtxos().flatMap((u) => Object.keys(u.assets).filter((k) => k !== "lovelace"));
  const info = await net.describe([unit!, "00".repeat(28)]);
  assert.equal(info.size, 1);
  assert.ok(info.get(unit!)?.name);
});

// --- payments: checked as the ledger would, then applied ---------------------------------------


function keypair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = new Uint8Array(publicKey.export({ format: "der", type: "spki" }).subarray(-32));
  const r = encEnt(0, toHex(b224(raw)));
  if (!r.ok) throw r.error;
  return { address: r.value, vkey: toHex(raw), sign: (msg: Uint8Array) => toHex(edSign(null, msg, privateKey)) };
}

test("a signed payment is applied: coins move, the change comes back, the history shows it", async () => {
  const net = new Testnet("Preview");
  const alice = keypair();
  const bob = keypair();
  const funded = net.fund(alice.address, { lovelace: 50_000_000n });
  const built = buildTx({ utxos: [funded], outputs: [{ address: bob.address, assets: { lovelace: 10_000_000n } }], changeAddress: alice.address });
  assert.ok(built.ok);
  const tx = encodeTx(built.value.bodyBytes, [{ vkey: alice.vkey, signature: alice.sign(fromHex(built.value.hash)) }]);
  const r = await net.submitTx(tx);
  assert.ok(r.ok, r.ok ? "" : r.error.message);
  assert.equal(r.value.txHash, built.value.hash);
  const batch = await net.getUtxosBatch([alice.address, bob.address]);
  assert.equal(batch.get(bob.address)![0]!.assets["lovelace"], 10_000_000n);
  assert.equal(batch.get(alice.address)![0]!.assets["lovelace"], 40_000_000n - built.value.fee);
  assert.equal(net.transactions()[0]!.txHash, built.value.hash);
  const again = await net.submitTx(tx);
  assert.match(again.ok ? "" : again.error.message, /does not exist, or was already spent/, "no double spend");
});

test("refused: the wrong key, a forged signature, a fee too low, value created from nothing", async () => {
  const net = new Testnet("Preview");
  const alice = keypair();
  const mallory = keypair();
  const funded = net.fund(alice.address, { lovelace: 20_000_000n });
  const built = buildTx({ utxos: [funded], outputs: [{ address: mallory.address, assets: { lovelace: 5_000_000n } }], changeAddress: alice.address });
  assert.ok(built.ok);
  const hash = fromHex(built.value.hash);
  const wrongKey = await net.submitTx(encodeTx(built.value.bodyBytes, [{ vkey: mallory.vkey, signature: mallory.sign(hash) }]));
  assert.match(wrongKey.ok ? "" : wrongKey.error.message, /not signed for by its key/);
  const forged = await net.submitTx(encodeTx(built.value.bodyBytes, [{ vkey: alice.vkey, signature: mallory.sign(hash) }]));
  assert.match(forged.ok ? "" : forged.error.message, /does not verify/);
  const cheap = encodeTxBody({ ...built.value.body, fee: 1000n, outputs: [built.value.body.outputs[0]!, { ...built.value.body.outputs[1]!, assets: { lovelace: (built.value.body.outputs[1]!.assets["lovelace"] ?? 0n) + built.value.fee - 1000n } }] });
  const low = await net.submitTx(encodeTx(cheap, [{ vkey: alice.vkey, signature: alice.sign(fromHex(txHash(cheap))) }]));
  assert.match(low.ok ? "" : low.error.message, /fee is too low/);
  const rich = encodeTxBody({ ...built.value.body, outputs: [{ address: mallory.address, assets: { lovelace: 500_000_000n } }] });
  const made = await net.submitTx(encodeTx(rich, [{ vkey: alice.vkey, signature: alice.sign(fromHex(txHash(rich))) }]));
  assert.match(made.ok ? "" : made.error.message, /not conserved/);
  assert.equal((await net.getUtxosBatch([alice.address])).get(alice.address)!.length, 1, "nothing moved");
});

// --- the history and the explorer ---------------------------------------------------------

import { IVN, IVAN_ART, outsiderAddress } from "./scenario.ts";
import { unitFingerprint } from "../../core/fingerprint.ts";

const NOW = Date.UTC(2026, 10, 20, 15, 30);
const fixedNow = () => NOW;

test("the seeded history: two weeks of transactions, oldest fourteen days back, none in the future, same hashes every time", async () => {
  const a = seededTestnet({ now: fixedNow });
  const b = seededTestnet({ now: () => NOW + 5 * 86_400_000 });
  const { txs, total } = await a.latestTxs(500, 0);
  assert.ok(total >= 80, `${total} transactions`);
  assert.ok(txs.every((t) => t.at < NOW), "nothing in the future");
  assert.ok(NOW - txs[txs.length - 1]!.at > 13 * 86_400_000, "it goes back two weeks");
  assert.deepEqual(txs.map((t) => t.hash), (await b.latestTxs(500, 0)).txs.map((t) => t.hash), "the clock moves times, not hashes");
  const kinds = new Set(txs.map((t) => t.kind));
  for (const k of ["faucet", "mint", "payment", "delegation"]) assert.ok(kinds.has(k as never), `has a ${k}`);
  for (let i = 1; i < txs.length; i++) assert.ok(txs[i - 1]!.at >= txs[i]!.at, "newest first");
});

test("epochs: one a day, 500 today; the harness can jump ahead, and the jump pays rewards", async () => {
  let now = NOW;
  const net = seededTestnet({ now: () => now });
  assert.equal(await net.currentEpoch(), 500);
  assert.equal(net.epochAt(NOW - 86_400_000), 499);
  const grace = testWalletAccount("grace", 0).rewardAddress;
  const before = (await net.getStakeAccount(grace)).rewardsLovelace;
  now += 86_400_000;
  assert.equal(await net.currentEpoch(), 501, "a day later, the next epoch");
  const after = (await net.getStakeAccount(grace)).rewardsLovelace;
  assert.ok(after > before, "the epoch that ended paid rewards");
  assert.equal(net.nextEpoch(), 502);
});

test("a payment in the explorer: inputs resolved, outputs spent-by, who paid whom", async () => {
  const net = seededTestnet({ now: fixedNow });
  const { txs } = await net.latestTxs(500, 0);
  const rent = txs.find((t) => t.movement.to.some((to) => to.owner === outsiderAddress("landlord")))!;
  assert.ok(rent, "Grace paid rent");
  assert.equal(rent.movement.from[0]!.label, "Grace · account 0");
  assert.equal(rent.movement.moved["lovelace"], 900_000_000n);
  const tx = (await net.txDetail(rent.hash))!;
  const inSum = tx.inputList.reduce((n, i) => n + lovelaceOf(i.assets), 0n);
  const outSum = tx.outputList.reduce((n, o) => n + lovelaceOf(o.assets), 0n);
  assert.equal(inSum, outSum + tx.fee, "value balances");
  for (const input of tx.inputList) {
    const source = (await net.txDetail(input.txHash))!;
    assert.equal(source.outputList[input.outputIndex]!.spentBy, tx.hash, "the source output says what spent it");
  }
  assert.equal(await net.txDetail("00".repeat(32)), null);
});

test("an address, a stake account and an asset, as the explorer sees them", async () => {
  const net = seededTestnet({ now: fixedNow });
  const heidi = testWalletAccount("heidi", 0);
  const first = heidi.address("base", "external", 0).address;
  const address = (await net.addressDetail(first, 50))!;
  assert.equal(address.kind, "base");
  assert.equal(address.stakeAddress, heidi.rewardAddress);
  assert.equal(address.label, "Heidi · receive 0");
  assert.ok(address.txCount >= 1);
  const stake = (await net.stakeDetail(heidi.rewardAddress, 200))!;
  assert.equal(stake.label, "Heidi");
  assert.equal(stake.poolTicker, "ECO");
  assert.ok(stake.addresses.length > 20, "a fresh address for every payment");
  assert.deepEqual(stake.certificates.map((c) => c.type).sort(), ["delegation", "registration"]);
  const total = stake.addresses.reduce((n, a) => n + lovelaceOf(a.balance), 0n);
  assert.equal(lovelaceOf(stake.total), total);

  const ivn = (await net.assetDetail(IVN.unit, 50))!;
  assert.equal(ivn.fingerprint, unitFingerprint(IVN.unit));
  assert.equal(ivn.supply, 99_000_000n, "a million minted, ten thousand burned (two decimals)");
  assert.deepEqual(ivn.mints.map((m) => m.quantity), [-1_000_000n, 100_000_000n]);
  assert.equal(ivn.holders.reduce((n, h) => n + h.quantity, 0n), ivn.supply);
  assert.equal((await net.assetDetail(ivn.fingerprint, 5))?.unit, IVN.unit, "found by fingerprint too");
  const art = (await net.assetDetail(IVAN_ART[0]!.unit, 5))!;
  assert.equal(art.holders[0]!.label?.startsWith("Grace"), true, "Ivan's first artwork went to Grace");
});

test("search finds a transaction, an address, a stake account, a pool, an asset by ticker, and a person by label", async () => {
  const net = seededTestnet({ now: fixedNow });
  const { txs } = await net.latestTxs(1, 0);
  assert.equal((await net.search(txs[0]!.hash))[0]?.kind, "tx");
  const grace = testWalletAccount("grace", 0);
  assert.equal((await net.search(grace.rewardAddress))[0]?.kind, "stake");
  assert.equal((await net.search(grace.address("base", "external", 0).address))[0]?.kind, "address");
  assert.equal((await net.search(poolByTicker("GOLD").poolId))[0]?.kind, "pool");
  assert.equal((await net.search("ivn"))[0]?.id, IVN.unit);
  const people = await net.search("heidi");
  assert.equal(people[0]?.kind, "stake");
  assert.deepEqual(await net.search(""), []);
});

test("snapshot and restore: the same chain, still working", async () => {
  const net = seededTestnet({ now: fixedNow });
  const saved = JSON.parse(JSON.stringify(net.snapshot()));
  const back = Testnet.restore(saved, { now: fixedNow })!;
  assert.ok(back);
  assert.deepEqual(back.allUtxos().sort((a, b) => (a.txHash + a.outputIndex).localeCompare(b.txHash + b.outputIndex)), net.allUtxos().sort((a, b) => (a.txHash + a.outputIndex).localeCompare(b.txHash + b.outputIndex)));
  assert.deepEqual(back.summary(), net.summary());
  const heidi = testWalletAccount("heidi", 0).rewardAddress;
  assert.deepEqual(await back.getStakeAccount(heidi), await net.getStakeAccount(heidi));
  const { txs } = await back.latestTxs(3, 0);
  assert.deepEqual(txs, (await net.latestTxs(3, 0)).txs);
  back.fund(testWalletAccount("dave", 0).address("base", "external", 0).address, { lovelace: 5_000_000n });
  assert.equal(back.summary().transactions, net.summary().transactions + 1);
  assert.equal(Testnet.restore({ version: 0 }), null, "another version is not restored");
});

test("harness commands are on the record: faucet, mint, return to the faucet (burning its tokens)", async () => {
  const net = new Testnet("Preview", { now: fixedNow });
  const addr = alice().address("base", "external", 0).address;
  const unit = IVN.unit;
  net.fund(addr, { lovelace: 3_000_000n, [unit]: 500n });
  let { txs } = await net.latestTxs(5, 0);
  assert.equal(txs[0]!.kind, "mint");
  assert.deepEqual(txs[0]!.mint, { [unit]: 500n });
  net.empty(addr);
  ({ txs } = await net.latestTxs(5, 0));
  assert.equal(txs[0]!.kind, "return");
  assert.deepEqual(txs[0]!.mint, { [unit]: -500n });
  assert.equal((await net.assetDetail(unit, 5))!.supply, 0n);
  const cert = await net.delegate(alice().rewardAddress, null);
  assert.ok(cert.ok);
  assert.equal((await net.latestTxs(5, 0)).total, 2, "stopping an unregistered key records nothing");
});
