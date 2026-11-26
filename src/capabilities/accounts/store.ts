// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Wallet groups and stake accounts in SQL. Runs on SQLite and Postgres
// (store.contract.ts checks both).
//
// A stake account row is one profile's view of one stake address, so two
// profiles may watch the same account; only signing in is exclusive, and
// that is the sessions module's credential, not this row.

import { randomBytes } from "node:crypto";

import type { SqlDatabase } from "../../ports/database.ts";
import { TRACK_DEFAULT } from "./discover.ts";

/** How many addresses of each chain to track: receive, change, enterprise receive, enterprise change. */
export type Track = { external: number; internal: number; enterprise: number; enterpriseInternal: number };
export const TRACK_CHAINS = ["external", "internal", "enterprise", "enterpriseInternal"] as const;
export type TrackChain = (typeof TRACK_CHAINS)[number];

/** Preset kinds of wallet, so five keys on one profile stay readable; "custom" carries its own label. */
export const WALLET_KINDS = ["phone", "browser", "hardware", "watch", "custom"] as const;
export type WalletKind = (typeof WALLET_KINDS)[number];

/**
 * How cardafin came to know a stake account:
 *   link    — the wallet signed a "link" message with its stake key, and shared nothing else;
 *   connect — the wallet shared the account key when connecting;
 *   paste   — the person pasted an exported account key.
 */
export type AccountSource = "link" | "connect" | "paste";
/** `available`: shared by a wallet but unused so far — shown, not counted. */
export type AccountStatus = "active" | "available";

export type WalletGroup = { id: string; ownerId: string; name: string; kind: WalletKind | null; kindLabel: string | null; advanced: boolean; createdAt: number };

export type StakeAccountRecord = {
  rewardAddress: string;
  groupId: string;
  ownerId: string;
  accountIndex: number | null;
  accountKeyHex: string | null;
  track: Track;
  status: AccountStatus;
  source: AccountSource;
  /** The wallet app that shared it ("Eternl"), when it was shared. */
  sourceWallet: string | null;
  /** Always "wallet" now: accounts are only ever together because one wallet shared them. (Kept from a time when they could be moved.) */
  groupedBy: "wallet" | "you";
  keyAddedAt: number | null;
  createdAt: number;
  updatedAt: number;
};

type GroupRow = { id: string; owner_id: string; name: string; kind: string | null; kind_label: string | null; advanced: number | string | null; created_at: number };
type AccountRow = {
  owner_id: string;
  reward_address: string;
  group_id: string;
  account_index: number | null;
  account_key: string | null;
  track_external: number;
  track_internal: number;
  track_enterprise: number;
  track_enterprise_internal: number;
  status: string;
  source: string;
  source_wallet: string | null;
  grouped_by: string;
  key_added_at: number | null;
  created_at: number;
  updated_at: number;
};

const num = (v: unknown): number => Number(v);
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

const toGroup = (r: GroupRow): WalletGroup => ({
  id: r.id,
  ownerId: r.owner_id,
  name: r.name,
  kind: (WALLET_KINDS as readonly string[]).includes(r.kind ?? "") ? (r.kind as WalletKind) : null,
  kindLabel: r.kind_label,
  advanced: Number(r.advanced ?? 0) === 1,
  createdAt: num(r.created_at),
});
const toAccount = (r: AccountRow): StakeAccountRecord => ({
  rewardAddress: r.reward_address,
  groupId: r.group_id,
  ownerId: r.owner_id,
  accountIndex: numOrNull(r.account_index),
  accountKeyHex: r.account_key,
  track: {
    external: num(r.track_external),
    internal: num(r.track_internal),
    enterprise: num(r.track_enterprise),
    enterpriseInternal: num(r.track_enterprise_internal),
  },
  status: r.status === "available" ? "available" : "active",
  source: r.source === "connect" || r.source === "paste" ? r.source : "link",
  sourceWallet: r.source_wallet,
  groupedBy: r.grouped_by === "you" ? "you" : "wallet",
  keyAddedAt: numOrNull(r.key_added_at),
  createdAt: num(r.created_at),
  updatedAt: num(r.updated_at),
});

export class SqlWalletStore {
  readonly #db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  // --- wallets (groups) ------------------------------------------------------------

