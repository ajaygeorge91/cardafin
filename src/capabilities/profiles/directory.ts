// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The people directory over the profiles table: who has which username.
// Wired into other modules as the `PeopleDirectory` port.

import type { SqlDatabase } from "../../ports/database.ts";
import type { PeopleDirectory, Person } from "../../ports/people.ts";

type Row = { account_id: string; username: string; display_name: string | null };
const toPerson = (r: Row): Person => ({ accountId: r.account_id, username: r.username, displayName: r.display_name });

export class SqlPeopleDirectory implements PeopleDirectory {
  readonly #db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  async get(accountId: string): Promise<Person | undefined> {
    const [row] = await this.#db.query<Row>("SELECT account_id, username, display_name FROM profiles WHERE account_id = $1 AND username IS NOT NULL", [accountId]);
    return row ? toPerson(row) : undefined;
  }

  async byUsername(username: string): Promise<Person | undefined> {
    const [row] = await this.#db.query<Row>("SELECT account_id, username, display_name FROM profiles WHERE username = $1", [username.toLowerCase()]);
    return row ? toPerson(row) : undefined;
  }

  async searchUsernames(prefix: string, limit: number): Promise<Person[]> {
    const clean = prefix.toLowerCase().replace(/[^a-z0-9_]/g, "");
    if (clean === "") return [];
    // Usernames are [a-z0-9_]: no LIKE wildcards can come through, except "_", which is escaped.
    const pattern = `${clean.replace(/_/g, "\\_")}%`;
    const rows = await this.#db.query<Row>(
      "SELECT account_id, username, display_name FROM profiles WHERE username LIKE $1 ESCAPE '\\' ORDER BY LENGTH(username), username LIMIT $2",
      [pattern, Math.max(1, Math.min(limit, 20))],
    );
    return rows.map(toPerson);
  }
}
