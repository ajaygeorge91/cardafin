// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The tables accounts owns.
//
//   wallet_groups   a wallet as the person thinks of it ("My Lace"), which can
//                   hold several stake accounts (CIP-1852 account 0, 1, …)
//   stake_accounts  one stake address each: which wallet it is in, its
//                   account public key if the wallet shared it, and how many
//                   addresses of each kind to show
//
// `owner_id` is the profile's account (sessions owns that table; no foreign
// key across modules).
//
// 002 lets two profiles watch the same stake account (the key is now
// owner + stake address), turns "addresses shown" into tracking numbers with
// a fourth chain (enterprise change), and records where each account came
// from and what kind of wallet each group is.

import type { Migration } from "../../ports/database.ts";

export const ACCOUNTS_MIGRATIONS: readonly Migration[] = [
  {
    id: "accounts/001-wallet-groups-stake-accounts",
    statements: [
      `CREATE TABLE wallet_groups (
         id TEXT PRIMARY KEY,
         owner_id TEXT NOT NULL,
         name TEXT NOT NULL,
         created_at BIGINT NOT NULL
       )`,
      "CREATE INDEX wallet_groups_by_owner ON wallet_groups (owner_id)",
      `CREATE TABLE stake_accounts (
         reward_address TEXT PRIMARY KEY,
         group_id TEXT NOT NULL REFERENCES wallet_groups (id) ON DELETE CASCADE,
         owner_id TEXT NOT NULL,
         account_index BIGINT,
         account_key TEXT,
         show_external BIGINT NOT NULL,
         show_internal BIGINT NOT NULL,
         show_enterprise BIGINT NOT NULL,
         created_at BIGINT NOT NULL,
         updated_at BIGINT NOT NULL
       )`,
      "CREATE INDEX stake_accounts_by_group ON stake_accounts (group_id)",
    ],
  },
  {
    id: "accounts/002-tracking-sources-kinds",
    statements: [
      `CREATE TABLE stake_accounts_v2 (
         owner_id TEXT NOT NULL,
         reward_address TEXT NOT NULL,
         group_id TEXT NOT NULL REFERENCES wallet_groups (id) ON DELETE CASCADE,
         account_index BIGINT,
         account_key TEXT,
         track_external BIGINT NOT NULL,
         track_internal BIGINT NOT NULL,
         track_enterprise BIGINT NOT NULL,
         track_enterprise_internal BIGINT NOT NULL,
         status TEXT NOT NULL,
         source TEXT NOT NULL,
         source_wallet TEXT,
         grouped_by TEXT NOT NULL,
         key_added_at BIGINT,
         created_at BIGINT NOT NULL,
         updated_at BIGINT NOT NULL,
         PRIMARY KEY (owner_id, reward_address)
       )`,
      `INSERT INTO stake_accounts_v2 (owner_id, reward_address, group_id, account_index, account_key,
         track_external, track_internal, track_enterprise, track_enterprise_internal,
         status, source, source_wallet, grouped_by, key_added_at, created_at, updated_at)
       SELECT owner_id, reward_address, group_id, account_index, account_key,
         show_external, show_internal, show_enterprise, 20,
         'active', CASE WHEN account_key IS NULL THEN 'link' ELSE 'connect' END, NULL, 'wallet',
         CASE WHEN account_key IS NULL THEN NULL ELSE updated_at END, created_at, updated_at
       FROM stake_accounts`,
      "DROP TABLE stake_accounts",
      "ALTER TABLE stake_accounts_v2 RENAME TO stake_accounts",
      "CREATE INDEX stake_accounts_by_group ON stake_accounts (group_id)",
      "CREATE INDEX stake_accounts_by_address ON stake_accounts (reward_address)",
      "ALTER TABLE wallet_groups ADD COLUMN kind TEXT",
      "ALTER TABLE wallet_groups ADD COLUMN kind_label TEXT",
    ],
  },
  {
    id: "accounts/003-wallet-advanced",
    statements: [
      // Each wallet is shown simply until its owner turns Advanced on, in that wallet.
      "ALTER TABLE wallet_groups ADD COLUMN advanced BIGINT NOT NULL DEFAULT 0",
    ],
  },
  {
    id: "accounts/004-payments",
    statements: [
      // How a profile receives, and who may find and pay it.
      `CREATE TABLE receive_settings (
         owner_id TEXT PRIMARY KEY,
         mode TEXT NOT NULL,
         inbox_reward_address TEXT,
         find_by_username BIGINT NOT NULL,
         find_by_email BIGINT NOT NULL,
         who_can_pay TEXT NOT NULL,
         pay_from_reward_address TEXT,
         updated_at BIGINT NOT NULL
       )`,
      // Every payment started, every one-time address handed out (never twice:
      // the unique index), every move between one's own accounts.
      `CREATE TABLE payments (
         id TEXT PRIMARY KEY,
         kind TEXT NOT NULL,
         payer_id TEXT NOT NULL,
         pay_from TEXT,
         recipient_id TEXT,
         recipient_via TEXT NOT NULL,
         recipient_label TEXT NOT NULL,
         recipient_email TEXT,
         to_address TEXT,
         inbox_reward_address TEXT,
         inbox_index BIGINT,
         assets TEXT NOT NULL,
         note TEXT,
         status TEXT NOT NULL,
         body_hex TEXT,
         fee BIGINT,
         tx_hash TEXT,
         created_at BIGINT NOT NULL,
         expires_at BIGINT,
         paid_at BIGINT
       )`,
      "CREATE UNIQUE INDEX payments_inbox_slot ON payments (inbox_reward_address, inbox_index)",
      "CREATE INDEX payments_by_payer ON payments (payer_id)",
      "CREATE INDEX payments_by_recipient ON payments (recipient_id)",
    ],
  },
  {
    id: "accounts/005-receive-into",
    statements: [
      // Which account payments go to (the person's choice, or the last one used), and an
      // address their wallet gave for an account cardafin has no key for.
      "ALTER TABLE receive_settings ADD COLUMN receive_reward_address TEXT",
      "ALTER TABLE receive_settings ADD COLUMN receive_address TEXT",
    ],
  },
];
