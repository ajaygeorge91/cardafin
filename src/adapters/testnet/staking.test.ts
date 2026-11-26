// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The test network applies signed stake transactions as the ledger would:
// registration with its deposit, delegation, vote delegation, withdrawals of
// the whole reward balance, deregistration with its refund — and refuses
// what the ledger refuses.

import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as edSign } from "node:crypto";

import { encodeBaseAddress, encodeRewardAddress } from "../../core/address.ts";
import { bytesToHex, hexToBytes } from "../../core/assets.ts";
import { blake2b224 } from "../../core/blake2b.ts";
import type { Certificate, Withdrawal } from "../../core/tx.ts";
import { encodeTx, poolKeyHashOf } from "../../core/tx.ts";
import { buildTx } from "../../core/tx-build.ts";
import type { Utxo } from "../../core/types.ts";
import { POOLS } from "./scenario.ts";
import { STAKE_KEY_DEPOSIT, Testnet } from "./testnet.ts";

function key() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = new Uint8Array(publicKey.export({ format: "der", type: "spki" }).subarray(-32));
  return { vkey: bytesToHex(raw), hash: bytesToHex(blake2b224(raw)), sign: (msg: Uint8Array) => bytesToHex(edSign(null, msg, privateKey)) };
}

function wallet() {
  const pay = key();
  const stake = key();
  const a = encodeBaseAddress(0, pay.hash, stake.hash);
  const r = encodeRewardAddress(0, stake.hash);
  if (!a.ok || !r.ok) throw new Error("address");
  return { pay, stake, address: a.value, reward: r.value, cred: { kind: "key" as const, hash: stake.hash } };
}

type W = ReturnType<typeof wallet>;

async function submit(net: Testnet, w: W, req: { certificates?: Certificate[]; withdrawals?: Withdrawal[] }, opts: { signStake?: boolean } = {}) {
  const utxos: Utxo[] = (await net.getUtxosBatch([w.address])).get(w.address)!;
  const built = buildTx({ utxos, outputs: [], changeAddress: w.address, ...req });
  if (!built.ok) throw built.error;
  const msg = hexToBytes(built.value.hash);
  const witnesses = [{ vkey: w.pay.vkey, signature: w.pay.sign(msg) }];
  if (opts.signStake !== false && built.value.body.requiredSigners.includes(w.stake.hash)) witnesses.push({ vkey: w.stake.vkey, signature: w.stake.sign(msg) });
  return { built: built.value, result: await net.submitTx(encodeTx(built.value.bodyBytes, witnesses)) };
}

function network(): Testnet {
  const net = new Testnet("Preview");
  for (const p of POOLS) net.addPool(p);
  return net;
}

const balance = async (net: Testnet, w: W) => ((await net.getUtxosBatch([w.address])).get(w.address) ?? []).reduce((n, u) => n + (u.assets["lovelace"] ?? 0n), 0n);

test("register and delegate in one signed transaction: the deposit leaves the wallet, the pool is set", async () => {
  const net = network();
  const w = wallet();
  net.fund(w.address, { lovelace: 20_000_000n });
  const pool = POOLS[1]!;
  const { built, result } = await submit(net, w, {
    certificates: [
      { type: "stakeRegistration", credential: w.cred, deposit: STAKE_KEY_DEPOSIT },
      { type: "stakeDelegation", credential: w.cred, poolKeyHash: poolKeyHashOf(pool.poolId) },
    ],
  });
  assert.ok(result.ok, result.ok ? "" : result.error.message);
  const view = net.stakeAccountView(w.reward);
  assert.equal(view.registered, true);
  assert.equal(view.poolId, pool.poolId);
  assert.equal(await balance(net, w), 20_000_000n - STAKE_KEY_DEPOSIT - built.fee);
  const detail = await net.txDetail(built.hash);
  assert.equal(detail?.kind, "delegation");
  assert.deepEqual(detail?.certificates.map((c) => c.type), ["registration", "delegation"]);
  assert.equal(detail?.deposit, STAKE_KEY_DEPOSIT);
  const history = net.history([w.address]);
  assert.equal(history[0]!.hash, built.hash);
  assert.equal(history[0]!.certs.length, 2);
});

test("refused: a certificate the stake key did not sign, a second registration, an unknown pool, delegating unregistered", async () => {
  const net = network();
  const w = wallet();
  net.fund(w.address, { lovelace: 20_000_000n });
  const reg: Certificate = { type: "stakeRegistration", credential: w.cred, deposit: STAKE_KEY_DEPOSIT };
  const unsigned = await submit(net, w, { certificates: [reg] }, { signStake: false });
  assert.match(unsigned.result.ok ? "" : unsigned.result.error.message, /not signed for by its stake key|names as a signer did not sign/);
  const deleg = await submit(net, w, { certificates: [{ type: "stakeDelegation", credential: w.cred, poolKeyHash: poolKeyHashOf(POOLS[0]!.poolId) }] });
  assert.match(deleg.result.ok ? "" : deleg.result.error.message, /not registered/);
  assert.ok((await submit(net, w, { certificates: [reg] })).result.ok);
  const twice = await submit(net, w, { certificates: [reg] });
  assert.match(twice.result.ok ? "" : twice.result.error.message, /already registered/);
  const nowhere = await submit(net, w, { certificates: [{ type: "stakeDelegation", credential: w.cred, poolKeyHash: "ab".repeat(28) }] });
  assert.match(nowhere.result.ok ? "" : nowhere.result.error.message, /no such pool/);
  const wrongDeposit = await submit(net, wallet(), { certificates: [] }).catch((e: Error) => e);
  assert.ok(wrongDeposit instanceof Error, "an unfunded wallet cannot build");
});

