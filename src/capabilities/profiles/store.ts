// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Profiles in SQL. Usernames are unique in the database itself, so two
// people claiming one name at the same instant cannot both get it.

import { fail, isCardafinError } from "../../core/errors.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import type { SqlDatabase } from "../../ports/database.ts";

export type ProfileRecord = {
  accountId: string;
  username: string | null;
  displayName: string | null;
  createdAt: number;
  updatedAt: number;
};

type Row = { account_id: string; username: string | null; display_name: string | null; created_at: number; updated_at: number };

const toRecord = (r: Row): ProfileRecord => ({
  accountId: r.account_id,
  username: r.username,
  displayName: r.display_name,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export class SqlProfileStore {
  readonly #db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  async get(accountId: string): Promise<ProfileRecord | undefined> {
    const [row] = await this.#db.query<Row>("SELECT * FROM profiles WHERE account_id = $1", [accountId]);
    return row ? toRecord(row) : undefined;
  }

  async byUsername(username: string): Promise<ProfileRecord | undefined> {
    const [row] = await this.#db.query<Row>("SELECT * FROM profiles WHERE username = $1", [username]);
    return row ? toRecord(row) : undefined;
  }

  /**
   * Claim a username for an account that has none. Refused if the name is
   * taken (CONFLICT, reason "taken") or the account already has one
   * (CONFLICT, reason "already-set").
   */
  async claimUsername(accountId: string, username: string, now: number): Promise<Result<ProfileRecord>> {
    try {
      const rows = await this.#db.query<Row>(
        `INSERT INTO profiles (account_id, username, created_at, updated_at) VALUES ($1, $2, $3, $3)
         ON CONFLICT (account_id) DO UPDATE SET username = excluded.username, updated_at = excluded.updated_at
         WHERE profiles.username IS NULL
         RETURNING *`,
        [accountId, username, now],
      );
      const row = rows[0];
      if (!row) {
        return fail("CONFLICT", "this profile already has a username", { reason: "already-set" });
      }
      return ok(toRecord(row));
    } catch (e) {
      if (isCardafinError(e) && e.code === "CONFLICT") {
        return fail("CONFLICT", "that username is taken", { reason: "taken", field: "username" });
      }
      throw e;
    }
  }

  /** A profile that has a username takes another. The old one is free again at once. */
  async changeUsername(accountId: string, username: string, now: number): Promise<Result<ProfileRecord>> {
    try {
      const rows = await this.#db.query<Row>(
        "UPDATE profiles SET username = $2, updated_at = $3 WHERE account_id = $1 AND username IS NOT NULL RETURNING *",
        [accountId, username, now],
      );
      const row = rows[0];
      if (!row) {
        return fail("INVALID_REQUEST", "choose a username first", { reason: "no-username" });
      }
      return ok(toRecord(row));
    } catch (e) {
      if (isCardafinError(e) && e.code === "CONFLICT") {
        return fail("CONFLICT", "that username is taken", { reason: "taken", field: "username" });
      }
      throw e;
    }
  }

  async setDisplayName(accountId: string, displayName: string | null, now: number): Promise<ProfileRecord> {
    const [row] = await this.#db.query<Row>(
      `INSERT INTO profiles (account_id, display_name, created_at, updated_at) VALUES ($1, $2, $3, $3)
       ON CONFLICT (account_id) DO UPDATE SET display_name = excluded.display_name, updated_at = excluded.updated_at
       RETURNING *`,
      [accountId, displayName, now],
    );
    return toRecord(row!);
  }
}
