// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import assert from 'node:assert/strict';
import test from 'node:test';

import { Declined, createApprovals } from '../lib/approvals.js';
import { fail } from '../lib/storage.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

function setup() {
  const opened = [];
  const closed = [];
  let n = 0;
  const approvals = createApprovals({
    openWindow: async (id) => {
      opened.push(id);
      return 500 + opened.length;
    },
    closeWindow: async (w) => closed.push(w),
    newId: () => `r${++n}`,
  });
  return { approvals, opened, closed };
}

const fields = { origin: 'https://a.example', kind: 'signData', network: 'preview', account: { walletId: 'w', index: 0, name: 'A' }, summary: { text: 'hi' } };

test('approve: onApprove gets the password, its result resolves the request, the window closes', async () => {
  const { approvals, opened, closed } = setup();
  const p = approvals.request(fields, async (password) => `signed with ${password.length}`);
  await tick();
  assert.deepEqual(opened, ['r1']);
  assert.deepEqual(approvals.current('r1'), { id: 'r1', ...fields });
  assert.deepEqual(await approvals.resolve('r1', { approve: true, password: 'pw' }), {});
  assert.equal(await p, 'signed with 2');
  assert.deepEqual(closed, [501]);
  assert.throws(() => approvals.current('r1'), { code: 'NOT_FOUND' });
});

test('reject: Declined; a wrong password keeps the request open for another try', async () => {
  const { approvals } = setup();
  const p = approvals.request(fields, async (password) => {
    if (password !== 'right') throw fail('BAD_PASSWORD', 'no');
    return 'ok';
  });
  await tick();
  await assert.rejects(approvals.resolve('r1', { approve: true, password: 'wrong' }), { code: 'BAD_PASSWORD' });
  assert.equal(approvals.current('r1').id, 'r1');
  await approvals.resolve('r1', { approve: false });
  await assert.rejects(p, (e) => e instanceof Declined);
});

test('closing the window is a reject', async () => {
  const { approvals } = setup();
  const p = approvals.request(fields, async () => 'never');
  await tick();
  approvals.windowClosed(999); // some other window
  assert.equal(approvals.pending().length, 1);
  approvals.windowClosed(501);
  await assert.rejects(p, { declined: true });
  assert.equal(approvals.pending().length, 0);
});

test('a queue: one window at a time, the next opens when the first is settled', async () => {
  const { approvals, opened } = setup();
  const a = approvals.request(fields, async () => 'a');
  const b = approvals.request({ ...fields, kind: 'connect' }, async () => 'b');
  await tick();
  assert.deepEqual(opened, ['r1']);
  await approvals.resolve('r1', { approve: true, password: 'x' });
  await tick();
  assert.deepEqual(opened, ['r1', 'r2']);
  await approvals.resolve('r2', { approve: true });
  assert.deepEqual([await a, await b], ['a', 'b']);
});

test('the request shown never carries the approve callback', async () => {
  const { approvals } = setup();
  approvals.request(fields, async () => 'x').catch(() => {});
  await tick();
  assert.equal(JSON.stringify(approvals.current('r1')).includes('onApprove'), false);
  approvals.rejectAll();
});
