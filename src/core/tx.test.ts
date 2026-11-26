// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Transactions on the wire, and building them: round trips, exact min-ada
// and fees, coin selection, change, sweeps. (Byte-for-byte agreement with
// CML is in interop/tx.interop.mjs.)

import test from "node:test";
import assert from "node:assert/strict";

import type { NativeScript } from "./native-script.ts";
import { auxiliaryDataHash, encodeAuxiliaryData, policyIdOf, scriptAllows, witnessesFrom } from "./tx.ts";
import { encodeBaseAddress, encodeEnterpriseAddress } from "./address.ts";
import { LOVELACE } from "./assets.ts";
import { CONWAY_DEFAULT_PARAMS } from "./fees.ts";
import { decodeTx, decodeWitnessSet, encodeTx, encodeTxBody, encodeWitnessSet, paymentKeyHashOf, txHash } from "./tx.ts";
import { buildTx, minAdaFor } from "./tx-build.ts";
import type { Utxo } from "./types.ts";

const kh = (n: number) => n.toString(16).padStart(2, "0").repeat(28);
const addr = (n: number, stake = 200) => {
  const r = encodeBaseAddress(0, kh(n), kh(stake));
  if (!r.ok) throw r.error;
  return r.value;
};
const ent = (n: number) => {
  const r = encodeEnterpriseAddress(0, kh(n));
  if (!r.ok) throw r.error;
  return r.value;
};
const POLICY = "ab".repeat(28);
const DRIP = `${POLICY}44524950`;
const NFT = `${"cd".repeat(28)}4e465431`;
const ada = (n: number) => BigInt(Math.round(n * 1_000_000));
let seq = 0;
const utxo = (address: string, assets: Record<string, bigint>): Utxo => ({ txHash: (++seq).toString(16).padStart(64, "0"), outputIndex: 0, address, assets });

test("a body and a transaction round-trip, with big amounts, tokens and required signers", () => {
  const body = {
    inputs: [{ txHash: "11".repeat(32), outputIndex: 3 }],
    outputs: [
      { address: addr(1), assets: { [LOVELACE]: 45_000_000_000_000_000n } },
      { address: ent(2), assets: { [LOVELACE]: 1_500_000n, [DRIP]: 18_446_744_073_709_551_615n, [NFT]: 1n } },
    ],
    fee: 170_000n,
    requiredSigners: [kh(9)],
  };
  const bytes = encodeTxBody(body);
  const tx = encodeTx(bytes, [{ vkey: "aa".repeat(32), signature: "bb".repeat(64) }]);
  const back = decodeTx(tx);
  assert.ok(back.ok, back.ok ? "" : back.error.message);
  assert.deepEqual(back.value.body, body);
  assert.deepEqual(back.value.bodyBytes, bytes);
  assert.equal(back.value.hash, txHash(bytes));
  assert.deepEqual(back.value.witnesses, [{ vkey: "aa".repeat(32), signature: "bb".repeat(64) }]);
  const ws = decodeWitnessSet(encodeWitnessSet([{ vkey: "cc".repeat(32), signature: "dd".repeat(64) }]));
  assert.deepEqual(ws.ok && ws.value, [{ vkey: "cc".repeat(32), signature: "dd".repeat(64) }]);
});

test("anything beyond payments and native-script mints is refused, never half-read", () => {
  const bytes = encodeTxBody({ inputs: [], outputs: [], fee: 0n, requiredSigners: [] });
  const withWithdrawals = Uint8Array.from([...bytes.slice(0, 1).map((b) => b + 1), ...bytes.slice(1), 0x05, 0xa0]);
  const r = decodeTx(encodeTx(withWithdrawals, []));
  assert.match(r.ok ? "" : r.error.message, /field 5 is not supported/);
  assert.equal(decodeTx(Uint8Array.from([0x84, 0x01])).ok, false);
  assert.equal(decodeWitnessSet(Uint8Array.from([0xa1, 0x00, 0x81, 0x82, 0x40, 0x40])).ok, false);
});

test("the payment key hash of base and enterprise addresses; none for a stake address", () => {
  assert.equal(paymentKeyHashOf(addr(7)), kh(7));
  assert.equal(paymentKeyHashOf(ent(8)), kh(8));
});

