// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Stake certificates and withdrawals (Conway): exact CBOR against the CDDL,
// CML-checked transactions rebuilt byte for byte, deposit and refund
// accounting, the stake key as a signer, reading any transaction for
// approval, and adding witnesses without touching the body.

import test from "node:test";
import assert from "node:assert/strict";

import { bytesToHex, hexToBytes } from "./assets.ts";
import {
  addVkeyWitnesses,
  decodeTx,
  depositsOf,
  encodeCertificate,
  encodeTx,
  encodeTxBody,
  inspectTx,
  poolIdOf,
  poolKeyHashOf,
  stakeCredentialOf,
  stakeSignersOf,
} from "./tx.ts";
import type { Certificate } from "./tx.ts";
import { buildTx } from "./tx-build.ts";
import { CERTIFICATE_VECTORS, STAKING, STAKING_TX_VECTORS, STAKING_UTXOS } from "../fixtures/staking-vectors.ts";

const cred = { kind: "key", hash: STAKING.stakeKeyHash } as const;
const H = STAKING.stakeKeyHash;

test("each certificate is the CDDL's array, byte for byte", () => {
  // reg_cert = (7, stake_credential, coin): 83 07 [0, keyhash] 2_000_000
  assert.equal(bytesToHex(encodeCertificate({ type: "stakeRegistration", credential: cred, deposit: 2_000_000n })), `8307 8200581c${H} 1a001e8480`.replace(/ /g, ""));
  // stake_registration = (0, stake_credential)
  assert.equal(bytesToHex(encodeCertificate({ type: "stakeRegistration", credential: cred })), `8200 8200581c${H}`.replace(/ /g, ""));
  // unreg_cert = (8, stake_credential, coin); stake_deregistration = (1, stake_credential)
  assert.equal(bytesToHex(encodeCertificate({ type: "stakeDeregistration", credential: cred, refund: 2_000_000n })), `8308 8200581c${H} 1a001e8480`.replace(/ /g, ""));
  assert.equal(bytesToHex(encodeCertificate({ type: "stakeDeregistration", credential: cred })), `8201 8200581c${H}`.replace(/ /g, ""));
  // stake_delegation = (2, stake_credential, pool_keyhash)
  assert.equal(bytesToHex(encodeCertificate({ type: "stakeDelegation", credential: cred, poolKeyHash: STAKING.poolKeyHash })), `8302 8200581c${H} 581c${STAKING.poolKeyHash}`.replace(/ /g, ""));
  // vote_deleg_cert = (9, stake_credential, drep); drep [2] is always abstain
  assert.equal(bytesToHex(encodeCertificate({ type: "voteDelegation", credential: cred, drep: { kind: "abstain" } })), `8309 8200581c${H} 8102`.replace(/ /g, ""));
  // a script credential is [1, script_hash]
  assert.equal(bytesToHex(encodeCertificate({ type: "stakeDeregistration", credential: { kind: "script", hash: H } })), `8201 8201581c${H}`.replace(/ /g, ""));
});

test("every certificate is the bytes CML writes for it", () => {
  for (const v of CERTIFICATE_VECTORS) assert.equal(bytesToHex(encodeCertificate(v.cert)), v.cbor, v.cert.type);
});

