// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The SqlDatabase contract, as tests. Every adapter runs all of them:
// SQLite under `npm test` (sqlite/database.test.ts), Postgres under
// `npm run test:postgres` (postgres/database.pg-test.ts).
//
// They pin down exactly the places where SQLite and Postgres differ by
// default — numbers coming back as strings, parameter binding, unique
// errors, what another connection sees mid-transaction — so a module
// tested on SQLite behaves the same on Postgres.

import test from "node:test";
import assert from "node:assert/strict";

import { isCardafinError } from "../../core/errors.ts";
import type { SqlDatabase } from "../../ports/database.ts";
import { migrate } from "../../services/migrations.ts";

export type OpenDatabase = () => Promise<SqlDatabase>;

async function withDb(open: OpenDatabase, fn: (db: SqlDatabase) => Promise<void>): Promise<void> {
  const db = await open();
  try {
    await fn(db);
  } finally {
    await db.close();
  }
}

const TABLE = "CREATE TABLE people (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, joined_at BIGINT NOT NULL, note TEXT)";

export function sqlDatabaseContract(label: string, open: OpenDatabase): void {
  test(`${label}: text, BIGINT and null come back as string, number and null`, () =>
    withDb(open, async (db) => {
      await db.query(TABLE);
      const joined = Date.parse("2026-11-20T12:00:00Z");
      await db.query("INSERT INTO people (id, email, joined_at, note) VALUES ($1, $2, $3, $4)", ["p1", "a@example.com", joined, null]);
      const rows = await db.query("SELECT id, email, joined_at, note FROM people");
      assert.deepEqual(rows, [{ id: "p1", email: "a@example.com", joined_at: joined, note: null }]);
      const [count] = await db.query<{ n: number }>("SELECT COUNT(*) AS n FROM people");
      assert.strictEqual(count?.n, 1, "COUNT is a number, not \"1\"");
    }));

  test(`${label}: $n parameters bind by number, in any order, reused`, () =>
    withDb(open, async (db) => {
      await db.query(TABLE);
      await db.query("INSERT INTO people (id, email, joined_at) VALUES ($2, $1, $3)", ["b@example.com", "p2", 5]);
      const rows = await db.query("SELECT id FROM people WHERE email = $1 AND (joined_at = $2 OR joined_at > $2)", ["b@example.com", 5]);
      assert.deepEqual(rows, [{ id: "p2" }]);
    }));

  test(`${label}: RETURNING, and ON CONFLICT DO NOTHING returning nothing`, () =>
    withDb(open, async (db) => {
      await db.query(TABLE);
      const first = await db.query("INSERT INTO people (id, email, joined_at) VALUES ($1, $2, $3) RETURNING id, joined_at", ["p1", "a@example.com", 1]);
      assert.deepEqual(first, [{ id: "p1", joined_at: 1 }]);
      const again = await db.query(
        "INSERT INTO people (id, email, joined_at) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING RETURNING id",
        ["p9", "a@example.com", 2],
      );
      assert.deepEqual(again, []);
      assert.deepEqual(await db.query("UPDATE people SET note = $1 WHERE id = $2", ["x", "p1"]), [], "no RETURNING, no rows");
    }));

  test(`${label}: a unique violation is CONFLICT naming the table and columns`, () =>
    withDb(open, async (db) => {
      await db.query(TABLE);
      await db.query("CREATE TABLE pairs (a TEXT NOT NULL, b TEXT NOT NULL, UNIQUE (a, b))");
      await db.query("INSERT INTO people (id, email, joined_at) VALUES ($1, $2, $3)", ["p1", "a@example.com", 1]);
      const conflict = async (sql: string, params: (string | number)[]) => {
        try {
          await db.query(sql, params);
        } catch (e) {
          assert.ok(isCardafinError(e), `expected a CardafinError, got ${String(e)}`);
          assert.equal(e.code, "CONFLICT");
          return e.details;
        }
        assert.fail("expected a conflict");
      };
      assert.deepEqual(await conflict("INSERT INTO people (id, email, joined_at) VALUES ($1, $2, $3)", ["p2", "a@example.com", 1]), { table: "people", columns: ["email"] });
      assert.deepEqual(await conflict("INSERT INTO people (id, email, joined_at) VALUES ($1, $2, $3)", ["p1", "z@example.com", 1]), { table: "people", columns: ["id"] });
      await db.query("INSERT INTO pairs (a, b) VALUES ($1, $2)", ["x", "y"]);
      assert.deepEqual(await conflict("INSERT INTO pairs (a, b) VALUES ($1, $2)", ["x", "y"]), { table: "pairs", columns: ["a", "b"] });
    }));

  test(`${label}: text comparison is case-sensitive (so store normalised values)`, () =>
    withDb(open, async (db) => {
      await db.query(TABLE);
      await db.query("INSERT INTO people (id, email, joined_at) VALUES ($1, $2, $3)", ["p1", "a@example.com", 1]);
      assert.deepEqual(await db.query("SELECT id FROM people WHERE email = $1", ["A@EXAMPLE.COM"]), []);
    }));

  test(`${label}: a transaction commits when it resolves and rolls back when it throws`, () =>
    withDb(open, async (db) => {
      await db.query(TABLE);
      await db.transaction(async (tx) => {
        await tx.query("INSERT INTO people (id, email, joined_at) VALUES ($1, $2, $3)", ["p1", "a@example.com", 1]);
      });
      await assert.rejects(
        db.transaction(async (tx) => {
          await tx.query("INSERT INTO people (id, email, joined_at) VALUES ($1, $2, $3)", ["p2", "b@example.com", 1]);
          throw new Error("changed my mind");
        }),
        /changed my mind/,
      );
      assert.deepEqual(await db.query("SELECT id FROM people ORDER BY id"), [{ id: "p1" }]);
    }));

  test(`${label}: nobody outside a transaction sees what it had not committed`, () =>
    withDb(open, async (db) => {
      await db.query(TABLE);
      let inserted!: () => void;
      const insertedYet = new Promise<void>((resolve) => { inserted = resolve; });
      let proceed!: () => void;
      const mayFinish = new Promise<void>((resolve) => { proceed = resolve; });

      const tx = db.transaction(async (t) => {
        await t.query("INSERT INTO people (id, email, joined_at) VALUES ($1, $2, $3)", ["ghost", "g@example.com", 1]);
        inserted();
        await mayFinish;
        throw new Error("roll it back");
      });
      await insertedYet;
      const outside = db.query("SELECT id FROM people");
      proceed();
      await assert.rejects(tx, /roll it back/);
      assert.deepEqual(await outside, [], "the rolled-back row was never visible");
    }));

  test(`${label}: a CONFLICT inside a transaction rolls the whole thing back`, () =>
    withDb(open, async (db) => {
      await db.query(TABLE);
      await db.query("INSERT INTO people (id, email, joined_at) VALUES ($1, $2, $3)", ["p1", "a@example.com", 1]);
      await assert.rejects(
        db.transaction(async (tx) => {
          await tx.query("INSERT INTO people (id, email, joined_at) VALUES ($1, $2, $3)", ["p2", "b@example.com", 1]);
          await tx.query("INSERT INTO people (id, email, joined_at) VALUES ($1, $2, $3)", ["p3", "a@example.com", 1]);
        }),
        (e: unknown) => isCardafinError(e) && e.code === "CONFLICT",
      );
      assert.deepEqual(await db.query("SELECT id FROM people ORDER BY id"), [{ id: "p1" }]);
    }));

  test(`${label}: migrations apply once, in order, and a failing one leaves nothing behind`, () =>
    withDb(open, async (db) => {
      const first = [
        { id: "demo/001-people", statements: [TABLE] },
        { id: "demo/002-index", statements: ["CREATE INDEX people_joined ON people (joined_at)"] },
      ];
      assert.deepEqual(await migrate(db, first, 10), ["demo/001-people", "demo/002-index"]);
      assert.deepEqual(await migrate(db, first, 20), [], "already applied");

      const broken = [...first, { id: "demo/003-broken", statements: ["CREATE TABLE half (id TEXT)", "THIS IS NOT SQL"] }];
      await assert.rejects(migrate(db, broken, 30));
      assert.deepEqual(
        await db.query("SELECT id FROM schema_migrations ORDER BY id"),
        [{ id: "demo/001-people" }, { id: "demo/002-index" }],
      );
      await db.query("CREATE TABLE half (id TEXT)"); // would fail if the broken step had left it behind

      await assert.rejects(migrate(db, [first[0]!, first[0]!]), /declared twice/);
    }));
}
