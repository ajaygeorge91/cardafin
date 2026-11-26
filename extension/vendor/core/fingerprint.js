// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George
// generated from src/core/fingerprint.ts by scripts/vendor-core.mjs — do not edit

// CIP-14 asset fingerprints: asset1…, a short, checksummed name for a
// native asset, made of its policy id and asset name — what explorers and
// wallets show so people can tell two tokens called "DRIP" apart.

import { encodeBech32 } from "./address.js";
import { hexToBytes } from "./assets.js";
import { blake2b160 } from "./blake2b.js";

/** bech32("asset", blake2b-160(policy id ‖ asset name)). */
export function assetFingerprint(policyIdHex        , assetNameHex        )         {
  const bytes = hexToBytes(policyIdHex + assetNameHex);
  const r = encodeBech32("asset", blake2b160(bytes));
  if (!r.ok) throw r.error;
  return r.value;
}

/** The same, from a unit (policy id ‖ asset name, hex). */
export function unitFingerprint(unit        )         {
  return assetFingerprint(unit.slice(0, 56), unit.slice(56));
}
