// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What a native asset is, for showing it to a person: a name, a ticker,
// decimals, and whether it is one of a kind. On a real network this comes
// from CIP-25/CIP-68 metadata and the token registry; the test network
// knows its own.

export type AssetInfo = {
  /** policy id ‖ asset name hex. */
  unit: string;
  policyId: string;
  assetNameHex: string;
  name: string;
  ticker: string | null;
  /** How many of the integer quantity's digits are after the point. */
  decimals: number;
  kind: "token" | "nft";
  /** A data: or https: URL. */
  image: string | null;
  description: string | null;
};

export interface AssetInfoReader {
  /** Only the units it knows come back; an unknown unit is simply absent. */
  describe(units: readonly string[]): Promise<Map<string, AssetInfo>>;
}
