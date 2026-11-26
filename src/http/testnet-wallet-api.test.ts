// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The dev console's wallet routes: what the Cardafin Wallet's `dev` provider
// reads and submits through, and the CORS that lets an extension call them
// (and nothing else).

import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { generateKeyPairSync, sign as edSign } from "node:crypto";

import { encodeBaseAddress, encodeRewardAddress } from "../core/address.ts";
import { bytesToHex, hexToBytes } from "../core/assets.ts";
import { blake2b224 } from "../core/blake2b.ts";
import { encodeTx, poolKeyHashOf } from "../core/tx.ts";
import { buildTx } from "../core/tx-build.ts";
import { POOLS } from "../adapters/testnet/scenario.ts";
import { Testnet } from "../adapters/testnet/testnet.ts";
import { createDevHandler } from "./dev-server.ts";

const EXT = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

function key() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = new Uint8Array(publicKey.export({ format: "der", type: "spki" }).subarray(-32));
  return { vkey: bytesToHex(raw), hash: bytesToHex(blake2b224(raw)), sign: (m: Uint8Array) => bytesToHex(edSign(null, m, privateKey)) };
}

async function withConsole(fn: (base: string, net: Testnet) => Promise<void>) {
  const net = new Testnet("Preview");
  for (const p of POOLS) net.addPool(p);
  const handler = createDevHandler("Preview", { testnet: net, logSink: () => {} });
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, net);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

const post = (url: string, body: unknown, origin?: string) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json", ...(origin ? { origin } : {}) }, body: JSON.stringify(body) });

test("tip, params, utxos, account, txs and submit: register, delegate and pay through the routes", async () => {
  await withConsole(async (base, net) => {
    const pay = key();
    const stake = key();
    const address = encodeBaseAddress(0, pay.hash, stake.hash);
    const reward = encodeRewardAddress(0, stake.hash);
    assert.ok(address.ok && reward.ok);
    net.fund(address.value, { lovelace: 30_000_000n });

    const tip = await json(fetch(`${base}/testnet/api/tip`));
    assert.ok(tip.slot > 0 && tip.epoch >= 500);
    const params = await json(fetch(`${base}/testnet/api/params`));
    assert.equal(params.minFeeA, 44);
    assert.equal(params.keyDeposit, 2_000_000);
    assert.equal(params.poolDeposit, 500_000_000);

    const { utxos } = await json(post(`${base}/testnet/api/utxos`, { addresses: [address.value] }));
    assert.equal(utxos.length, 1);
    assert.equal(utxos[0].assets.lovelace, "30000000");

    const coins = utxos.map((u: { txHash: string; outputIndex: number; address: string; assets: Record<string, string> }) => ({ ...u, assets: Object.fromEntries(Object.entries(u.assets).map(([k, v]) => [k, BigInt(v)])) }));
    const cred = { kind: "key" as const, hash: stake.hash };
    const built = buildTx({ utxos: coins, outputs: [], changeAddress: address.value, certificates: [{ type: "stakeRegistration", credential: cred, deposit: BigInt(params.keyDeposit) }, { type: "stakeDelegation", credential: cred, poolKeyHash: poolKeyHashOf(POOLS[0]!.poolId) }] });
    assert.ok(built.ok);
    const m = hexToBytes(built.value.hash);
    const cbor = bytesToHex(encodeTx(built.value.bodyBytes, [{ vkey: pay.vkey, signature: pay.sign(m) }, { vkey: stake.vkey, signature: stake.sign(m) }]));
    const submitted = await post(`${base}/testnet/api/submit`, { cbor });
    assert.equal(submitted.status, 200);
    assert.equal((await json(submitted)).hash, built.value.hash);

    const again = await post(`${base}/testnet/api/submit`, { cbor });
    assert.equal(again.status, 400);
    assert.match((await json(again)).error.message, /refused/);

    const account = await json(fetch(`${base}/testnet/api/account?stake=${reward.value}`));
    assert.equal(account.registered, true);
    assert.equal(account.poolId, POOLS[0]!.poolId);
    assert.equal(account.rewards, "0");
    assert.deepEqual(account.addresses, [address.value]);
    assert.equal(BigInt(account.controlled), 30_000_000n - 2_000_000n - built.value.fee);

    const { txs } = await json(post(`${base}/testnet/api/txs`, { addresses: [address.value], limit: 10 }));
    assert.equal(txs.length, 2);
    assert.equal(txs[0].hash, built.value.hash);
    assert.deepEqual(txs[0].certs.map((c: { type: string }) => c.type), ["registration", "delegation"]);
    const older = await json(post(`${base}/testnet/api/txs`, { addresses: [address.value], before: txs[0].at }));
    assert.equal(older.txs.length, 1);
  });
});

test("bad input is a 400 with a reason", async () => {
  await withConsole(async (base) => {
    const notHex = await post(`${base}/testnet/api/submit`, { cbor: "zz" });
    assert.equal(notHex.status, 400);
    const junk = await post(`${base}/testnet/api/submit`, { cbor: "84a0" });
    assert.equal(junk.status, 400);
    assert.match((await json(junk)).error.message, /malformed/);
    const noStake = await fetch(`${base}/testnet/api/account?stake=nope`);
    assert.equal(noStake.status, 400);
  });
});

test("CORS: the wallet routes and the explorer answer an extension's origin; the harness and other origins do not", async () => {
  await withConsole(async (base) => {
    const pre = await fetch(`${base}/testnet/api/submit`, { method: "OPTIONS", headers: { origin: EXT, "access-control-request-method": "POST" } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("access-control-allow-origin"), EXT);
    assert.match(pre.headers.get("access-control-allow-methods") ?? "", /POST/);
    const tip = await fetch(`${base}/testnet/api/tip`, { headers: { origin: EXT } });
    assert.equal(tip.headers.get("access-control-allow-origin"), EXT);
    const pools = await fetch(`${base}/v1/explorer/pools`, { headers: { origin: EXT } });
    assert.equal(pools.status, 200);
    assert.equal(pools.headers.get("access-control-allow-origin"), EXT);
    const site = await fetch(`${base}/testnet/api/tip`, { headers: { origin: "https://evil.example" } });
    assert.equal(site.headers.get("access-control-allow-origin"), null);
    const harness = await post(`${base}/testnet/api/epoch`, {}, EXT);
    assert.equal(harness.headers.get("access-control-allow-origin"), null);
  });
});