test("CML-checked staking transactions rebuild byte for byte: same body, id, fee and deposit accounting", () => {
  for (const v of STAKING_TX_VECTORS) {
    const built = buildTx({
      utxos: STAKING_UTXOS,
      outputs: [],
      changeAddress: STAKING_UTXOS[1]!.address,
      certificates: v.request.certificates,
      withdrawals: v.request.withdrawals,
      ...(v.request.keyDeposit !== undefined ? { keyDeposit: v.request.keyDeposit } : {}),
    });
    assert.ok(built.ok, built.ok ? "" : built.error.message);
    assert.equal(bytesToHex(built.value.bodyBytes), v.bodyHex, v.name);
    assert.equal(built.value.hash, v.hash, v.name);
    assert.equal(built.value.fee, v.fee, v.name);
    assert.equal(built.value.deposit, v.deposit, v.name);
    assert.equal(built.value.refund, v.refund, v.name);
    assert.equal(built.value.withdrawn, v.withdrawn, v.name);
    assert.deepEqual(built.value.body.requiredSigners, v.requiredSigners, v.name);
    // The stake key signs whenever a certificate or withdrawal asks it to.
    const needsStake = v.request.withdrawals.length > 0 || v.request.certificates.some((c) => !(c.type === "stakeRegistration" && c.deposit === undefined));
    assert.equal(v.requiredSigners.includes(H), needsStake, v.name);
    // Value: inputs + withdrawals + refund = outputs + fee + deposit.
    const ins = built.value.inputs.reduce((n, u) => n + (u.assets["lovelace"] ?? 0n), 0n);
    const outs = built.value.body.outputs.reduce((n, o) => n + (o.assets["lovelace"] ?? 0n), 0n);
    assert.equal(ins + built.value.withdrawn + built.value.refund, outs + built.value.fee + built.value.deposit, v.name);
  }
});

test("a body with certificates and withdrawals round-trips through decodeTx", () => {
  for (const v of STAKING_TX_VECTORS) {
    const d = decodeTx(hexToBytes(v.txHex));
    assert.ok(d.ok, d.ok ? "" : d.error.message);
    assert.equal(d.value.hash, v.hash);
    assert.deepEqual(d.value.body.certificates ?? [], v.request.certificates);
    assert.deepEqual(d.value.body.withdrawals ?? [], v.request.withdrawals);
    assert.equal(bytesToHex(encodeTxBody(d.value.body)), v.bodyHex);
  }
});

test("a deposit leaves the wallet; a refund and a withdrawal come back as change", () => {
  const changeAddress = STAKING_UTXOS[1]!.address;
  const base = buildTx({ utxos: STAKING_UTXOS.slice(0, 1), outputs: [], changeAddress });
  const reg = buildTx({ utxos: STAKING_UTXOS.slice(0, 1), outputs: [], changeAddress, certificates: [{ type: "stakeRegistration", credential: cred, deposit: 2_000_000n }] });
  const out = buildTx({ utxos: STAKING_UTXOS.slice(0, 1), outputs: [], changeAddress, certificates: [{ type: "stakeDeregistration", credential: cred, refund: 2_000_000n }], withdrawals: [{ rewardAddress: STAKING.rewardAddress, amount: 700_000n }] });
  assert.ok(base.ok && reg.ok && out.ok);
  const changeOf = (b: typeof base) => (b.ok ? b.value.change.reduce((n, o) => n + (o.assets["lovelace"] ?? 0n), 0n) : 0n);
  assert.equal(changeOf(reg), 5_000_000n - 2_000_000n - reg.value.fee);
  assert.equal(changeOf(out), 5_000_000n + 2_000_000n + 700_000n - out.value.fee);
  assert.ok(changeOf(base) > changeOf(reg));
});

test("rewards can pay the fee, but the ledger still wants one input", () => {
  const built = buildTx({ utxos: STAKING_UTXOS.slice(0, 1), outputs: [], changeAddress: STAKING_UTXOS[0]!.address, withdrawals: [{ rewardAddress: STAKING.rewardAddress, amount: 50_000_000n }] });
  assert.ok(built.ok);
  assert.equal(built.value.inputs.length, 1);
  assert.equal(built.value.change[0]!.assets["lovelace"], 5_000_000n + 50_000_000n - built.value.fee);
});

test("a deposit the coins cannot cover is INSUFFICIENT_FUNDS", () => {
  const poor = [{ ...STAKING_UTXOS[0]!, assets: { lovelace: 2_100_000n } }];
  const r = buildTx({ utxos: poor, outputs: [], changeAddress: poor[0]!.address, certificates: [{ type: "stakeRegistration", credential: cred, deposit: 2_000_000n }] });
  assert.ok(!r.ok);
  assert.equal(r.error.code, "INSUFFICIENT_FUNDS");
});

