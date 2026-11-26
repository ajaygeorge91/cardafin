// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// SqlDatabase on Postgres, through `pg`. The production database.
//
// Like adapters/lucid, this directory may import from npm; nothing in the
// offline test suite imports it. It is tested against a real, throwaway
// Postgres by `npm run test:postgres`.

import pg from "pg";

import { CardafinError } from "../../core/errors.ts";
import type { ConflictDetails, SqlDatabase, SqlExecutor, SqlRow, SqlValue } from "../../ports/database.ts";

const INT8_OID = 20;
const UNIQUE_VIOLATION = "23505";

/**
 * BIGINT comes back from pg as a string, by default, because it can exceed
 * 2^53. Ours are epoch milliseconds and counts, so numbers they are — the
 * same thing SQLite returns, which the contract tests check.
 */
const types = {
  getTypeParser: ((oid: number, format?: "text" | "binary") =>
    oid === INT8_OID ? (value: string) => Number(value) : pg.types.getTypeParser(oid, format)) as typeof pg.types.getTypeParser,
};

function mapError(error: unknown): unknown {
  const e = error as { code?: string; table?: string; detail?: string };
  if (e?.code === UNIQUE_VIOLATION) {
    // detail: "Key (account_id, kind)=(…) already exists."
    const columns = (/Key \(([^)]*)\)=/.exec(e.detail ?? "")?.[1] ?? "")
      .split(",")
      .map((c) => c.trim())
      .filter(Boolean);
    const details: ConflictDetails = { table: e.table ?? "", columns };
    return new CardafinError("CONFLICT", "that value is already taken", details);
  }
  return error;
}

async function run<Row extends SqlRow>(
  client: pg.Pool | pg.PoolClient,
  sql: string,
  params: readonly SqlValue[],
): Promise<Row[]> {
  try {
    const result = await client.query(sql, [...params]);
    return (result.rows ?? []) as Row[];
  } catch (error) {
    throw mapError(error);
  }
}

export class PostgresDatabase implements SqlDatabase {
  readonly dialect = "postgres" as const;
  readonly #pool: pg.Pool;

  constructor(config: string | pg.PoolConfig) {
    const base = typeof config === "string" ? { connectionString: config } : config;
    this.#pool = new pg.Pool({ ...base, types });
  }

  async query<Row extends SqlRow = SqlRow>(sql: string, params: readonly SqlValue[] = []): Promise<Row[]> {
    return run<Row>(this.#pool, sql, params);
  }

  async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    const client = await this.#pool.connect();
    const tx: SqlExecutor = {
      query: <Row extends SqlRow = SqlRow>(sql: string, params: readonly SqlValue[] = []) => run<Row>(client, sql, params),
    };
    try {
      await client.query("BEGIN");
      const result = await fn(tx);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.#pool.end();
  }
}
