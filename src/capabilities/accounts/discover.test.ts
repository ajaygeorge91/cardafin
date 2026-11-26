// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// How far a chain is looked at: the tracking number, then the 20-address
// rule past it, at exactly their edges.

import test from "node:test";
import assert from "node:assert/strict";

import { GAP_LIMIT, gapScan, TRACK_MAX } from "./discover.ts";

const usedAt = (...indices: number[]) => {
  const set = new Set(indices);
  const asked: number[] = [];
  return { isUsedAt: async (i: number) => { asked.push(i); return set.has(i); }, asked };
};

test("nothing used: twenty addresses are looked at, and the scan stops", async () => {
  const { isUsedAt, asked } = usedAt();
  assert.deepEqual(await gapScan(isUsedAt), { used: [], scannedTo: 20, stopped: "track" });
  assert.equal(asked.length, GAP_LIMIT);
});

test("the tracking number is how far to look: exactly that many when nothing is used", async () => {
  for (const min of [0, 5, 50, 100]) {
    const { isUsedAt, asked } = usedAt();
    assert.deepEqual(await gapScan(isUsedAt, { min }), { used: [], scannedTo: min, stopped: "track" });
    assert.equal(asked.length, min);
  }
});

test("past the tracking number, the 20-address rule carries on from a used address near its end", async () => {
  assert.deepEqual(await gapScan(usedAt(8).isUsedAt, { min: 10 }), { used: [8], scannedTo: 29, stopped: "gap" });
  assert.deepEqual(await gapScan(usedAt(33).isUsedAt, { min: 50 }), { used: [33], scannedTo: 54, stopped: "gap" });
  assert.deepEqual(await gapScan(usedAt(3).isUsedAt, { min: 50 }), { used: [3], scannedTo: 50, stopped: "track" });
  assert.deepEqual((await gapScan(usedAt(9, 33).isUsedAt, { min: 20 })).used, [9], "Carol's 33, 23 past her 9, stays unseen at 20");
});

test("a gap of exactly 19 is crossed", async () => {
  const { isUsedAt } = usedAt(0, 20);
  const scan = await gapScan(isUsedAt);
  assert.deepEqual(scan.used, [0, 20]);
  assert.equal(scan.scannedTo, 41);
});

test("a gap of exactly 20 ends the scan: what is past it stays unseen", async () => {
  const { isUsedAt } = usedAt(0, 21);
  const scan = await gapScan(isUsedAt);
  assert.deepEqual(scan.used, [0]);
  assert.equal(scan.scannedTo, 21);
  assert.equal(scan.stopped, "gap");
});

test("a used-then-emptied address counts as used: it keeps a scan going", async () => {
  // Index 15 holds nothing now but was used: from it, 35 is only 19 away.
  const { isUsedAt } = usedAt(0, 15, 35);
  assert.deepEqual((await gapScan(isUsedAt)).used, [0, 15, 35]);
});

test("the scan never looks past the maximum, and says so", async () => {
  const { isUsedAt, asked } = usedAt(...Array.from({ length: 300 }, (_, i) => i));
  const scan = await gapScan(isUsedAt);
  assert.equal(scan.used.length, TRACK_MAX);
  assert.equal(scan.stopped, "max");
  assert.ok(Math.max(...asked) < TRACK_MAX);
  assert.equal((await gapScan(usedAt().isUsedAt, { min: 500 })).scannedTo, TRACK_MAX, "a tracking number is capped too");
});

test("checks go in batches: a scan of a 60-address chain is a handful of rounds, not sixty", async () => {
  let rounds = 0;
  let inFlight = 0;
  const isUsedAt = async (i: number) => {
    if (inFlight === 0) rounds += 1;
    inFlight += 1;
    await new Promise((r) => setImmediate(r));
    inFlight -= 1;
    return i < 60;
  };
  const scan = await gapScan(isUsedAt);
  assert.equal(scan.used.length, 60);
  assert.ok(rounds <= 6, `${rounds} rounds`);
});

test("a smaller gap limit and maximum are honoured; nonsense is refused", async () => {
  const { isUsedAt } = usedAt(0, 6);
  assert.deepEqual((await gapScan(isUsedAt, { gapLimit: 5 })).used, [0]);
  assert.deepEqual((await gapScan(isUsedAt, { gapLimit: 6 })).used, [0, 6]);
  assert.equal((await gapScan(usedAt(0, 1, 2).isUsedAt, { max: 2 })).scannedTo, 2);
  await assert.rejects(gapScan(isUsedAt, { gapLimit: 0 }), RangeError);
});