  async groups(ownerId: string): Promise<WalletGroup[]> {
    return (await this.#db.query<GroupRow>("SELECT * FROM wallet_groups WHERE owner_id = $1 ORDER BY created_at, id", [ownerId])).map(toGroup);
  }

  async group(ownerId: string, id: string): Promise<WalletGroup | undefined> {
    const [row] = await this.#db.query<GroupRow>("SELECT * FROM wallet_groups WHERE owner_id = $1 AND id = $2", [ownerId, id]);
    return row ? toGroup(row) : undefined;
  }

  async createGroup(ownerId: string, name: string, now: number, kind: WalletKind | null = null): Promise<WalletGroup> {
    const group: WalletGroup = { id: `wal_${randomBytes(9).toString("base64url")}`, ownerId, name, kind, kindLabel: null, advanced: false, createdAt: now };
    await this.#db.query("INSERT INTO wallet_groups (id, owner_id, name, kind, created_at) VALUES ($1, $2, $3, $4, $5)", [group.id, ownerId, name, kind, now]);
    return group;
  }

  async renameGroup(ownerId: string, id: string, name: string): Promise<boolean> {
    return (await this.#db.query("UPDATE wallet_groups SET name = $3 WHERE owner_id = $1 AND id = $2 RETURNING id", [ownerId, id, name])).length === 1;
  }

  /** `kind` null clears it; a custom kind carries its own label. */
  async setKind(ownerId: string, id: string, kind: WalletKind | null, label: string | null): Promise<boolean> {
    return (
      await this.#db.query("UPDATE wallet_groups SET kind = $3, kind_label = $4 WHERE owner_id = $1 AND id = $2 RETURNING id", [
        ownerId,
        id,
        kind,
        kind === "custom" ? label : null,
      ])
    ).length === 1;
  }

  /** Simple or Advanced, as the owner last chose in that wallet. */
  async setAdvanced(ownerId: string, id: string, advanced: boolean): Promise<boolean> {
    return (await this.#db.query("UPDATE wallet_groups SET advanced = $3 WHERE owner_id = $1 AND id = $2 RETURNING id", [ownerId, id, advanced ? 1 : 0])).length === 1;
  }

  /** Wallet groups with no stake account left in them. */
  async dropEmptyGroups(ownerId: string): Promise<number> {
    return (
      await this.#db.query(
        "DELETE FROM wallet_groups WHERE owner_id = $1 AND id NOT IN (SELECT group_id FROM stake_accounts WHERE owner_id = $1) RETURNING id",
        [ownerId],
      )
    ).length;
  }

  // --- stake accounts ----------------------------------------------------------------

