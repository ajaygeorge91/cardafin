// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The tables sessions owns. Portable SQL (see ports/database.ts).
//
// `account_credentials` has (kind, ref) as its primary key: one credential,
// one account — the "no silent merge, no silent move" rule, enforced by the
// database as well as by the code.

import type { Migration } from "../../ports/database.ts";

export const SESSIONS_MIGRATIONS: readonly Migration[] = [
  {
    id: "sessions/001-accounts-credentials-sessions-codes",
    statements: [
      "CREATE TABLE accounts (id TEXT PRIMARY KEY, created_at BIGINT NOT NULL)",
      `CREATE TABLE account_credentials (
         kind TEXT NOT NULL,
         ref TEXT NOT NULL,
         account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
         label TEXT,
         public_key TEXT,
         linked_at BIGINT NOT NULL,
         last_used_at BIGINT,
         PRIMARY KEY (kind, ref)
       )`,
      "CREATE INDEX account_credentials_by_account ON account_credentials (account_id)",
      `CREATE TABLE sessions (
         id TEXT PRIMARY KEY,
         account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
         credential_kind TEXT NOT NULL,
         credential_ref TEXT NOT NULL,
         client TEXT NOT NULL,
         issued_at BIGINT NOT NULL,
         expires_at BIGINT NOT NULL
       )`,
      "CREATE INDEX sessions_by_account ON sessions (account_id)",
      `CREATE TABLE email_codes (
         id TEXT PRIMARY KEY,
         email TEXT NOT NULL,
         code_hash TEXT NOT NULL,
         created_at BIGINT NOT NULL,
         expires_at BIGINT NOT NULL,
         attempts BIGINT NOT NULL,
         consumed_at BIGINT
       )`,
      "CREATE INDEX email_codes_by_email ON email_codes (email, created_at)",
    ],
  },
  {
    // Password, authenticator app (TOTP) with recovery codes, Google, and
    // the session list: what signed it in, on what, last seen when.
    id: "sessions/002-password-totp-oauth-session-details",
    statements: [
      "ALTER TABLE sessions ADD COLUMN method TEXT",
      "ALTER TABLE sessions ADD COLUMN user_agent TEXT",
      "ALTER TABLE sessions ADD COLUMN last_seen_at BIGINT",
      // A code to add an email to a signed-in profile is not a sign-in code.
      "ALTER TABLE email_codes ADD COLUMN purpose TEXT NOT NULL DEFAULT 'login'",
      `CREATE TABLE account_passwords (
         account_id TEXT PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
         hash TEXT NOT NULL,
         updated_at BIGINT NOT NULL
       )`,
      `CREATE TABLE account_totp (
         account_id TEXT PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
         secret TEXT,
         enabled_at BIGINT,
         last_step BIGINT NOT NULL DEFAULT 0,
         pending_secret TEXT,
         pending_at BIGINT
       )`,
      `CREATE TABLE account_recovery_codes (
         account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
         code_hash TEXT NOT NULL,
         created_at BIGINT NOT NULL,
         used_at BIGINT,
         PRIMARY KEY (account_id, code_hash)
       )`,
      `CREATE TABLE signin_tickets (
         id TEXT PRIMARY KEY,
         account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
         credential_kind TEXT NOT NULL,
         credential_ref TEXT NOT NULL,
         method TEXT NOT NULL,
         client TEXT NOT NULL,
         user_agent TEXT,
         created_at BIGINT NOT NULL,
         expires_at BIGINT NOT NULL,
         attempts BIGINT NOT NULL,
         consumed_at BIGINT
       )`,
      `CREATE TABLE oauth_states (
         id TEXT PRIMARY KEY,
         binding_hash TEXT NOT NULL,
         provider_id TEXT NOT NULL,
         mode TEXT NOT NULL,
         account_id TEXT,
         code_verifier TEXT NOT NULL,
         created_at BIGINT NOT NULL,
         expires_at BIGINT NOT NULL
       )`,
    ],
  },
];
