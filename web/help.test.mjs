// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The help page's 20-address picture must tell the truth about the rule.

import assert from 'node:assert/strict';
import test from 'node:test';

test('a wallet stops after 20 unused in a row: 19 is crossed, 20 is not', async () => {
  const { stopsAt } = await import('./help.mjs');
  assert.equal(stopsAt(new Set()), 20);
  assert.equal(stopsAt(new Set([0, 20])), 41, 'a gap of 19 is crossed');
  assert.equal(stopsAt(new Set([0, 21])), 21, 'a gap of 20 ends it: #21 is never checked');
  assert.equal(stopsAt(new Set([0, 1, 2, 5, 9, 31])), 30, 'the page’s starting picture: #31 is past the stop');
});
