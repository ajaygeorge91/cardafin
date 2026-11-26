// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// explorer: the chain, as a block explorer shows it — transactions,
// addresses, stake accounts, assets and pools. Public chain data only:
// nothing here knows about profiles, and no route needs a session.
// See README.md.

import { CardafinError } from "../../core/errors.ts";
import type { ChainExplorer } from "../../ports/explorer.ts";
import type { CapabilityContext, CapabilityModule, CapabilityResult, CapabilityRoute } from "../types.ts";

/** The most rows a list answers with. */
export const EXPLORER_LIMIT = 200;

function limitOf(query: URLSearchParams, fallback: number): number {
  const raw = query.get("limit");
  if (raw === null) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > EXPLORER_LIMIT) throw new CardafinError("INVALID_REQUEST", `limit is a whole number 1 … ${EXPLORER_LIMIT}`, { field: "limit" });
  return n;
}

function offsetOf(query: URLSearchParams): number {
  const raw = query.get("offset");
  if (raw === null) return 0;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 1_000_000) throw new CardafinError("INVALID_REQUEST", "offset is a whole number ≥ 0", { field: "offset" });
  return n;
}

function param(query: URLSearchParams, name: string): string {
  const v = (query.get(name) ?? "").trim();
  if (v === "" || v.length > 200) throw new CardafinError("INVALID_REQUEST", `pass ?${name}=`, { field: name });
  return v;
}

function found(value: unknown, what: string): CapabilityResult {
  if (value === null || value === undefined) return { status: 404, body: { error: { code: "NOT_FOUND", message: `no such ${what} on this network` } } };
  return { status: 200, body: value };
}

export function explorerRoutes(ctx: CapabilityContext): CapabilityRoute[] {
  const explorer = (): ChainExplorer => {
    const e = ctx.chain?.explorer;
    if (!e) throw new CardafinError("NOT_CONFIGURED", "this server has no chain indexer to explore");
    return e;
  };
  return [
    { method: "GET", path: "/explorer/summary", access: "public", handler: async () => ({ status: 200, body: await explorer().chainSummary() }) },
    {
      method: "GET",
      path: "/explorer/txs",
      access: "public",
      handler: async ({ query }) => ({ status: 200, body: await explorer().latestTxs(limitOf(query, 20), offsetOf(query)) }),
    },
    {
      method: "GET",
      path: "/explorer/tx",
      access: "public",
      handler: async ({ query }) => {
        const hash = param(query, "hash").toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(hash)) throw new CardafinError("INVALID_REQUEST", "a transaction id is 64 hex characters", { field: "hash" });
        return found(await explorer().txDetail(hash), "transaction");
      },
    },
    {
      method: "GET",
      path: "/explorer/address",
      access: "public",
      handler: async ({ query }) => found(await explorer().addressDetail(param(query, "address"), limitOf(query, 50)), "address"),
    },
    {
      method: "GET",
      path: "/explorer/stake",
      access: "public",
      handler: async ({ query }) => found(await explorer().stakeDetail(param(query, "address"), limitOf(query, 50)), "stake account"),
    },
    {
      method: "GET",
      path: "/explorer/asset",
      access: "public",
      handler: async ({ query }) => found(await explorer().assetDetail(param(query, "id"), limitOf(query, 50)), "asset"),
    },
    { method: "GET", path: "/explorer/assets", access: "public", handler: async () => ({ status: 200, body: { assets: await explorer().assetList() } }) },
    { method: "GET", path: "/explorer/pools", access: "public", handler: async () => ({ status: 200, body: { pools: await explorer().poolList() } }) },
    {
      method: "GET",
      path: "/explorer/pool",
      access: "public",
      handler: async ({ query }) => {
        const id = param(query, "id").toLowerCase();
        return found((await explorer().poolList()).find((p) => p.poolId === id || p.ticker.toLowerCase() === id), "pool");
      },
    },
    {
      method: "GET",
      path: "/explorer/search",
      access: "public",
      handler: async ({ query }) => {
        const q = (query.get("q") ?? "").trim();
        if (q.length > 200) throw new CardafinError("INVALID_REQUEST", "that is too long to be anything on chain", { field: "q" });
        return { status: 200, body: { hits: await explorer().search(q) } };
      },
    },
  ];
}

export const explorerCapability: CapabilityModule = {
  name: "explorer",
  summary: "A block explorer: transactions, addresses, stake accounts, assets and pools — public chain data only.",
  routes: (ctx) => explorerRoutes(ctx),
};
