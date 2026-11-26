// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The tables the assets module owns: the policies people mint under, and
// every mint or burn started. No foreign key to another module's tables.

import type { Migration } from "../../ports/database.ts";

export const ASSETS_MIGRATIONS: readonly Migration[] = [
  {
    id: "assets/001-token-policies-and-mints",
    statements: [
      // A policy, once something was minted under it: its script (which is its
      // only recovery key — lose it and nothing can ever be minted or burned
      // under it again), the key that signs it, and when it locks.
      `CREATE TABLE token_policies (
         policy_id TEXT PRIMARY KEY,
         owner_id TEXT NOT NULL,
         script TEXT NOT NULL,
         key_hash TEXT NOT NULL,
         locked_after_slot BIGINT,
         locked_after_at BIGINT,
         pay_from TEXT NOT NULL,
         created_at BIGINT NOT NULL
       )`,
      "CREATE INDEX token_policies_by_owner ON token_policies (owner_id)",
      // Every mint (positive) or burn (negative) started: built, then signed
      // by the person's wallet and submitted — or expired.
      `CREATE TABLE token_mints (
         id TEXT PRIMARY KEY,
         owner_id TEXT NOT NULL,
         policy_id TEXT NOT NULL,
         script TEXT NOT NULL,
         unit TEXT NOT NULL,
         quantity TEXT NOT NULL,
         kind TEXT NOT NULL,
         name TEXT NOT NULL,
         ticker TEXT,
         decimals BIGINT NOT NULL,
         pay_from TEXT NOT NULL,
         status TEXT NOT NULL,
         body_hex TEXT NOT NULL,
         aux_hex TEXT,
         fee BIGINT NOT NULL,
         tx_hash TEXT,
         created_at BIGINT NOT NULL,
         expires_at BIGINT NOT NULL
       )`,
      "CREATE INDEX token_mints_by_owner ON token_mints (owner_id)",
    ],
  },
];
