// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The tracked-addresses list: its filters and its exports.

import assert from 'node:assert/strict';
import test from 'node:test';

const { csvCell, exactAda, filterRows, toCsv, CSV_COLUMNS } = await import('./tracked.mjs');

const ROWS = [
  { walletId: 'w1', walletName: 'Frank', accountIndex: 0, rewardAddress: 'stake_test1f', kind: 'stake', path: "m/1852'/1815'/0'/2/0", address: 'stake_test1f', status: 'registered', where: 'tracked', lovelace: '0', rewardsLovelace: '7770000', tokens: 0, nfts: 0 },
  { walletId: 'w1', walletName: 'Frank', accountIndex: 0, rewardAddress: 'stake_test1f', kind: 'receive', path: "m/1852'/1815'/0'/0/0", address: 'addr_test1a', status: 'used', where: 'tracked', lovelace: '5000000', rewardsLovelace: '0', tokens: 0, nfts: 0 },
  { walletId: 'w1', walletName: 'Frank', accountIndex: 0, rewardAddress: 'stake_test1f', kind: 'receive', path: "m/1852'/1815'/0'/0/1", address: 'addr_test1b', status: 'unused', where: 'tracked', lovelace: '0', rewardsLovelace: '0', tokens: 0, nfts: 0 },
  { walletId: 'w1', walletName: 'Frank', accountIndex: 0, rewardAddress: 'stake_test1f', kind: 'change', path: "m/1852'/1815'/0'/1/75", address: 'addr_test1c', status: 'used', where: 'found', lovelace: '75000000', rewardsLovelace: '0', tokens: 0, nfts: 0 },
  { walletId: 'w2', walletName: '=HYPERLINK("x")', accountIndex: null, rewardAddress: 'stake_test1c', kind: 'enterprise-change', path: "m/1852'/1815'/0'/1/4", address: 'addr_test1v', status: 'used-empty', where: 'tracked', lovelace: '0', rewardsLovelace: '0', tokens: 1, nfts: 0 },
];

test('ADA is exact: six decimals from lovelace, no floating point', () => {
  assert.equal(exactAda('1520500000'), '1520.500000');
  assert.equal(exactAda(1n), '0.000001');
  assert.equal(exactAda('45000000000000000'), '45000000000.000000');
});

test('CSV cells: quoted when needed, and never a formula a spreadsheet would run', () => {
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('=1+1'), "'=1+1");
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvCell('-12.5'), '-12.5', 'a negative number stays a number');
  assert.equal(csvCell(null), '');
});

test('the CSV has one header and one line per row, with exact amounts and paths', () => {
  const csv = toCsv(ROWS);
  const lines = csv.trimEnd().split('\r\n');
  assert.equal(lines[0], CSV_COLUMNS.join(','));
  assert.equal(lines.length, ROWS.length + 1);
  assert.equal(lines[2], "Frank,0,receive,m/1852'/1815'/0'/0/0,addr_test1a,used,tracked,5.000000,5000000,0.000000,0,0,stake_test1f");
  assert.match(lines[1], /,7\.770000,/, 'rewards on the stake row');
  assert.match(lines[5], /^"'=HYPERLINK\(""x""\)",,enterprise-change,/);
});

test('filters: used, funded, enterprise, change, stake, found — and by wallet', () => {
  const kinds = (filter, wallet) => filterRows(ROWS, { filter, wallet }).map((r) => r.address);
  assert.deepEqual(kinds('used'), ['addr_test1a', 'addr_test1c', 'addr_test1v']);
  assert.deepEqual(kinds('funded'), ['stake_test1f', 'addr_test1a', 'addr_test1c', 'addr_test1v']);
  assert.deepEqual(kinds('enterprise'), ['addr_test1v']);
  assert.deepEqual(kinds('change'), ['addr_test1c', 'addr_test1v']);
  assert.deepEqual(kinds('stake'), ['stake_test1f']);
  assert.deepEqual(kinds('found'), ['addr_test1c']);
  assert.deepEqual(kinds('all', 'w2'), ['addr_test1v']);
  assert.equal(filterRows(ROWS).length, ROWS.length);
});