  async accounts(ownerId: string): Promise<StakeAccountRecord[]> {
    return (
      await this.#db.query<AccountRow>(
        "SELECT * FROM stake_accounts WHERE owner_id = $1 ORDER BY group_id, account_index, created_at",
        [ownerId],
      )
    ).map(toAccount);
  }

  async account(ownerId: string, rewardAddress: string): Promise<StakeAccountRecord | undefined> {
    const [row] = await this.#db.query<AccountRow>("SELECT * FROM stake_accounts WHERE owner_id = $1 AND reward_address = $2", [ownerId, rewardAddress]);
    return row ? toAccount(row) : undefined;
  }

  /**
   * Insert a stake account, or update one: its index and key are filled in
   * (never erased by a later registration without them), its status and
   * source move forward, and its wallet and tracking numbers are kept.
   */
  async upsertAccount(a: {
    rewardAddress: string;
    groupId: string;
    ownerId: string;
    accountIndex: number | null;
    accountKeyHex: string | null;
    now: number;
    status?: AccountStatus;
    source?: AccountSource;
    sourceWallet?: string | null;
  }): Promise<StakeAccountRecord> {
    const [row] = await this.#db.query<AccountRow>(
      `INSERT INTO stake_accounts (owner_id, reward_address, group_id, account_index, account_key,
         track_external, track_internal, track_enterprise, track_enterprise_internal,
         status, source, source_wallet, grouped_by, key_added_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $6, $6, $6, $7, $8, $9, 'wallet', $10, $11, $11)
       ON CONFLICT (owner_id, reward_address) DO UPDATE SET
         account_index = COALESCE(excluded.account_index, stake_accounts.account_index),
         account_key = COALESCE(excluded.account_key, stake_accounts.account_key),
         key_added_at = COALESCE(stake_accounts.key_added_at, excluded.key_added_at),
         status = CASE WHEN excluded.status = 'active' THEN 'active' ELSE stake_accounts.status END,
         source = CASE WHEN excluded.account_key IS NOT NULL AND stake_accounts.account_key IS NULL THEN excluded.source ELSE stake_accounts.source END,
         source_wallet = COALESCE(stake_accounts.source_wallet, excluded.source_wallet),
         updated_at = excluded.updated_at
       RETURNING *`,
      [
        a.ownerId,
        a.rewardAddress,
        a.groupId,
        a.accountIndex,
        a.accountKeyHex,
        TRACK_DEFAULT,
        a.status ?? "active",
        a.source ?? (a.accountKeyHex ? "connect" : "link"),
        a.sourceWallet ?? null,
        a.accountKeyHex ? a.now : null,
        a.now,
      ],
    );
    if (!row) throw new Error("the stake account could not be saved");
    return toAccount(row);
  }

  async setTrack(ownerId: string, rewardAddress: string, track: Track, now: number): Promise<StakeAccountRecord | undefined> {
    const [row] = await this.#db.query<AccountRow>(
      `UPDATE stake_accounts SET track_external = $3, track_internal = $4, track_enterprise = $5, track_enterprise_internal = $6, updated_at = $7
       WHERE owner_id = $1 AND reward_address = $2 RETURNING *`,
      [ownerId, rewardAddress, track.external, track.internal, track.enterprise, track.enterpriseInternal, now],
    );
    return row ? toAccount(row) : undefined;
  }

  async setStatus(ownerId: string, rewardAddress: string, status: AccountStatus, now: number): Promise<boolean> {
    return (
      await this.#db.query("UPDATE stake_accounts SET status = $3, updated_at = $4 WHERE owner_id = $1 AND reward_address = $2 RETURNING reward_address", [
        ownerId,
        rewardAddress,
        status,
        now,
      ])
    ).length === 1;
  }

  /**
   * Put an account known only by its link signature, alone in the wallet
   * made for it, into the wallet that just shared its key with others — the
   * one thing cardafin learns about where it belongs. Never used for an
   * account already with others.
   */
  async joinGroup(ownerId: string, rewardAddress: string, groupId: string, now: number): Promise<boolean> {
    const joined =
      (
        await this.#db.query(
          `UPDATE stake_accounts SET group_id = $3, updated_at = $4
           WHERE owner_id = $1 AND reward_address = $2 AND EXISTS (SELECT 1 FROM wallet_groups WHERE id = $3 AND owner_id = $1) RETURNING reward_address`,
          [ownerId, rewardAddress, groupId, now],
        )
      ).length === 1;
    if (joined) await this.dropEmptyGroups(ownerId);
    return joined;
  }

  /** Forget the account key: the account falls back to its stake address alone. */
  async forgetKey(ownerId: string, rewardAddress: string, now: number): Promise<boolean> {
    return (
      await this.#db.query(
        "UPDATE stake_accounts SET account_key = NULL, key_added_at = NULL, source = 'link', updated_at = $3 WHERE owner_id = $1 AND reward_address = $2 RETURNING reward_address",
        [ownerId, rewardAddress, now],
      )
    ).length === 1;
  }

  /** Take a stake account off the profile; an emptied wallet goes with it. */
  async removeAccount(ownerId: string, rewardAddress: string): Promise<void> {
    await this.#db.transaction(async (tx) => {
      const [row] = await tx.query<{ group_id: string }>("DELETE FROM stake_accounts WHERE owner_id = $1 AND reward_address = $2 RETURNING group_id", [ownerId, rewardAddress]);
      if (row) {
        const [left] = await tx.query<{ n: number }>("SELECT COUNT(*) AS n FROM stake_accounts WHERE group_id = $1", [row.group_id]);
        if (Number(left?.n ?? 0) === 0) await tx.query("DELETE FROM wallet_groups WHERE id = $1", [row.group_id]);
      }
    });
  }
}
