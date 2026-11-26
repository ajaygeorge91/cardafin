// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The stores behind password, authenticator app, recovery codes, the
// second-step ticket and the OAuth round trip. Private to this module; on the
// SqlDatabase port, so `store.contract.ts` runs them on SQLite and Postgres.
//
// Everything single-use is consumed by one conditional UPDATE or DELETE …
// RETURNING, so two requests racing with the same code, ticket or state get
// exactly one success between them.

import type { SqlDatabase } from "../../ports/database.ts";
import type { CredentialRef, SessionClient } from "../../ports/sessions.ts";
import { refFromKey, refKey } from "./stores.ts";

// --- password -------------------------------------------------------------------------

export class SqlPasswordStore {
  readonly #db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  async get(accountId: string): Promise<{ hash: string; updatedAt: number } | undefined> {
    const [row] = await this.#db.query<{ hash: string; updated_at: number }>("SELECT hash, updated_at FROM account_passwords WHERE account_id = $1", [accountId]);
    return row ? { hash: row.hash, updatedAt: Number(row.updated_at) } : undefined;
  }

  async set(accountId: string, hash: string, now: number): Promise<void> {
    await this.#db.query(
      `INSERT INTO account_passwords (account_id, hash, updated_at) VALUES ($1, $2, $3)
       ON CONFLICT (account_id) DO UPDATE SET hash = excluded.hash, updated_at = excluded.updated_at`,
      [accountId, hash, now],
    );
  }

  async remove(accountId: string): Promise<boolean> {
    return (await this.#db.query("DELETE FROM account_passwords WHERE account_id = $1 RETURNING account_id", [accountId])).length > 0;
  }
}

// --- authenticator app ------------------------------------------------------------------------

export type TotpState = {
  secret: string | null;
  enabledAt: number | null;
  lastStep: number;
  pendingSecret: string | null;
  pendingAt: number | null;
};

type TotpRow = { secret: string | null; enabled_at: number | null; last_step: number; pending_secret: string | null; pending_at: number | null };

export class SqlTotpStore {
  readonly #db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  async get(accountId: string): Promise<TotpState | undefined> {
    const [row] = await this.#db.query<TotpRow>("SELECT secret, enabled_at, last_step, pending_secret, pending_at FROM account_totp WHERE account_id = $1", [accountId]);
    if (!row) return undefined;
    return {
      secret: row.secret,
      enabledAt: row.enabled_at === null ? null : Number(row.enabled_at),
      lastStep: Number(row.last_step),
      pendingSecret: row.pending_secret,
      pendingAt: row.pending_at === null ? null : Number(row.pending_at),
    };
  }

  /** A secret waiting for its first code. Replaces an earlier pending one; never touches an enabled one. */
  async setPending(accountId: string, secret: string, now: number): Promise<void> {
    await this.#db.query(
      `INSERT INTO account_totp (account_id, pending_secret, pending_at, last_step) VALUES ($1, $2, $3, 0)
       ON CONFLICT (account_id) DO UPDATE SET pending_secret = excluded.pending_secret, pending_at = excluded.pending_at`,
      [accountId, secret, now],
    );
  }

  /** The pending secret becomes the secret, with the step its first code used. */
  async enable(accountId: string, secret: string, step: number, now: number): Promise<boolean> {
    const rows = await this.#db.query(
      "UPDATE account_totp SET secret = $2, enabled_at = $3, last_step = $4, pending_secret = NULL, pending_at = NULL WHERE account_id = $1 AND pending_secret = $2 AND secret IS NULL RETURNING account_id",
      [accountId, secret, now, step],
    );
    return rows.length === 1;
  }

  /**
   * Accept a code's step only if it is newer than every step accepted
   * before: a code, once used, cannot be used again — not even within its
   * own 30 seconds. True for exactly one caller.
   */
  async useStep(accountId: string, step: number): Promise<boolean> {
    const rows = await this.#db.query("UPDATE account_totp SET last_step = $2 WHERE account_id = $1 AND secret IS NOT NULL AND last_step < $2 RETURNING account_id", [
      accountId,
      step,
    ]);
    return rows.length === 1;
  }

  async remove(accountId: string): Promise<void> {
    await this.#db.transaction(async (tx) => {
      await tx.query("DELETE FROM account_totp WHERE account_id = $1", [accountId]);
      await tx.query("DELETE FROM account_recovery_codes WHERE account_id = $1", [accountId]);
    });
  }

  /** Replaces every recovery code of the account. */
  async replaceRecoveryCodes(accountId: string, hashes: readonly string[], now: number): Promise<void> {
    await this.#db.transaction(async (tx) => {
      await tx.query("DELETE FROM account_recovery_codes WHERE account_id = $1", [accountId]);
      for (const hash of hashes) {
        await tx.query("INSERT INTO account_recovery_codes (account_id, code_hash, created_at) VALUES ($1, $2, $3)", [accountId, hash, now]);
      }
    });
  }

  /** Single use: true for exactly one caller. */
  async useRecoveryCode(accountId: string, hash: string, now: number): Promise<boolean> {
    const rows = await this.#db.query(
      "UPDATE account_recovery_codes SET used_at = $3 WHERE account_id = $1 AND code_hash = $2 AND used_at IS NULL RETURNING account_id",
      [accountId, hash, now],
    );
    return rows.length === 1;
  }

  async recoveryCodesLeft(accountId: string): Promise<number> {
    const [row] = await this.#db.query<{ n: number }>("SELECT COUNT(*) AS n FROM account_recovery_codes WHERE account_id = $1 AND used_at IS NULL", [accountId]);
    return Number(row?.n ?? 0);
  }
}

