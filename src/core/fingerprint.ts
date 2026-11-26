// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// CIP-14 asset fingerprints: asset1…, a short, checksummed name for a
// native asset, made of its policy id and asset name — what explorers and
// wallets show so people can tell two tokens called "DRIP" apart.

import { encodeBech32 } from "./address.ts";
import { hexToBytes } from "./assets.ts";
import { blake2b160 } from "./blake2b.ts";

/** bech32("asset", blake2b-160(policy id ‖ asset name)). */
export function assetFingerprint(policyIdHex: string, assetNameHex: string): string {
  const bytes = hexToBytes(policyIdHex + assetNameHex);
  const r = encodeBech32("asset", blake2b160(bytes));
  if (!r.ok) throw r.error;
  return r.value;
}

/** The same, from a unit (policy id ‖ asset name, hex). */
export function unitFingerprint(unit: string): string {
  return assetFingerprint(unit.slice(0, 56), unit.slice(56));
}