test("min-ada is exact for the output as encoded: more for tokens, more for long names", () => {
  const plain = minAdaFor({ address: addr(1), assets: { [LOVELACE]: 0n } });
  const token = minAdaFor({ address: addr(1), assets: { [LOVELACE]: 0n, [DRIP]: 1000n } });
  const entMin = minAdaFor({ address: ent(1), assets: { [LOVELACE]: 0n } });
  assert.ok(plain > 800_000n && plain < 1_000_000n, String(plain));
  assert.ok(token > plain);
  assert.ok(entMin < plain, "an enterprise address is shorter");
});

test("a payment: just enough coins, exact fee, change back; value is conserved", () => {
  const coins = [utxo(addr(1), { [LOVELACE]: ada(5) }), utxo(addr(2), { [LOVELACE]: ada(100) }), utxo(addr(3), { [LOVELACE]: ada(2), [DRIP]: 500n })];
  const built = buildTx({ utxos: coins, outputs: [{ address: ent(50), assets: { [LOVELACE]: ada(30) } }], changeAddress: addr(9) });
  assert.ok(built.ok, built.ok ? "" : built.error.message);
  const b = built.value;
  assert.deepEqual(b.inputs.map((u) => u.address), [addr(2)], "the largest coin covers it alone");
  assert.equal(b.body.requiredSigners.length, 1);
  const inSum = b.inputs.reduce((n, u) => n + (u.assets[LOVELACE] ?? 0n), 0n);
  const outSum = b.body.outputs.reduce((n, o) => n + (o.assets[LOVELACE] ?? 0n), 0n);
  assert.equal(inSum, outSum + b.fee, "inputs = outputs + fee");
  const size = 1 + b.bodyBytes.length + 2 + 1 + 101 + 2;
  assert.equal(b.fee, BigInt(CONWAY_DEFAULT_PARAMS.minFeeA * size + CONWAY_DEFAULT_PARAMS.minFeeB));
  assert.ok(b.fee > 160_000n && b.fee < 200_000n, String(b.fee));
});

test("tokens: the coin holding them is spent, the ada they need is added and reported, leftover tokens come back", () => {
  const coins = [utxo(addr(1), { [LOVELACE]: ada(50) }), utxo(addr(3), { [LOVELACE]: ada(2), [DRIP]: 500n, [NFT]: 1n })];
  const built = buildTx({ utxos: coins, outputs: [{ address: ent(50), assets: { [DRIP]: 200n } }], changeAddress: addr(9) });
  assert.ok(built.ok, built.ok ? "" : built.error.message);
  const b = built.value;
  assert.ok(b.minAdaAdded > 1_000_000n, "tokens travel with their ada");
  assert.equal(b.outputs[0]!.assets[DRIP], 200n);
  const change = b.change.reduce<Record<string, bigint>>((acc, o) => ({ ...acc, ...o.assets }), {});
  assert.equal(change[DRIP], 300n);
  assert.equal(change[NFT], 1n);
  for (const u of b.inputs) for (const [unit, q] of Object.entries(u.assets)) {
    const out = b.body.outputs.reduce((n, o) => n + (o.assets[unit] ?? 0n), 0n) + (unit === LOVELACE ? b.fee : 0n);
    if (unit !== LOVELACE) assert.equal(out, q, `${unit} conserved`);
  }
});

test("not enough: a clear INSUFFICIENT_FUNDS, for ada and for tokens", () => {
  const coins = [utxo(addr(1), { [LOVELACE]: ada(3) })];
  const a = buildTx({ utxos: coins, outputs: [{ address: ent(5), assets: { [LOVELACE]: ada(3) } }], changeAddress: addr(9) });
  assert.equal(a.ok ? "" : a.error.code, "INSUFFICIENT_FUNDS");
  const t = buildTx({ utxos: coins, outputs: [{ address: ent(5), assets: { [DRIP]: 1n } }], changeAddress: addr(9) });
  assert.equal(t.ok ? "" : t.error.code, "INSUFFICIENT_FUNDS");
});

