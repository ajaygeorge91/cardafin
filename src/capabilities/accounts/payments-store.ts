// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Payments in SQL: receive settings per profile, and every payment started
// — with the one-time inbox address it was given. An inbox slot (account,
// index) is handed out once, ever: the unique index guarantees it, even
// for two payers at the same instant. Runs on SQLite and Postgres.

import { randomBytes } from "node:crypto";

import type { Assets } from "../../core/assets.ts";
import { isCardafinError } from "../../core/errors.ts";
import type { SqlDatabase, SqlValue } from "../../ports/database.ts";

export type ReceiveMode = "inbox" | "open";
export type WhoCanPay = "anyone" | "paid-before";

export type ReceiveSettings = {
  ownerId: string;
  mode: ReceiveMode;
  inboxRewardAddress: string | null;
  findByUsername: boolean;
  findByEmail: boolean;
  whoCanPay: WhoCanPay;
  /** The account paid from last, and so by default. */
  payFromRewardAddress: string | null;
  /** The account payments to you go to (your choice, last made). */
  receiveRewardAddress: string | null;
  /** For an account cardafin has no key for: an address its wallet gave. */
  receiveAddress: string | null;
};

export const DEFAULT_SETTINGS = (ownerId: string): ReceiveSettings => ({
  ownerId,
  mode: "inbox",
  inboxRewardAddress: null,
  findByUsername: true,
  findByEmail: true,
  whoCanPay: "anyone",
  payFromRewardAddress: null,
  receiveRewardAddress: null,
  receiveAddress: null,
});

/**
 *   payment  — to a person or an address
 *   receive  — a one-time inbox address the owner asked for, to share themselves
 *   move     — between one's own accounts: the inbox drain, the tidy-up
 */
export type PaymentKind = "payment" | "receive" | "move";
/**
 *   open      — built, waiting for the payer's signature (expires)
 *   paid      — submitted
 *   expired   — not signed in time: its address is retired for good
 *   cancelled — the payer stopped
 *   waiting   — no longer made: paying someone who could not receive yet used to wait
 *   finished  — no longer made: a waiting payment the payer later paid
 *   shared    — a one-time address the owner took to share
 *   given     — an address handed to a payer's own wallet (POST /v1/accounts/pay-address): the wallet
 *               builds and submits the transaction itself, so cardafin never learns whether it was
 *               paid; the slot is retired like any other and the inbox always looks that far
 */
export type PaymentStatus = "open" | "paid" | "expired" | "cancelled" | "waiting" | "finished" | "shared" | "given";

export type PaymentRecord = {
  id: string;
  kind: PaymentKind;
  payerId: string;
  payFrom: string | null;
  recipientId: string | null;
  recipientVia: "username" | "email" | "address" | "self";
  recipientLabel: string;
  recipientEmail: string | null;
  toAddress: string | null;
  inboxRewardAddress: string | null;
  inboxIndex: number | null;
  assets: Assets;
  note: string | null;
  status: PaymentStatus;
  bodyHex: string | null;
  fee: bigint | null;
  txHash: string | null;
  createdAt: number;
  expiresAt: number | null;
  paidAt: number | null;
};

type SettingsRow = {
  owner_id: string;
  mode: string;
  inbox_reward_address: string | null;
  find_by_username: number | string;
  find_by_email: number | string;
  who_can_pay: string;
  pay_from_reward_address: string | null;
  receive_reward_address: string | null;
  receive_address: string | null;
};

type PaymentRow = {
  id: string;
  kind: string;
  payer_id: string;
  pay_from: string | null;
  recipient_id: string | null;
  recipient_via: string;
  recipient_label: string;
  recipient_email: string | null;
  to_address: string | null;
  inbox_reward_address: string | null;
  inbox_index: number | string | null;
  assets: string;
  note: string | null;
  status: string;
  body_hex: string | null;
  fee: number | string | null;
  tx_hash: string | null;
  created_at: number | string;
  expires_at: number | string | null;
  paid_at: number | string | null;
};

const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

const toSettings = (r: SettingsRow): ReceiveSettings => ({
  ownerId: r.owner_id,
  mode: r.mode === "open" ? "open" : "inbox",
  inboxRewardAddress: r.inbox_reward_address,
  findByUsername: Number(r.find_by_username) === 1,
  findByEmail: Number(r.find_by_email) === 1,
  whoCanPay: r.who_can_pay === "paid-before" ? "paid-before" : "anyone",
  payFromRewardAddress: r.pay_from_reward_address,
  receiveRewardAddress: r.receive_reward_address ?? null,
  receiveAddress: r.receive_address ?? null,
});

