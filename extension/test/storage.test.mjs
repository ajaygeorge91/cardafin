// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import assert from 'node:assert/strict';
import test from 'node:test';

import { MIGRATIONS, SCHEMA_VERSION, createStore, defaults, memoryArea, migrate } from '../lib/storage.js';

test('nothing stored reads as the version-1 defaults', async () => {
  assert.equal(SCHEMA_VERSION, 1);
  const store = createStore(memoryArea());
  assert.deepEqual(await store.read(), {
    v: 1,
    vault: null,
    active: null,
    network: 'preview',
    settings: { autoLockMinutes: 15, mainnetEnabled: false, currency: null, devServer: 'http://localhost:8787' },
    sites: {},
    addressBook: [],
    cardafin: null,
  });
});

test('missing settings are filled in; a newer schema is refused', () => {
  const m = migrate({ v: 1, network: 'preprod', settings: { autoLockMinutes: 5 } });
  assert.equal(m.network, 'preprod');
  assert.equal(m.settings.autoLockMinutes, 5);
  assert.equal(m.settings.mainnetEnabled, false);
  assert.throws(() => migrate({ v: 2 }), { code: 'INVALID' });
});

test('the migration hook runs each step up to the current version', () => {
  // Pretend an older version 0 existed, to exercise the hook.
  MIGRATIONS[0] = (s) => ({ ...s, v: 1, network: s.net });
  try {
    assert.equal(migrate({ v: 0, net: 'preprod' }).network, 'preprod');
  } finally {
    delete MIGRATIONS[0];
  }
  assert.throws(() => migrate({ v: 0 }), { code: 'INVALID' });
});

test('updates are written under `wallet` and serialised', async () => {
  const area = memoryArea();
  const store = createStore(area);
  await Promise.all([1, 2, 3].map((i) => store.update((s) => { s.addressBook.push({ id: String(i) }); })));
  assert.equal((await area.get('wallet')).wallet.addressBook.length, 3);
  assert.deepEqual(defaults().sites, {});
});