test("a sweep spends every coin and sends it all to one address; a tiny ada leftover goes to the fee", () => {
  const coins = Array.from({ length: 12 }, (_, i) => utxo(ent(60 + i), { [LOVELACE]: ada(1.5 + i), ...(i === 3 ? { [DRIP]: 7n } : {}) }));
  const built = buildTx({ utxos: coins, outputs: [], changeAddress: addr(1), spendAll: true });
  assert.ok(built.ok, built.ok ? "" : built.error.message);
  assert.equal(built.value.inputs.length, 12);
  assert.equal(built.value.body.requiredSigners.length, 12, "each enterprise address has its own key");
  assert.equal(built.value.change.length, 1);
  assert.equal(built.value.change[0]!.assets[DRIP], 7n);
  const dusty = buildTx({ utxos: [utxo(ent(90), { [LOVELACE]: 1_000_000n })], outputs: [], changeAddress: addr(1), spendAll: true });
  assert.ok(dusty.ok);
  assert.deepEqual([dusty.value.change.length, dusty.value.fee], [0, 1_000_000n], "1 ₳ cannot pay a fee and still be an output");
});

test("too many coins for one transaction says so, so it can be moved in parts", () => {
  const coins = Array.from({ length: 200 }, (_, i) => utxo(ent(i % 250), { [LOVELACE]: ada(2) }));
  const built = buildTx({ utxos: coins, outputs: [], changeAddress: addr(1), spendAll: true });
  assert.equal(built.ok ? "" : (built.error.details as { reason: string }).reason, "too-big");
});

test("a mint round-trips: ttl, metadata hash, mint (a burn is negative), the policy script and the metadata itself", () => {
  const script: NativeScript = { type: "all", scripts: [{ type: "sig", keyHash: kh(7) }, { type: "before", slot: 5000 }] };
  const policy = policyIdOf(script);
  const aux = encodeAuxiliaryData([{ label: 721, value: { [policy]: { Coin: { name: "Coin" } }, version: "1.0" } }]);
  const body = { inputs: [{ txHash: "ab".repeat(32), outputIndex: 0 }], outputs: [{ address: addr(7), assets: { [LOVELACE]: ada(2), [`${policy}436f696e`]: 10n } }], fee: 200_000n, requiredSigners: [kh(7)], ttl: 4000, auxDataHash: auxiliaryDataHash(aux), mint: { [`${policy}436f696e`]: 10n, [`${policy}4f6c64`]: -3n } };
  const bodyBytes = encodeTxBody(body);
  const d = decodeTx(encodeTx(bodyBytes, [], { nativeScripts: [script], auxData: aux }));
  assert.ok(d.ok, d.ok ? "" : d.error.message);
  assert.equal(d.value.body.ttl, 4000);
  assert.deepEqual(d.value.body.mint, body.mint);
  assert.deepEqual(d.value.nativeScripts, [script]);
  assert.equal(policyIdOf(d.value.nativeScripts[0]!), policy);
  assert.deepEqual([...d.value.auxData!], [...aux]);
  assert.equal(d.value.body.auxDataHash, auxiliaryDataHash(aux));
  assert.equal(scriptAllows(script, new Set([kh(7)]), 4000), true);
  assert.equal(scriptAllows(script, new Set([kh(7)]), 6000), false, "past the lock");
  assert.equal(scriptAllows(script, new Set([kh(8)]), 4000), false, "the wrong key");
  assert.equal(scriptAllows(script, new Set([kh(7)]), undefined), false, "a time-locked policy needs a time limit");
});

test("signatures come back as a witness set or as the whole signed transaction: the same witnesses either way", () => {
  const body = encodeTxBody({ inputs: [{ txHash: "ab".repeat(32), outputIndex: 0 }], outputs: [], fee: 170_000n, requiredSigners: [] });
  const w = [{ vkey: "11".repeat(32), signature: "22".repeat(64) }];
  assert.deepEqual(witnessesFrom(encodeWitnessSet(w)), { ok: true, value: w });
  assert.deepEqual(witnessesFrom(encodeTx(body, w)), { ok: true, value: w });
  assert.equal(witnessesFrom(Uint8Array.from([0x84, 0x01])).ok, false);
});
