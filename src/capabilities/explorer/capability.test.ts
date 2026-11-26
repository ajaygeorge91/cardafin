// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The explorer's routes over the seeded test network: public, bounded,
// 404 for what is not there, 503 where no explorer is wired.

import test from "node:test";
import assert from "node:assert/strict";

import { seededTestnet, testWalletAccount, IVN } from "../../adapters/testnet/scenario.ts";
import { CardafinError } from "../../core/errors.ts";
import { createLogger } from "../../services/logger.ts";
import { fixedClock } from "../../services/clock.ts";
import type { CapabilityContext, CapabilityRoute } from "../types.ts";
import { explorerRoutes } from "./capability.ts";

const NOW = Date.UTC(2026, 10, 20, 15, 30);
const net = seededTestnet({ now: () => NOW });
const base = { network: "Preview" as const, log: createLogger({ secrets: [], sink: () => {} }), clock: fixedClock(NOW) };
const ctx: CapabilityContext = {
  ...base,
  chain: { accounts: net, stake: net, assets: net, explorer: net },
};
const routes = explorerRoutes(ctx);

async function get(path: string, params: Record<string, string> = {}, list: CapabilityRoute[] = routes) {
  const route = list.find((r) => r.path === path);
  assert.ok(route, path);
  try {
    return await route.handler({ body: {}, query: new URLSearchParams(params), client: { ip: "127.0.0.1", userAgent: "test" } });
  } catch (e) {
    if (e instanceof CardafinError) return { status: e.code === "NOT_CONFIGURED" ? 503 : 400, body: { error: { code: e.code } } };
    throw e;
  }
}

test("every explorer route is public: an explorer shows the chain to anyone", () => {
  assert.ok(routes.length >= 9);
  for (const r of routes) assert.equal(r.access, "public", r.path);
  for (const r of routes) assert.equal(r.method, "GET", r.path);
});

test("summary, latest, a transaction", async () => {
  const summary = await get("/explorer/summary");
  assert.equal((summary.body as { epoch: number }).epoch, 500);
  const latest = (await get("/explorer/txs", { limit: "5" })).body as { txs: { hash: string }[]; total: number };
  assert.equal(latest.txs.length, 5);
  assert.ok(latest.total > 50);
  const older = (await get("/explorer/txs", { limit: "5", offset: "5" })).body as { txs: { hash: string }[] };
  assert.notEqual(older.txs[0]!.hash, latest.txs[0]!.hash);
  const tx = await get("/explorer/tx", { hash: latest.txs[0]!.hash });
  assert.equal(tx.status, 200);
  assert.equal((await get("/explorer/tx", { hash: "ab".repeat(32) })).status, 404);
  assert.equal((await get("/explorer/tx", { hash: "nope" })).status, 400);
  assert.equal((await get("/explorer/txs", { limit: "5000" })).status, 400, "lists are bounded");
});

test("address, stake account, asset, pool, search", async () => {
  const grace = testWalletAccount("grace", 0);
  assert.equal((await get("/explorer/address", { address: grace.address("base", "external", 0).address })).status, 200);
  assert.equal((await get("/explorer/address", { address: "addr_test1nonsense" })).status, 404);
  assert.equal((await get("/explorer/stake", { address: grace.rewardAddress })).status, 200);
  const asset = (await get("/explorer/asset", { id: IVN.unit })).body as { ticker: string };
  assert.equal(asset.ticker, "IVN");
  assert.equal((await get("/explorer/pool", { id: "gold" })).status, 200);
  assert.equal((await get("/explorer/pool", { id: "pool1none" })).status, 404);
  const hits = (await get("/explorer/search", { q: "grace" })).body as { hits: { kind: string }[] };
  assert.equal(hits.hits[0]!.kind, "stake");
  const assets = (await get("/explorer/assets")).body as { assets: unknown[] };
  assert.ok(assets.assets.length >= 28);
});

test("without an explorer wired, the routes say so (503), not crash", async () => {
  const bare = explorerRoutes(base);
  assert.equal((await get("/explorer/summary", {}, bare)).status, 503);
});