// --- the second step of a sign-in ---------------------------------------------------------------

export type Ticket = {
  /** The hash of the ticket handed out; the ticket itself is never stored. */
  id: string;
  accountId: string;
  credential: CredentialRef;
  method: string;
  client: SessionClient;
  userAgent: string | null;
  createdAt: number;
  expiresAt: number;
  attempts: number;
};

type TicketRow = {
  id: string;
  account_id: string;
  credential_kind: string;
  credential_ref: string;
  method: string;
  client: string;
  user_agent: string | null;
  created_at: number;
  expires_at: number;
  attempts: number;
};

export class SqlTicketStore {
  readonly #db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  async create(ticket: Ticket): Promise<void> {
    const key = refKey(ticket.credential);
    await this.#db.query(
      "INSERT INTO signin_tickets (id, account_id, credential_kind, credential_ref, method, client, user_agent, created_at, expires_at, attempts) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0)",
      [ticket.id, ticket.accountId, key.kind, key.ref, ticket.method, ticket.client, ticket.userAgent?.slice(0, 300) ?? null, ticket.createdAt, ticket.expiresAt],
    );
  }

  /** An unused ticket, expired or not (the caller checks). */
  async get(id: string): Promise<Ticket | undefined> {
    const [row] = await this.#db.query<TicketRow>("SELECT * FROM signin_tickets WHERE id = $1 AND consumed_at IS NULL", [id]);
    if (!row) return undefined;
    return {
      id: row.id,
      accountId: row.account_id,
      credential: refFromKey(row.credential_kind, row.credential_ref),
      method: row.method,
      client: row.client === "app" ? "app" : "web",
      userAgent: row.user_agent,
      createdAt: Number(row.created_at),
      expiresAt: Number(row.expires_at),
      attempts: Number(row.attempts),
    };
  }

  async recordFailure(id: string): Promise<number> {
    const [row] = await this.#db.query<{ attempts: number }>("UPDATE signin_tickets SET attempts = attempts + 1 WHERE id = $1 RETURNING attempts", [id]);
    return Number(row?.attempts ?? Number.POSITIVE_INFINITY);
  }

  async consume(id: string, now: number): Promise<boolean> {
    return (await this.#db.query("UPDATE signin_tickets SET consumed_at = $2 WHERE id = $1 AND consumed_at IS NULL RETURNING id", [id, now])).length === 1;
  }

  async sweep(before: number): Promise<number> {
    return (await this.#db.query("DELETE FROM signin_tickets WHERE expires_at < $1 RETURNING id", [before])).length;
  }
}

// --- the OAuth round trip -------------------------------------------------------------------------

export type OAuthState = {
  /** The hash of the `state` sent to the provider. */
  id: string;
  /** The hash of the browser-binding cookie set when the flow started. */
  bindingHash: string;
  providerId: string;
  mode: "signin" | "link";
  /** For "link": the account the flow started from. */
  accountId: string | null;
  codeVerifier: string;
  createdAt: number;
  expiresAt: number;
};

type OAuthStateRow = {
  id: string;
  binding_hash: string;
  provider_id: string;
  mode: string;
  account_id: string | null;
  code_verifier: string;
  created_at: number;
  expires_at: number;
};

export class SqlOAuthStateStore {
  readonly #db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  async create(state: OAuthState): Promise<void> {
    await this.#db.query(
      "INSERT INTO oauth_states (id, binding_hash, provider_id, mode, account_id, code_verifier, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
      [state.id, state.bindingHash, state.providerId, state.mode, state.accountId, state.codeVerifier, state.createdAt, state.expiresAt],
    );
  }

  /** Read and delete in one go: a state works once, whatever happens next. */
  async take(id: string): Promise<OAuthState | undefined> {
    const [row] = await this.#db.query<OAuthStateRow>("DELETE FROM oauth_states WHERE id = $1 RETURNING *", [id]);
    if (!row) return undefined;
    return {
      id: row.id,
      bindingHash: row.binding_hash,
      providerId: row.provider_id,
      mode: row.mode === "link" ? "link" : "signin",
      accountId: row.account_id,
      codeVerifier: row.code_verifier,
      createdAt: Number(row.created_at),
      expiresAt: Number(row.expires_at),
    };
  }

  async sweep(before: number): Promise<number> {
    return (await this.#db.query("DELETE FROM oauth_states WHERE expires_at < $1 RETURNING id", [before])).length;
  }
}