test("legacy certificates take the protocol's key deposit; Conway ones state their own", () => {
  const certs: Certificate[] = [
    { type: "stakeRegistration", credential: cred },
    { type: "stakeRegistration", credential: cred, deposit: 3n },
    { type: "stakeDeregistration", credential: cred },
    { type: "stakeDeregistration", credential: cred, refund: 5n },
  ];
  assert.deepEqual(depositsOf(certs, 100n), { deposit: 103n, refund: 105n });
});

test("who must sign: the stake key for everything but a legacy registration; script credentials sign by script", () => {
  assert.deepEqual(stakeSignersOf([{ type: "stakeRegistration", credential: cred }]), []);
  assert.deepEqual(stakeSignersOf([{ type: "stakeRegistration", credential: cred, deposit: 2n }]), [H]);
  assert.deepEqual(stakeSignersOf([{ type: "stakeDelegation", credential: { kind: "script", hash: H }, poolKeyHash: H }]), []);
  assert.deepEqual(stakeSignersOf([], [{ rewardAddress: STAKING.rewardAddress, amount: 1n }]), [H]);
});

test("pool ids and stake addresses: bech32 <-> hash", () => {
  assert.equal(poolKeyHashOf(STAKING.pool), STAKING.poolKeyHash);
  assert.equal(poolIdOf(STAKING.poolKeyHash), STAKING.pool);
  assert.equal(poolKeyHashOf(STAKING.poolKeyHash.toUpperCase()), STAKING.poolKeyHash);
  assert.throws(() => poolKeyHashOf(STAKING.rewardAddress), /not a pool id/);
  assert.deepEqual(stakeCredentialOf(STAKING.rewardAddress), cred);
  assert.throws(() => stakeCredentialOf(STAKING_UTXOS[0]!.address), /not a stake address/);
});

test("decodeTx still refuses certificates it cannot apply (a pool registration)", () => {
  const v = STAKING_TX_VECTORS[0]!;
  // Swap the reg_cert's type 7 for 3 (pool_registration) — same length, so the rest still parses.
  const hex = v.txHex.replace(`8307 8200581c${H}`.replace(/ /g, ""), `8303 8200581c${H}`.replace(/ /g, ""));
  assert.notEqual(hex, v.txHex);
  const r = decodeTx(hexToBytes(hex));
  assert.match(r.ok ? "" : r.error.message, /certificate type 3 is not supported/);
  // inspectTx reads it anyway and names what it is.
  const i = inspectTx(hexToBytes(hex));
  assert.ok(i.ok);
  assert.deepEqual(i.value.certificates[0], { type: "other", code: 3 });
});

test("inspectTx reads a staking transaction for approval", () => {
  const v = STAKING_TX_VECTORS.find((x) => x.request.withdrawals.length > 0)!;
  const i = inspectTx(hexToBytes(v.txHex));
  assert.ok(i.ok, i.ok ? "" : i.error.message);
  assert.equal(i.value.hash, v.hash);
  assert.equal(i.value.fee, v.fee);
  assert.deepEqual(i.value.withdrawals, v.request.withdrawals);
  assert.deepEqual(i.value.certificates, v.request.certificates);
  assert.equal(i.value.witnesses.length, v.requiredSigners.length);
  assert.equal(i.value.scripts, false);
  assert.equal(i.value.isValid, true);
});

