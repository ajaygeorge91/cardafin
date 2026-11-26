// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import test from "node:test";
import assert from "node:assert/strict";

import type { AssetInfo } from "../../ports/asset-info.ts";
import type { Utxo } from "../../core/types.ts";
import { lockedByTokens, portfolioOf } from "./portfolio.ts";
import { combine } from "./service.ts";

const POLICY = "ab".repeat(28);
const BASE = "addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgs68faae";
const utxo = (i: number, assets: Utxo["assets"]): Utxo => ({ txHash: String(i).repeat(64).slice(0, 64), outputIndex: 0, address: BASE, assets });
const info: Map<string, AssetInfo> = new Map([
  [`${POLICY}54`, { unit: `${POLICY}54`, policyId: POLICY, assetNameHex: "54", name: "T", ticker: "T", decimals: 2, kind: "token", image: null, description: null }],
]);

test("ADA alone locks nothing; ADA beside tokens locks the min-ADA", () => {
  assert.equal(lockedByTokens(utxo(1, { lovelace: 5_000_000n })), 0n);
  const withToken = lockedByTokens(utxo(2, { lovelace: 5_000_000n, [`${POLICY}54`]: 100n }));
  assert.ok(withToken > 1_000_000n && withToken < 2_000_000n, String(withToken));
  assert.equal(lockedByTokens(utxo(3, { lovelace: 500_000n, [`${POLICY}54`]: 1n })), 500_000n, "never more than is there");
});

test("tokens and NFTs are told apart by metadata, or by a supply of one", () => {
  const p = portfolioOf([utxo(1, { lovelace: 3_000_000n, [`${POLICY}54`]: 250n, [`${POLICY}4e`]: 1n })], info);
  assert.equal(p.lovelace, 3_000_000n);
  assert.deepEqual(p.tokens.map((t) => [t.name, t.quantity, t.decimals]), [["T", 250n, 2]]);
  assert.deepEqual(p.nfts.map((t) => t.unit), [`${POLICY}4e`]);
  assert.deepEqual(p.policies, [{ policyId: POLICY, units: 2 }]);
  assert.equal(p.utxoCount, 1);
});

test("portfolios combine: amounts add, units merge", () => {
  const a = portfolioOf([utxo(1, { lovelace: 1n, [`${POLICY}54`]: 2n })], info);
  const b = portfolioOf([utxo(2, { lovelace: 10n, [`${POLICY}54`]: 3n })], info);
  const both = combine([a, b]);
  assert.equal(both.lovelace, 11n);
  assert.equal(both.tokens[0]?.quantity, 5n);
  assert.equal(both.utxoCount, 2);
});
