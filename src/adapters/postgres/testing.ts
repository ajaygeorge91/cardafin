// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A fresh, empty Postgres schema per test, on the database in DATABASE_URL
// (which `npm run test:postgres` starts). Dropped again on close.

import { randomBytes } from "node:crypto";

import type { SqlDatabase } from "../../ports/database.ts";
import { PostgresDatabase } from "./database.ts";

export function databaseUrl(): string {
  const url = process.env["DATABASE_URL"];
  if (!url) {
    throw new Error("DATABASE_URL is not set: run these through `npm run test:postgres`");
  }
  return url;
}

export async function openTestSchema(): Promise<SqlDatabase> {
  const schema = `t_${randomBytes(6).toString("hex")}`;
  const admin = new PostgresDatabase(databaseUrl());
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.close();

  const db = new PostgresDatabase({ connectionString: databaseUrl(), options: `-c search_path=${schema}` });
  const close = db.close.bind(db);
  return Object.assign(db, {
    close: async () => {
      await close();
      const cleanup = new PostgresDatabase(databaseUrl());
      await cleanup.query(`DROP SCHEMA ${schema} CASCADE`);
      await cleanup.close();
    },
  });
}
