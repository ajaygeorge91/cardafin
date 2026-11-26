// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// SQL, as a port. Postgres in production, SQLite in tests and the dev
// console — so modules write SQL in the subset both speak:
//
//   * parameters as $1, $2, … (the SQLite adapter rewrites them);
//   * TEXT for strings and ids, BIGINT for integers and timestamps (epoch
//     milliseconds), no booleans, no SERIAL/AUTOINCREMENT, no JSON columns;
//   * INSERT … ON CONFLICT, and RETURNING, both of which both support.
//
// A unique-constraint violation comes back as a CardafinError with code
// CONFLICT and `details: { table, columns }`, the same from either adapter,
// so a module can say "that username is taken" without knowing which
// database said it. The same contract tests run against both adapters
// (src/adapters/sql/contract.ts).

export type SqlValue = string | number | null;

export type SqlRow = Record<string, SqlValue>;

export interface SqlExecutor {
  /** Run one statement. Rows for a SELECT or a RETURNING; [] otherwise. */
  query<Row extends SqlRow = SqlRow>(sql: string, params?: readonly SqlValue[]): Promise<Row[]>;
}

export interface SqlDatabase extends SqlExecutor {
  readonly dialect: "sqlite" | "postgres";
  /**
   * Run `fn` in one transaction: committed if it resolves, rolled back if it
   * throws. Queries inside must go through `tx`, not the database.
   */
  transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** The details of a CONFLICT error: which unique key was hit. */
export type ConflictDetails = { table: string; columns: string[] };

/**
 * One schema step, applied once, in order, by id, in one transaction.
 * Ids are "<module>/<NNN>-<what>". One statement per entry.
 */
export type Migration = {
  readonly id: string;
  readonly statements: readonly string[];
};