test("withdraw the whole reward balance (only the whole), then deregister for the refund", async () => {
  const net = network();
  const w = wallet();
  net.fund(w.address, { lovelace: 20_000_000n });
  assert.ok((await submit(net, w, { certificates: [{ type: "stakeRegistration", credential: w.cred }, { type: "stakeDelegation", credential: w.cred, poolKeyHash: poolKeyHashOf(POOLS[0]!.poolId) }] })).result.ok);
  net.setRewards(w.reward, 3_456_789n);
  const part = await submit(net, w, { withdrawals: [{ rewardAddress: w.reward, amount: 1_000_000n }] });
  assert.match(part.result.ok ? "" : part.result.error.message, /whole reward balance/);
  const early = await submit(net, w, { certificates: [{ type: "stakeDeregistration", credential: w.cred, refund: STAKE_KEY_DEPOSIT }] });
  assert.match(early.result.ok ? "" : early.result.error.message, /still has rewards/);
  const unsignedWithdrawal = await submit(net, w, { withdrawals: [{ rewardAddress: w.reward, amount: 3_456_789n }] }, { signStake: false });
  assert.match(unsignedWithdrawal.result.ok ? "" : unsignedWithdrawal.result.error.message, /not signed for by its stake key|names as a signer did not sign/);

  const before = await balance(net, w);
  const withdraw = await submit(net, w, { withdrawals: [{ rewardAddress: w.reward, amount: 3_456_789n }], certificates: [{ type: "voteDelegation", credential: w.cred, drep: { kind: "abstain" } }] });
  assert.ok(withdraw.result.ok, withdraw.result.ok ? "" : withdraw.result.error.message);
  assert.equal(await balance(net, w), before + 3_456_789n - withdraw.built.fee);
  let view = net.stakeAccountView(w.reward);
  assert.equal(view.rewards, 0n);
  assert.equal(view.drep, "abstain");
  assert.deepEqual(net.history([w.address])[0]!.withdrawals, [{ rewardAddress: w.reward, amount: 3_456_789n }]);

  const mid = await balance(net, w);
  const out = await submit(net, w, { certificates: [{ type: "stakeDeregistration", credential: w.cred, refund: STAKE_KEY_DEPOSIT }] });
  assert.ok(out.result.ok, out.result.ok ? "" : out.result.error.message);
  assert.equal(await balance(net, w), mid + STAKE_KEY_DEPOSIT - out.built.fee);
  view = net.stakeAccountView(w.reward);
  assert.equal(view.registered, false);
  assert.equal(view.poolId, null);
  assert.equal(view.drep, null);
  assert.equal((await net.txDetail(out.built.hash))?.deposit, -STAKE_KEY_DEPOSIT);
});

test("withdraw and deregister in the same transaction (withdrawals are applied first)", async () => {
  const net = network();
  const w = wallet();
  net.fund(w.address, { lovelace: 20_000_000n });
  assert.ok((await submit(net, w, { certificates: [{ type: "stakeRegistration", credential: w.cred, deposit: STAKE_KEY_DEPOSIT }] })).result.ok);
  net.setRewards(w.reward, 900_000n);
  const r = await submit(net, w, { withdrawals: [{ rewardAddress: w.reward, amount: 900_000n }], certificates: [{ type: "stakeDeregistration", credential: w.cred }] });
  assert.ok(r.result.ok, r.result.ok ? "" : r.result.error.message);
  assert.equal(net.stakeAccountView(w.reward).registered, false);
});

test("a refused transaction changes nothing", async () => {
  const net = network();
  const w = wallet();
  net.fund(w.address, { lovelace: 20_000_000n });
  // Registers, then fails on the unknown pool: the registration must not stick.
  const r = await submit(net, w, { certificates: [{ type: "stakeRegistration", credential: w.cred, deposit: STAKE_KEY_DEPOSIT }, { type: "stakeDelegation", credential: w.cred, poolKeyHash: "ab".repeat(28) }] });
  assert.equal(r.result.ok, false);
  assert.equal(net.stakeAccountView(w.reward).registered, false);
  assert.equal(await balance(net, w), 20_000_000n);
});

test("stake state and withdrawals survive a snapshot", async () => {
  const net = network();
  const w = wallet();
  net.fund(w.address, { lovelace: 20_000_000n });
  assert.ok((await submit(net, w, { certificates: [{ type: "stakeRegistration", credential: w.cred, deposit: STAKE_KEY_DEPOSIT }, { type: "voteDelegation", credential: w.cred, drep: { kind: "noConfidence" } }] })).result.ok);
  net.setRewards(w.reward, 5n);
  assert.ok((await submit(net, w, { withdrawals: [{ rewardAddress: w.reward, amount: 5n }] })).result.ok);
  const back = Testnet.restore(net.snapshot())!;
  assert.equal(back.stakeAccountView(w.reward).drep, "no-confidence");
  assert.deepEqual(back.history([w.address])[0]!.withdrawals, [{ rewardAddress: w.reward, amount: 5n }]);
  assert.equal(back.stakeAccountView(w.reward).controlled, await balance(net, w));
});
