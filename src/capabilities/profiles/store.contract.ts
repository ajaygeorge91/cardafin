// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The profile store, as a contract: SQLite (store.test.ts) and Postgres
// (src/adapters/postgres/stores.pg-test.ts).

import test from "node:test";
import assert from "node:assert/strict";

import type { SqlDatabase } from "../../ports/database.ts";
import { migrate } from "../../services/migrations.ts";
import { PROFILES_MIGRATIONS } from "./migrations.ts";
import { SqlProfileStore } from "./store.ts";

export function profileStoreContract(label: string, open: () => Promise<SqlDatabase>): void {
  const it = (name: string, fn: (store: SqlProfileStore) => Promise<void>) =>
    test(`${label}: ${name}`, async () => {
      const db = await open();
      try {
        await migrate(db, PROFILES_MIGRATIONS);
        await fn(new SqlProfileStore(db));
      } finally {
        await db.close();
      }
    });

  it("a username is claimed once, and found by name", async (store) => {
    const claimed = await store.claimUsername("acct_1", "ajay_george", 100);
    assert.ok(claimed.ok);
    assert.deepEqual(claimed.value, { accountId: "acct_1", username: "ajay_george", displayName: null, createdAt: 100, updatedAt: 100 });
    assert.equal((await store.byUsername("ajay_george"))?.accountId, "acct_1");
    const again = await store.claimUsername("acct_1", "another_name", 200);
    assert.equal(again.ok ? "" : (again.error.details as { reason: string }).reason, "already-set");
    assert.equal((await store.get("acct_1"))?.username, "ajay_george");
  });

  it("a taken username is refused, however the other profile got it", async (store) => {
    await store.claimUsername("acct_1", "ajay_george", 1);
    await store.setDisplayName("acct_2", "Bob", 2); // acct_2 has a row, but no name yet
    const taken = await store.claimUsername("acct_2", "ajay_george", 3);
    assert.equal(taken.ok ? "" : (taken.error.details as { reason: string }).reason, "taken");
    const fresh = await store.claimUsername("acct_3", "ajay_george", 3);
    assert.equal(fresh.ok ? "" : (fresh.error.details as { reason: string }).reason, "taken");
  });

  it("two claims of one name at once: exactly one wins", async (store) => {
    const results = await Promise.all([
      store.claimUsername("acct_1", "same_name_here", 1),
      store.claimUsername("acct_2", "same_name_here", 1),
    ]);
    assert.equal(results.filter((r) => r.ok).length, 1);
  });

  it("display name set, changed and cleared; it never touches the username", async (store) => {
    await store.claimUsername("acct_1", "ajay_george", 1);
    assert.equal((await store.setDisplayName("acct_1", "Ajay", 2)).displayName, "Ajay");
    const cleared = await store.setDisplayName("acct_1", null, 3);
    assert.deepEqual(cleared, { accountId: "acct_1", username: "ajay_george", displayName: null, createdAt: 1, updatedAt: 3 });
  });
}
