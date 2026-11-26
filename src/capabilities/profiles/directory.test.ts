// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import test from "node:test";
import assert from "node:assert/strict";

import { SqliteDatabase } from "../../adapters/sqlite/database.ts";
import { migrate } from "../../services/migrations.ts";
import { SqlPeopleDirectory } from "./directory.ts";
import { PROFILES_MIGRATIONS } from "./migrations.ts";
import { SqlProfileStore } from "./store.ts";

test("usernames are found by prefix, shortest first; '_' and '%' are not wildcards; no username, no entry", async () => {
  const db = new SqliteDatabase(":memory:");
  await migrate(db, PROFILES_MIGRATIONS);
  const profiles = new SqlProfileStore(db);
  for (const [id, name] of [["a1", "alice_k"], ["a2", "alice"], ["a3", "alicexyz"], ["b1", "bob_the_builder"], ["b2", "bobxthe"]] as const) {
    assert.ok((await profiles.claimUsername(id, name, 1)).ok);
  }
  await profiles.setDisplayName("a1", "Alice Kim", 2);
  await profiles.setDisplayName("z9", "No username yet", 2);
  const people = new SqlPeopleDirectory(db);
  assert.deepEqual((await people.searchUsernames("ali", 10)).map((p) => p.username), ["alice", "alice_k", "alicexyz"]);
  assert.deepEqual((await people.searchUsernames("bob_", 10)).map((p) => p.username), ["bob_the_builder"], "'_' is a character, not 'any one'");
  assert.deepEqual(await people.searchUsernames("%", 10), []);
  assert.deepEqual(await people.byUsername("ALICE_K"), { accountId: "a1", username: "alice_k", displayName: "Alice Kim" });
  assert.equal(await people.get("z9"), undefined);
  assert.equal((await people.searchUsernames("a", 2)).length, 2);
});