export const assetsToJson = (a: Assets): string => JSON.stringify(Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v.toString()])));
const assetsFromJson = (s: string): Assets => Object.fromEntries(Object.entries(JSON.parse(s) as Record<string, string>).map(([k, v]) => [k, BigInt(v)]));

const toPayment = (r: PaymentRow): PaymentRecord => ({
  id: r.id,
  kind: r.kind as PaymentKind,
  payerId: r.payer_id,
  payFrom: r.pay_from,
  recipientId: r.recipient_id,
  recipientVia: r.recipient_via as PaymentRecord["recipientVia"],
  recipientLabel: r.recipient_label,
  recipientEmail: r.recipient_email,
  toAddress: r.to_address,
  inboxRewardAddress: r.inbox_reward_address,
  inboxIndex: numOrNull(r.inbox_index),
  assets: assetsFromJson(r.assets),
  note: r.note,
  status: r.status as PaymentStatus,
  bodyHex: r.body_hex,
  fee: r.fee === null ? null : BigInt(r.fee),
  txHash: r.tx_hash,
  createdAt: Number(r.created_at),
  expiresAt: numOrNull(r.expires_at),
  paidAt: numOrNull(r.paid_at),
});

export class SqlPaymentStore {
  readonly #db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  // --- settings ---------------------------------------------------------------------------

  async settings(ownerId: string): Promise<ReceiveSettings> {
    const [row] = await this.#db.query<SettingsRow>("SELECT * FROM receive_settings WHERE owner_id = $1", [ownerId]);
    return row ? toSettings(row) : DEFAULT_SETTINGS(ownerId);
  }

