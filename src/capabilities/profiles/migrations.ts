// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The table profiles owns. `account_id` is the account sessions created; no
// foreign key across modules, so either can be migrated and tested alone.

import type { Migration } from "../../ports/database.ts";

export const PROFILES_MIGRATIONS: readonly Migration[] = [
  {
    id: "profiles/001-profiles",
    statements: [
      `CREATE TABLE profiles (
         account_id TEXT PRIMARY KEY,
         username TEXT UNIQUE,
         display_name TEXT,
         created_at BIGINT NOT NULL,
         updated_at BIGINT NOT NULL
       )`,
    ],
  },
];
