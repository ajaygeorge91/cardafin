// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// SqlDatabase on Node's built-in SQLite (`node:sqlite`, Node 22.13+): the
// test database and the dev console's, with nothing to install.
//
// node:sqlite is synchronous, which makes one thing need care: a
// transaction spans awaits, and another request's query must not run inside
// it. So while a transaction is open, every other query waits for it.

import { DatabaseSync } from "node:sqlite";

import { CardafinError } from "../../core/errors.ts";
import type { ConflictDetails, SqlDatabase, SqlExecutor, SqlRow, SqlValue } from "../../ports/database.ts";

// SQLite extended result codes for unique keys.
const SQLITE_CONSTRAINT_UNIQUE = 2067;
const SQLITE_CONSTRAINT_PRIMARYKEY = 1555;

/** $1 → ?1: SQLite's numbered parameters bind the same way Postgres's do. */
function toSqlite(sql: string): string {
  return sql.replace(/\$(\d+)/g, "?$1");
}

function conflict(message: string): CardafinError {
  // "UNIQUE constraint failed: profiles.username" or "…: t.a, t.b"
  const list = message.split(":").slice(1).join(":").trim();
  const pairs = list.split(",").map((p) => p.trim().split("."));
  const details: ConflictDetails = {
    table: pairs[0]?.[0] ?? "",
    columns: pairs.map((p) => p[1] ?? "").filter(Boolean),
  };
  return new CardafinError("CONFLICT", "that value is already taken", details);
}

function mapError(error: unknown): unknown {
  const e = error as { errcode?: number; errstr?: string; message?: string };
  if (e?.errcode === SQLITE_CONSTRAINT_UNIQUE || e?.errcode === SQLITE_CONSTRAINT_PRIMARYKEY) {
    return conflict(e.message ?? "");
  }
  return error;
}

export class SqliteDatabase implements SqlDatabase {
  readonly dialect = "sqlite" as const;
  readonly #db: DatabaseSync;
  #transaction: Promise<void> | undefined;

  /** ":memory:" (the default) for tests; a file path for the dev console. */
  constructor(path = ":memory:") {
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA foreign_keys = ON");
    if (path !== ":memory:") {
      this.#db.exec("PRAGMA journal_mode = WAL");
      this.#db.exec("PRAGMA busy_timeout = 5000");
    }
  }

  #run<Row extends SqlRow>(sql: string, params: readonly SqlValue[]): Row[] {
    try {
      const rows = this.#db.prepare(toSqlite(sql)).all(...params);
      // node:sqlite rows have a null prototype; hand back plain objects.
      return rows.map((row) => ({ ...row }) as Row);
    } catch (error) {
      throw mapError(error);
    }
  }

  async query<Row extends SqlRow = SqlRow>(sql: string, params: readonly SqlValue[] = []): Promise<Row[]> {
    while (this.#transaction) {
      await this.#transaction;
    }
    return this.#run<Row>(sql, params);
  }

  async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    while (this.#transaction) {
      await this.#transaction;
    }
    let done!: () => void;
    this.#transaction = new Promise((resolve) => {
      done = resolve;
    });
    const tx: SqlExecutor = {
      query: async <Row extends SqlRow = SqlRow>(sql: string, params: readonly SqlValue[] = []) =>
        this.#run<Row>(sql, params),
    };
    try {
      this.#db.exec("BEGIN IMMEDIATE");
      const result = await fn(tx);
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      if (this.#db.isTransaction) {
        this.#db.exec("ROLLBACK");
      }
      throw error;
    } finally {
      this.#transaction = undefined;
      done();
    }
  }

  async close(): Promise<void> {
    while (this.#transaction) {
      await this.#transaction;
    }
    this.#db.close();
  }
}
