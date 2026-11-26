// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The wallet store as a contract: SQLite (store.test.ts) and Postgres
// (src/adapters/postgres/stores.pg-test.ts).

import test from "node:test";
import assert from "node:assert/strict";

import type { SqlDatabase } from "../../ports/database.ts";
import { migrate } from "../../services/migrations.ts";
import { ACCOUNTS_MIGRATIONS } from "./migrations.ts";
import { TRACK_DEFAULT } from "./discover.ts";
import { SqlWalletStore } from "./store.ts";

export function walletStoreContract(label: string, open: () => Promise<SqlDatabase>): void {
  const it = (name: string, fn: (store: SqlWalletStore) => Promise<void>) =>
    test(`${label}: ${name}`, async () => {
      const db = await open();
      try {
        await migrate(db, ACCOUNTS_MIGRATIONS);
        await fn(new SqlWalletStore(db));
      } finally {
        await db.close();
      }
    });

  it("groups belong to their owner, in creation order, and can be renamed", async (store) => {
    const a = await store.createGroup("acct_1", "Lace", 1);
    const b = await store.createGroup("acct_1", "Eternl", 2);
    await store.createGroup("acct_2", "Other", 3);
    assert.deepEqual((await store.groups("acct_1")).map((g) => g.name), ["Lace", "Eternl"]);
    assert.equal(await store.group("acct_2", a.id), undefined, "another owner's group is invisible");
    assert.equal(await store.renameGroup("acct_1", b.id, "Hardware"), true);
    assert.equal(await store.renameGroup("acct_2", b.id, "Stolen"), false);
    assert.equal((await store.group("acct_1", b.id))?.name, "Hardware");
  });

  it("a stake account starts tracking 20 of each chain, keeps its numbers when re-registered, and fills in its key later", async (store) => {
    const g = await store.createGroup("acct_1", "Lace", 1);
    const first = await store.upsertAccount({ rewardAddress: "stake_test1a", groupId: g.id, ownerId: "acct_1", accountIndex: null, accountKeyHex: null, now: 1 });
    assert.deepEqual(first.track, { external: TRACK_DEFAULT, internal: TRACK_DEFAULT, enterprise: TRACK_DEFAULT, enterpriseInternal: TRACK_DEFAULT });
    assert.deepEqual([first.status, first.source, first.keyAddedAt, first.groupedBy], ["active", "link", null, "wallet"]);
    await store.setTrack("acct_1", "stake_test1a", { external: 100, internal: 5, enterprise: 0, enterpriseInternal: 100 }, 2);
    const again = await store.upsertAccount({ rewardAddress: "stake_test1a", groupId: g.id, ownerId: "acct_1", accountIndex: 3, accountKeyHex: "ab".repeat(64), now: 3, source: "paste" });
    assert.deepEqual(again.track, { external: 100, internal: 5, enterprise: 0, enterpriseInternal: 100 });
    assert.deepEqual([again.accountIndex, again.accountKeyHex, again.source, again.keyAddedAt], [3, "ab".repeat(64), "paste", 3], "the key arrived by paste, at 3");
    const keepsKey = await store.upsertAccount({ rewardAddress: "stake_test1a", groupId: g.id, ownerId: "acct_1", accountIndex: null, accountKeyHex: null, now: 4 });
    assert.equal(keepsKey.accountKeyHex, "ab".repeat(64), "a later registration without a key does not erase it");
    assert.deepEqual([keepsKey.source, keepsKey.keyAddedAt], ["paste", 3]);
    assert.ok(await store.forgetKey("acct_1", "stake_test1a", 5));
    const forgot = await store.account("acct_1", "stake_test1a");
    assert.deepEqual([forgot?.accountKeyHex, forgot?.source, forgot?.keyAddedAt], [null, "link", null]);
  });

  it("two profiles can each watch the same stake account; neither sees or changes the other's", async (store) => {
    const g = await store.createGroup("acct_1", "Lace", 1);
    const h = await store.createGroup("acct_2", "Cold, watched", 1);
    await store.upsertAccount({ rewardAddress: "stake_test1a", groupId: g.id, ownerId: "acct_1", accountIndex: 0, accountKeyHex: null, now: 1 });
    await store.upsertAccount({ rewardAddress: "stake_test1a", groupId: h.id, ownerId: "acct_2", accountIndex: 0, accountKeyHex: "cd".repeat(64), now: 2, source: "paste" });
    assert.equal((await store.account("acct_1", "stake_test1a"))?.accountKeyHex, null);
    assert.equal((await store.account("acct_2", "stake_test1a"))?.groupId, h.id);
    assert.ok(await store.setTrack("acct_2", "stake_test1a", { external: 1, internal: 1, enterprise: 1, enterpriseInternal: 1 }, 3));
    assert.equal((await store.account("acct_1", "stake_test1a"))?.track.external, TRACK_DEFAULT);
    await store.removeAccount("acct_2", "stake_test1a");
    assert.ok(await store.account("acct_1", "stake_test1a"), "removing one profile's row leaves the other's");
  });

  it("available accounts become active, never the other way round by registering", async (store) => {
    const g = await store.createGroup("acct_1", "Eternl", 1);
    const a = await store.upsertAccount({ rewardAddress: "stake_test1b", groupId: g.id, ownerId: "acct_1", accountIndex: 2, accountKeyHex: "ef".repeat(64), now: 1, status: "available", sourceWallet: "Eternl" });
    assert.deepEqual([a.status, a.source, a.sourceWallet], ["available", "connect", "Eternl"]);
    const still = await store.upsertAccount({ rewardAddress: "stake_test1b", groupId: g.id, ownerId: "acct_1", accountIndex: 2, accountKeyHex: null, now: 2, status: "available" });
    assert.equal(still.status, "available");
    const on = await store.upsertAccount({ rewardAddress: "stake_test1b", groupId: g.id, ownerId: "acct_1", accountIndex: 2, accountKeyHex: null, now: 3 });
    assert.equal(on.status, "active");
    await store.upsertAccount({ rewardAddress: "stake_test1b", groupId: g.id, ownerId: "acct_1", accountIndex: 2, accountKeyHex: null, now: 4, status: "available" });
    assert.equal((await store.account("acct_1", "stake_test1b"))?.status, "active");
  });

  it("registering again never moves an account to another wallet", async (store) => {
    const g = await store.createGroup("acct_1", "Phone", 1);
    const h = await store.createGroup("acct_1", "Cold", 2, "hardware");
    assert.equal(h.kind, "hardware");
    await store.upsertAccount({ rewardAddress: "stake_test1a", groupId: g.id, ownerId: "acct_1", accountIndex: 0, accountKeyHex: null, now: 1 });
    const again = await store.upsertAccount({ rewardAddress: "stake_test1a", groupId: h.id, ownerId: "acct_1", accountIndex: 0, accountKeyHex: null, now: 4 });
    assert.equal(again.groupId, g.id);
  });

  it("wallet kinds: presets, or your own label; null clears", async (store) => {
    const g = await store.createGroup("acct_1", "Lace", 1);
    assert.ok(await store.setKind("acct_1", g.id, "custom", "Savings jar"));
    assert.deepEqual([(await store.group("acct_1", g.id))?.kind, (await store.group("acct_1", g.id))?.kindLabel], ["custom", "Savings jar"]);
    assert.ok(await store.setKind("acct_1", g.id, "phone", "ignored"));
    assert.deepEqual([(await store.group("acct_1", g.id))?.kind, (await store.group("acct_1", g.id))?.kindLabel], ["phone", null]);
    assert.equal(await store.setKind("acct_2", g.id, null, null), false);
    assert.equal((await store.group("acct_1", g.id))?.advanced, false, "simple by default");
    assert.ok(await store.setAdvanced("acct_1", g.id, true));
    assert.equal((await store.group("acct_1", g.id))?.advanced, true);
    assert.equal(await store.setAdvanced("acct_2", g.id, false), false);
  });

  it("removing the last stake account of a group removes the group; empty groups can be swept", async (store) => {
    const g = await store.createGroup("acct_1", "Lace", 1);
    const empty = await store.createGroup("acct_1", "Nothing", 1);
    await store.upsertAccount({ rewardAddress: "stake_test1a", groupId: g.id, ownerId: "acct_1", accountIndex: 0, accountKeyHex: null, now: 1 });
    await store.upsertAccount({ rewardAddress: "stake_test1b", groupId: g.id, ownerId: "acct_1", accountIndex: 1, accountKeyHex: null, now: 1 });
    const other = await store.createGroup("acct_2", "Someone else's", 1);
    await store.upsertAccount({ rewardAddress: "stake_test1a", groupId: other.id, ownerId: "acct_2", accountIndex: 0, accountKeyHex: null, now: 1 });
    assert.equal(await store.dropEmptyGroups("acct_1"), 1);
    assert.equal(await store.group("acct_1", empty.id), undefined);
    await store.removeAccount("acct_1", "stake_test1a");
    assert.ok(await store.group("acct_1", g.id), "one account left, the group stays");
    await store.removeAccount("acct_1", "stake_test1b");
    assert.equal(await store.group("acct_1", g.id), undefined);
  });

  test(`${label}: a database from before tracking numbers keeps its wallets, keys and numbers`, async () => {
    const db = await open();
    try {
      await migrate(db, ACCOUNTS_MIGRATIONS.slice(0, 1));
      await db.query("INSERT INTO wallet_groups (id, owner_id, name, created_at) VALUES ('wal_1', 'acct_1', 'Frank', 1)");
      await db.query(
        `INSERT INTO stake_accounts (reward_address, group_id, owner_id, account_index, account_key, show_external, show_internal, show_enterprise, created_at, updated_at)
         VALUES ('stake_test1a', 'wal_1', 'acct_1', 0, $1, 100, 20, 5, 1, 2), ('stake_test1b', 'wal_1', 'acct_1', NULL, NULL, 20, 20, 20, 1, 1)`,
        ["ab".repeat(64)],
      );
      await migrate(db, ACCOUNTS_MIGRATIONS);
      const store = new SqlWalletStore(db);
      const a = await store.account("acct_1", "stake_test1a");
      const b = await store.account("acct_1", "stake_test1b");
      assert.deepEqual(a?.track, { external: 100, internal: 20, enterprise: 5, enterpriseInternal: TRACK_DEFAULT });
      assert.deepEqual([a?.source, a?.keyAddedAt, a?.status, a?.groupedBy], ["connect", 2, "active", "wallet"]);
      assert.deepEqual([b?.source, b?.accountKeyHex], ["link", null]);
      assert.deepEqual([(await store.group("acct_1", "wal_1"))?.name, (await store.group("acct_1", "wal_1"))?.kind], ["Frank", null]);
    } finally {
      await db.close();
    }
  });
}