  async saveSettings(s: ReceiveSettings, now: number): Promise<ReceiveSettings> {
    const [row] = await this.#db.query<SettingsRow>(
      `INSERT INTO receive_settings (owner_id, mode, inbox_reward_address, find_by_username, find_by_email, who_can_pay, pay_from_reward_address,
         receive_reward_address, receive_address, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (owner_id) DO UPDATE SET mode = excluded.mode, inbox_reward_address = excluded.inbox_reward_address,
         find_by_username = excluded.find_by_username, find_by_email = excluded.find_by_email, who_can_pay = excluded.who_can_pay,
         pay_from_reward_address = excluded.pay_from_reward_address, receive_reward_address = excluded.receive_reward_address,
         receive_address = excluded.receive_address, updated_at = excluded.updated_at
       RETURNING *`,
      [s.ownerId, s.mode, s.inboxRewardAddress, s.findByUsername ? 1 : 0, s.findByEmail ? 1 : 0, s.whoCanPay, s.payFromRewardAddress, s.receiveRewardAddress, s.receiveAddress, now],
    );
    return toSettings(row!);
  }

  // --- payments -------------------------------------------------------------------------------

  newId(): string {
    return `pay_${randomBytes(9).toString("base64url")}`;
  }

  /**
   * Insert a payment. With an inbox account, it takes that account's next
   * slot — the first index never handed out — atomically; two at once get
   * two slots. Returns the record as stored.
   */
  async insert(p: Omit<PaymentRecord, "inboxIndex"> & { inboxIndex?: number | null }): Promise<PaymentRecord> {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const [row] = await this.#db.query<PaymentRow>(
          `INSERT INTO payments (id, kind, payer_id, pay_from, recipient_id, recipient_via, recipient_label, recipient_email, to_address,
             inbox_reward_address, inbox_index, assets, note, status, body_hex, fee, tx_hash, created_at, expires_at, paid_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
             CASE WHEN CAST($10 AS TEXT) IS NULL THEN NULL ELSE (SELECT COALESCE(MAX(inbox_index), -1) + 1 FROM payments WHERE inbox_reward_address = CAST($10 AS TEXT)) END,
             $11, $12, $13, $14, $15, $16, $17, $18, $19)
           RETURNING *`,
          [
            p.id, p.kind, p.payerId, p.payFrom, p.recipientId, p.recipientVia, p.recipientLabel, p.recipientEmail, p.toAddress,
            p.inboxRewardAddress, JSON.stringify(Object.fromEntries(Object.entries(p.assets).map(([k, v]) => [k, v.toString()]))),
            p.note, p.status, p.bodyHex, p.fee === null ? null : p.fee.toString(), p.txHash, p.createdAt, p.expiresAt, p.paidAt,
          ],
        );
        return toPayment(row!);
      } catch (e) {
        // Two payers took the same slot at once: the loser takes the next one.
        if (attempt === 4 || !(isCardafinError(e) && e.code === "CONFLICT")) throw e;
      }
    }
    throw new Error("no inbox slot could be taken");
  }

  async update(id: string, patch: Partial<Pick<PaymentRecord, "status" | "bodyHex" | "fee" | "txHash" | "toAddress" | "paidAt" | "expiresAt" | "payFrom">>): Promise<PaymentRecord | undefined> {
    const cols: Record<string, string> = { status: "status", bodyHex: "body_hex", fee: "fee", txHash: "tx_hash", toAddress: "to_address", paidAt: "paid_at", expiresAt: "expires_at", payFrom: "pay_from" };
    const sets: string[] = [];
    const values: SqlValue[] = [id];
    for (const [k, v] of Object.entries(patch)) {
      values.push(typeof v === "bigint" ? v.toString() : (v as SqlValue));
      sets.push(`${cols[k]} = $${values.length}`);
    }
    if (sets.length === 0) return this.get(id);
    const [row] = await this.#db.query<PaymentRow>(`UPDATE payments SET ${sets.join(", ")} WHERE id = $1 RETURNING *`, values);
    return row ? toPayment(row) : undefined;
  }

  async get(id: string): Promise<PaymentRecord | undefined> {
    const [row] = await this.#db.query<PaymentRow>("SELECT * FROM payments WHERE id = $1", [id]);
    return row ? toPayment(row) : undefined;
  }

  /** Payments a profile made or received, newest first. */
  async forOwner(ownerId: string, limit = 100): Promise<PaymentRecord[]> {
    return (
      await this.#db.query<PaymentRow>("SELECT * FROM payments WHERE payer_id = $1 OR recipient_id = $1 ORDER BY created_at DESC, id LIMIT $2", [ownerId, limit])
    ).map(toPayment);
  }

  /** Every slot ever handed out for an inbox account. */
  async allocated(inboxRewardAddress: string): Promise<number[]> {
    return (
      await this.#db.query<{ inbox_index: number | string }>("SELECT inbox_index FROM payments WHERE inbox_reward_address = $1 ORDER BY inbox_index", [inboxRewardAddress])
    ).map((r) => Number(r.inbox_index));
  }

  /** Open payments that have run out of time become expired: their addresses are never used again. */
  async expireStale(now: number): Promise<number> {
    return (await this.#db.query("UPDATE payments SET status = 'expired' WHERE status = 'open' AND expires_at < $1 RETURNING id", [now])).length;
  }

  async countOpenByPayer(payerId: string): Promise<number> {
    const [row] = await this.#db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM payments WHERE payer_id = $1 AND status = 'open' AND kind = 'payment'", [payerId]);
    return Number(row?.n ?? 0);
  }

  async countOpenToRecipient(recipientId: string): Promise<number> {
    const [row] = await this.#db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM payments WHERE recipient_id = $1 AND status = 'open' AND kind = 'payment'", [recipientId]);
    return Number(row?.n ?? 0);
  }

  /** Addresses handed to payers' wallets for this profile since `since` (still within their time). */
  async countGivenTo(recipientId: string, since: number): Promise<number> {
    const [row] = await this.#db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM payments WHERE recipient_id = $1 AND status = 'given' AND created_at >= $2", [recipientId, since]);
    return Number(row?.n ?? 0);
  }

  /** Payments to a profile started since `since` and never paid. */
  async abandonedTo(recipientId: string, since: number): Promise<number> {
    const [row] = await this.#db.query<{ n: number | string }>(
      "SELECT COUNT(*) AS n FROM payments WHERE recipient_id = $1 AND kind = 'payment' AND status IN ('expired', 'cancelled') AND created_at >= $2",
      [recipientId, since],
    );
    return Number(row?.n ?? 0);
  }

  /** Has `from` ever paid `to`? */
  async hasPaid(fromId: string, toId: string): Promise<boolean> {
    return (await this.#db.query("SELECT id FROM payments WHERE payer_id = $1 AND recipient_id = $2 AND status = 'paid' LIMIT 1", [fromId, toId])).length > 0;
  }
}
