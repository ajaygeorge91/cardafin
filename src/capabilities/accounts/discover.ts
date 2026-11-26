// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// How far to look along a chain of addresses (0, 1, 2, …).
//
// Each stake account has a tracking number per chain, 20 by default — the
// number every Cardano wallet uses — and up to TRACK_MAX. For an enterprise
// chain, which has no stake part to search by, it is how far cardafin looks:
// addresses 0 … N-1, one lookup each. And if a used one turns up, the look
// goes on past N by the 20-address rule (stop after 20 unused in a row), as
// a wallet restoring the phrase would — never past TRACK_MAX.
//
// "Used" means ever used (`AccountReader.isUsed`), not "holds something":
// an address that was used and then emptied must not end a look.
//
// Addresses are checked in parallel batches: on a real network every check
// is a request, so this is a few sequential round trips, not a hundred.

export const GAP_LIMIT = 20;
/** Tracking numbers: 20 by default — the 20-address rule — and up to TRACK_MAX per chain, per account. */
export const TRACK_DEFAULT = 20;
export const TRACK_PRESETS: readonly number[] = [20, 50, 100];
export const TRACK_MAX = 100;

export type GapScan = {
  /** Indices found used, ascending. */
  used: number[];
  /** The first index not looked at. */
  scannedTo: number;
  /** Why the look ended: the tracking number with nothing used near its end, the 20-address rule, or the maximum. */
  stopped: "track" | "gap" | "max";
};

export async function gapScan(
  isUsedAt: (index: number) => Promise<boolean>,
  opts: { gapLimit?: number; max?: number; min?: number } = {},
): Promise<GapScan> {
  const gapLimit = opts.gapLimit ?? GAP_LIMIT;
  const max = opts.max ?? TRACK_MAX;
  const min = Math.min(opts.min ?? gapLimit, max);
  if (!Number.isInteger(gapLimit) || gapLimit < 1) throw new RangeError("gapLimit must be a positive integer");
  if (!Number.isInteger(min) || min < 0) throw new RangeError("min must be a whole number");
  const used: number[] = [];
  let lastUsed = -1;
  let next = 0;
  const reach = () => Math.min(max, Math.max(min, lastUsed >= 0 ? lastUsed + gapLimit + 1 : 0));
  while (next < reach()) {
    const end = reach();
    const batch = Array.from({ length: end - next }, (_, k) => next + k);
    const results = await Promise.all(batch.map((i) => isUsedAt(i)));
    batch.forEach((i, k) => {
      if (results[k]) {
        used.push(i);
        lastUsed = i;
      }
    });
    next = end;
  }
  const stopped = lastUsed >= 0 && lastUsed + gapLimit + 1 > max ? "max" : lastUsed >= 0 && lastUsed + gapLimit + 1 > min ? "gap" : "track";
  return { used, scannedTo: next, stopped };
}
