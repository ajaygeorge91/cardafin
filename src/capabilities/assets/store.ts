// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Token policies and mints in SQL.

import { randomBytes } from "node:crypto";

import type { NativeScript } from "../../core/native-script.ts";
import type { SqlDatabase } from "../../ports/database.ts";

export type MintStatus = "open" | "minted" | "expired" | "cancelled";

export type PolicyRecord = {
  policyId: string;
  ownerId: string;
  script: NativeScript;
  keyHash: string;
  lockedAfterSlot: number | null;
  lockedAfterAt: number | null;
  payFrom: string;
  createdAt: number;
};

export type MintRecord = {
  id: string;
  ownerId: string;
  policyId: string;
  script: NativeScript;
  unit: string;
  /** Positive mints, negative burns. */
  quantity: bigint;
  kind: "token" | "nft";
  name: string;
  ticker: string | null;
  decimals: number;
  payFrom: string;
  status: MintStatus;
  bodyHex: string;
  auxHex: string | null;
  fee: bigint;
  txHash: string | null;
  createdAt: number;
  expiresAt: number;
};

type PolicyRow = { policy_id: string; owner_id: string; script: string; key_hash: string; locked_after_slot: number | null; locked_after_at: number | null; pay_from: string; created_at: number };
type MintRow = {
  id: string; owner_id: string; policy_id: string; script: string; unit: string; quantity: string; kind: string; name: string; ticker: string | null; decimals: number;
  pay_from: string; status: string; body_hex: string; aux_hex: string | null; fee: number | string; tx_hash: string | null; created_at: number; expires_at: number;
};

const num = (v: number | string | null): number | null => (v === null ? null : Number(v));

const toPolicy = (r: PolicyRow): PolicyRecord => ({
  policyId: r.policy_id,
  ownerId: r.owner_id,
  script: JSON.parse(r.script) as NativeScript,
  keyHash: r.key_hash,
  lockedAfterSlot: num(r.locked_after_slot),
  lockedAfterAt: num(r.locked_after_at),
  payFrom: r.pay_from,
  createdAt: Number(r.created_at),
});

const toMint = (r: MintRow): MintRecord => ({
  id: r.id,
  ownerId: r.owner_id,
  policyId: r.policy_id,
  script: JSON.parse(r.script) as NativeScript,
  unit: r.unit,
  quantity: BigInt(r.quantity),
  kind: r.kind === "nft" ? "nft" : "token",
  name: r.name,
  ticker: r.ticker,
  decimals: Number(r.decimals),
  payFrom: r.pay_from,
  status: r.status as MintStatus,
  bodyHex: r.body_hex,
  auxHex: r.aux_hex,
  fee: BigInt(r.fee),
  txHash: r.tx_hash,
  createdAt: Number(r.created_at),
  expiresAt: Number(r.expires_at),
});

export class SqlTokenStore {
  readonly #db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  newId(): string {
    return `mint_${randomBytes(9).toString("base64url")}`;
  }

  async policies(ownerId: string): Promise<PolicyRecord[]> {
    return (await this.#db.query<PolicyRow>("SELECT * FROM token_policies WHERE owner_id = $1 ORDER BY created_at", [ownerId])).map(toPolicy);
  }

  async policy(policyId: string): Promise<PolicyRecord | undefined> {
    const [row] = await this.#db.query<PolicyRow>("SELECT * FROM token_policies WHERE policy_id = $1", [policyId]);
    return row ? toPolicy(row) : undefined;
  }

  /** Kept once something was minted under it. The first record stands. */
  async savePolicy(p: PolicyRecord): Promise<void> {
    await this.#db.query(
      `INSERT INTO token_policies (policy_id, owner_id, script, key_hash, locked_after_slot, locked_after_at, pay_from, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (policy_id) DO NOTHING`,
      [p.policyId, p.ownerId, JSON.stringify(p.script), p.keyHash, p.lockedAfterSlot, p.lockedAfterAt, p.payFrom, p.createdAt],
    );
  }

  async insertMint(m: MintRecord): Promise<void> {
    await this.#db.query(
      `INSERT INTO token_mints (id, owner_id, policy_id, script, unit, quantity, kind, name, ticker, decimals, pay_from, status, body_hex, aux_hex, fee, tx_hash, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
      [m.id, m.ownerId, m.policyId, JSON.stringify(m.script), m.unit, m.quantity.toString(), m.kind, m.name, m.ticker, m.decimals, m.payFrom, m.status, m.bodyHex, m.auxHex, Number(m.fee), m.txHash, m.createdAt, m.expiresAt],
    );
  }

  async mint(id: string): Promise<MintRecord | undefined> {
    const [row] = await this.#db.query<MintRow>("SELECT * FROM token_mints WHERE id = $1", [id]);
    return row ? toMint(row) : undefined;
  }

  async mints(ownerId: string): Promise<MintRecord[]> {
    return (await this.#db.query<MintRow>("SELECT * FROM token_mints WHERE owner_id = $1 ORDER BY created_at", [ownerId])).map(toMint);
  }

  async setStatus(id: string, status: MintStatus, txHash: string | null = null): Promise<void> {
    await this.#db.query("UPDATE token_mints SET status = $2, tx_hash = COALESCE($3, tx_hash) WHERE id = $1", [id, status, txHash]);
  }

  async expireStale(now: number): Promise<void> {
    await this.#db.query("UPDATE token_mints SET status = 'expired' WHERE status = 'open' AND expires_at <= $1", [now]);
  }

  async openCount(ownerId: string): Promise<number> {
    const [row] = await this.#db.query<{ n: number }>("SELECT COUNT(*) AS n FROM token_mints WHERE owner_id = $1 AND status = 'open'", [ownerId]);
    return Number(row?.n ?? 0);
  }
}
