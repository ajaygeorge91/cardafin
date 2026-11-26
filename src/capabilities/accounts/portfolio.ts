// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Folding UTxOs into what a person wants to see: how much ADA, which
// tokens (grouped by policy), which NFTs — and how much of the ADA is not
// really spendable because it must stay with the tokens (min-ADA).

import type { Assets } from "../../core/assets.ts";
import { addAssets, lovelaceOf, nativeAssetsOf } from "../../core/assets.ts";
import { estimateMinAdaForAddress } from "../../core/fees.ts";
import type { Utxo } from "../../core/types.ts";
import type { AssetInfo } from "../../ports/asset-info.ts";
import { parseAddress } from "../../core/address.ts";

export type TokenHolding = {
  unit: string;
  policyId: string;
  quantity: bigint;
  name: string;
  ticker: string | null;
  decimals: number;
  kind: "token" | "nft";
  image: string | null;
};

export type Portfolio = {
  lovelace: bigint;
  /** ADA that must stay in UTxOs carrying tokens, by the min-ADA rule. */
  lockedLovelace: bigint;
  utxoCount: number;
  tokens: TokenHolding[];
  nfts: TokenHolding[];
  /** Native assets by policy id, for grouping in a view. */
  policies: { policyId: string; units: number }[];
};

export function sumAssets(utxos: readonly Utxo[]): Assets {
  return utxos.reduce<Assets>((acc, u) => addAssets(acc, u.assets), {});
}

/**
 * The min-ADA a UTxO must keep for its native assets. A UTxO of ADA only
 * locks nothing: all of it can be spent.
 */
export function lockedByTokens(utxo: Utxo): bigint {
  if (Object.keys(nativeAssetsOf(utxo.assets)).length === 0) return 0n;
  const parsed = parseAddress(utxo.address);
  const kind = parsed.ok && parsed.value.kind === "enterprise" ? "enterprise" : "base";
  const min = estimateMinAdaForAddress(kind, utxo.assets);
  const held = lovelaceOf(utxo.assets);
  return held < min ? held : min;
}

export function portfolioOf(utxos: readonly Utxo[], info: ReadonlyMap<string, AssetInfo>): Portfolio {
  const total = sumAssets(utxos);
  const holdings: TokenHolding[] = Object.entries(nativeAssetsOf(total))
    .map(([unit, quantity]) => {
      const known = info.get(unit);
      const policyId = unit.slice(0, 56);
      return {
        unit,
        policyId,
        quantity,
        name: known?.name ?? unit.slice(56) ?? "",
        ticker: known?.ticker ?? null,
        decimals: known?.decimals ?? 0,
        // Unknown assets with a supply of one here are shown as NFTs: the best guess without metadata.
        kind: known?.kind ?? (quantity === 1n ? "nft" : "token"),
        image: known?.image ?? null,
      } satisfies TokenHolding;
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const byPolicy = new Map<string, number>();
  for (const h of holdings) byPolicy.set(h.policyId, (byPolicy.get(h.policyId) ?? 0) + 1);
  return {
    lovelace: lovelaceOf(total),
    lockedLovelace: utxos.reduce((n, u) => n + lockedByTokens(u), 0n),
    utxoCount: utxos.length,
    tokens: holdings.filter((h) => h.kind === "token"),
    nfts: holdings.filter((h) => h.kind === "nft"),
    policies: [...byPolicy].map(([policyId, units]) => ({ policyId, units })),
  };
}