// A Babbage/Conway transaction as a dApp sends one: a map-form output with an
// inline datum, collateral, a script data hash, a validity start, and a
// witness set with redeemers and Plutus data written with indefinite lengths.
function dappTx(): Uint8Array {
  const addr = "00" + "11".repeat(28) + "22".repeat(28); // base address, network 0
  const body =
    "a7" +
    "00" + "81" + "825820" + "aa".repeat(32) + "00" + // inputs
    "01" + "82" +
    "a3" + "00" + "5839" + addr + "01" + "1a004c4b40" + "02" + "8201" + "d818" + "43" + "d87980" + // output: map form, inline datum
    "825839" + addr + "1a000f4240" + // plain output
    "02" + "1a0002a2c8" + // fee
    "08" + "1903e8" + // validity start
    "0b" + "5820" + "bb".repeat(32) + // script data hash
    "0d" + "81" + "825820" + "cc".repeat(32) + "01" + // collateral
    "15" + "01"; // field 21 (treasury): not interpreted
  const witnesses = "a2" + "05" + "9f" + "840000" + "d87980" + "821a00010000" + "1a00010000" + "ff" + "04" + "9f" + "d8799f01ff" + "ff";
  return hexToBytes("84" + body + witnesses + "f5" + "f6");
}

test("inspectTx reads a dApp transaction it could not build: datums, collateral, scripts, indefinite lengths", () => {
  const i = inspectTx(dappTx());
  assert.ok(i.ok, i.ok ? "" : i.error.message);
  assert.equal(i.value.outputs.length, 2);
  assert.equal(i.value.outputs[0]!.datum, true);
  assert.equal(i.value.outputs[0]!.assets["lovelace"], 5_000_000n);
  assert.equal(i.value.outputs[1]!.datum, false);
  assert.equal(i.value.fee, 172_744n);
  assert.equal(i.value.validFrom, 1000);
  assert.equal(i.value.collateral.length, 1);
  assert.equal(i.value.scripts, true);
  assert.deepEqual(i.value.otherFields, [21]);
  assert.equal(i.value.witnesses.length, 0);
});

test("addVkeyWitnesses keeps the body and the rest of the witness set byte for byte", () => {
  const tx = dappTx();
  const w = { vkey: "dd".repeat(32), signature: "ee".repeat(64) };
  const signed = addVkeyWitnesses(tx, [w]);
  assert.ok(signed.ok, signed.ok ? "" : signed.error.message);
  const before = inspectTx(tx);
  const after = inspectTx(signed.value);
  assert.ok(before.ok && after.ok);
  assert.deepEqual(after.value.bodyBytes, before.value.bodyBytes);
  assert.deepEqual(after.value.witnesses, [w]);
  // The redeemers and the Plutus data are still the indefinite-length bytes they were.
  const hex = bytesToHex(signed.value);
  assert.ok(hex.includes("05" + "9f" + "840000" + "d87980" + "821a00010000" + "1a00010000" + "ff"));
  assert.ok(hex.includes("04" + "9f" + "d8799f01ff" + "ff"));
  // Adding the same witness again changes nothing; a second key is appended.
  const again = addVkeyWitnesses(signed.value, [w]);
  assert.ok(again.ok);
  assert.deepEqual(again.value, signed.value);
  const two = addVkeyWitnesses(signed.value, [{ vkey: "ff".repeat(32), signature: "00".repeat(64) }]);
  assert.ok(two.ok);
  const read = inspectTx(two.value);
  assert.ok(read.ok);
  assert.equal(read.value.witnesses.length, 2);
});

test("addVkeyWitnesses on a payment equals encodeTx with the same witnesses", () => {
  const v = STAKING_TX_VECTORS[0]!;
  const d = decodeTx(hexToBytes(v.txHex));
  assert.ok(d.ok);
  const unsigned = encodeTx(d.value.bodyBytes, []);
  const r = addVkeyWitnesses(unsigned, d.value.witnesses);
  assert.ok(r.ok);
  assert.equal(bytesToHex(r.value), v.txHex);
});

test("not a transaction: a clear error, never a throw", () => {
  for (const bad of ["", "00", "84a0", "83a0a0f5", "84a100" + "80" + "a0f5f6"]) {
    const i = inspectTx(hexToBytes(bad));
    assert.equal(i.ok, false, bad);
    // Witnesses go on anything shaped like a transaction; the rest is refused.
    if (bad.length < 10) assert.equal(addVkeyWitnesses(hexToBytes(bad), []).ok, false, bad);
  }
});
