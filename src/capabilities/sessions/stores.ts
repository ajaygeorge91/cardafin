// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// SQL stores for the sessions module, on the SqlDatabase port — so the same
// code runs on SQLite (tests, dev console) and Postgres (production), and
// `store.contract.ts` checks both.

import { fail, isCardafinError } from "../../core/errors.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import type { SqlDatabase, SqlExecutor } from "../../ports/database.ts";
import type {
  AccountLinkStore,
  CredentialInfo,
  CredentialRef,
  LinkedAccount,
  LinkedCredential,
  Session,
  SessionAuthenticator,
  SessionClient,
  SessionStore,
} from "../../ports/sessions.ts";
import { sessionIdOf } from "./tokens.ts";

// --- credentials <-> rows ---------------------------------------------------

export function refKey(ref: CredentialRef): { kind: string; ref: string } {
  switch (ref.kind) {
    case "email":
      return { kind: "email", ref: ref.email };
    case "wallet":
      return { kind: "wallet", ref: ref.rewardAddress };
    case "oauth":
      return { kind: "oauth", ref: `${ref.providerId}:${ref.subject}` };
  }
}

export function refFromKey(kind: string, ref: string): CredentialRef {
  if (kind === "email") return { kind: "email", email: ref };
  if (kind === "wallet") return { kind: "wallet", rewardAddress: ref };
  const split = ref.indexOf(":");
  return { kind: "oauth", providerId: ref.slice(0, split), subject: ref.slice(split + 1) };
}

type CredentialRow = {
  kind: string;
  ref: string;
  label: string | null;
  public_key: string | null;
  linked_at: number;
  last_used_at: number | null;
};

function toLinked(row: CredentialRow): LinkedCredential {
  return {
    ref: refFromKey(row.kind, row.ref),
    linkedAt: row.linked_at,
    ...(row.last_used_at !== null ? { lastUsedAt: row.last_used_at } : {}),
    ...(row.label !== null ? { label: row.label } : {}),
    ...(row.public_key !== null ? { publicKeyHex: row.public_key } : {}),
  };
}

function alreadyLinkedElsewhere(): Result<never> {
  return fail("CONFLICT", "this sign-in method already belongs to another profile", { reason: "linked-elsewhere" });
}

// --- accounts and their credentials ----------------------------------------------

export class SqlAccountLinkStore implements AccountLinkStore {
  readonly #db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  async #load(q: SqlExecutor, accountId: string): Promise<LinkedAccount | undefined> {
    const [account] = await q.query<{ created_at: number }>("SELECT created_at FROM accounts WHERE id = $1", [accountId]);
    if (!account) return undefined;
    const rows = await q.query<CredentialRow>(
      "SELECT kind, ref, label, public_key, linked_at, last_used_at FROM account_credentials WHERE account_id = $1 ORDER BY linked_at, kind, ref",
      [accountId],
    );
    return { accountId, createdAt: account.created_at, credentials: rows.map(toLinked) };
  }

  async #owner(q: SqlExecutor, ref: CredentialRef): Promise<string | undefined> {
    const key = refKey(ref);
    const [row] = await q.query<{ account_id: string }>(
      "SELECT account_id FROM account_credentials WHERE kind = $1 AND ref = $2",
      [key.kind, key.ref],
    );
    return row?.account_id;
  }

  async findByCredential(ref: CredentialRef): Promise<LinkedAccount | undefined> {
    const owner = await this.#owner(this.#db, ref);
    return owner ? this.#load(this.#db, owner) : undefined;
  }

  async get(accountId: string): Promise<LinkedAccount | undefined> {
    return this.#load(this.#db, accountId);
  }

  async create(accountId: string, first: CredentialRef, now: number, info: CredentialInfo = {}): Promise<Result<LinkedAccount>> {
    const key = refKey(first);
    try {
      const account = await this.#db.transaction(async (tx) => {
        await tx.query("INSERT INTO accounts (id, created_at) VALUES ($1, $2)", [accountId, now]);
        await tx.query(
          "INSERT INTO account_credentials (kind, ref, account_id, label, public_key, linked_at) VALUES ($1, $2, $3, $4, $5, $6)",
          [key.kind, key.ref, accountId, info.label ?? null, info.publicKeyHex ?? null, now],
        );
        return this.#load(tx, accountId);
      });
      return ok(account!);
    } catch (e) {
      if (isCardafinError(e) && e.code === "CONFLICT") {
        const details = e.details as { table?: string };
        return details.table === "accounts"
          ? fail("CONFLICT", "an account with this id already exists", { reason: "account-exists" })
          : alreadyLinkedElsewhere();
      }
      throw e;
    }
  }

  async link(accountId: string, ref: CredentialRef, now: number, info: CredentialInfo = {}): Promise<Result<LinkedAccount>> {
    const key = refKey(ref);
    try {
      return await this.#db.transaction(async (tx): Promise<Result<LinkedAccount>> => {
        const account = await this.#load(tx, accountId);
        if (!account) {
          return fail("INVALID_REQUEST", "no such account");
        }
        const owner = await this.#owner(tx, ref);
        if (owner === accountId) {
          // Already here: keep it, refresh what we know about it.
          await tx.query(
            "UPDATE account_credentials SET label = COALESCE($3, label), public_key = COALESCE($4, public_key) WHERE kind = $1 AND ref = $2",
            [key.kind, key.ref, info.label ?? null, info.publicKeyHex ?? null],
          );
          return ok((await this.#load(tx, accountId))!);
        }
        if (owner !== undefined) {
          return alreadyLinkedElsewhere();
        }
        await tx.query(
          "INSERT INTO account_credentials (kind, ref, account_id, label, public_key, linked_at) VALUES ($1, $2, $3, $4, $5, $6)",
          [key.kind, key.ref, accountId, info.label ?? null, info.publicKeyHex ?? null, now],
        );
        return ok((await this.#load(tx, accountId))!);
      });
    } catch (e) {
      // Two links of one credential racing: the database refuses the second.
      if (isCardafinError(e) && e.code === "CONFLICT") {
        return alreadyLinkedElsewhere();
      }
      throw e;
    }
  }

  async unlink(accountId: string, ref: CredentialRef): Promise<Result<LinkedAccount>> {
    const key = refKey(ref);
    return this.#db.transaction(async (tx): Promise<Result<LinkedAccount>> => {
      const account = await this.#load(tx, accountId);
      const present = account?.credentials.some((c) => {
        const k = refKey(c.ref);
        return k.kind === key.kind && k.ref === key.ref;
      });
      if (!account || !present) {
        return fail("INVALID_REQUEST", "that sign-in method is not on this profile");
      }
      if (account.credentials.length === 1) {
        return fail("CONFLICT", "this is the profile's only sign-in method", { reason: "last-credential" });
      }
      if (key.kind === "email" && account.credentials.filter((c) => c.ref.kind === "email").length === 1) {
        return fail("CONFLICT", "a profile always keeps at least one email", { reason: "last-email" });
      }
      await tx.query("DELETE FROM account_credentials WHERE kind = $1 AND ref = $2 AND account_id = $3", [key.kind, key.ref, accountId]);
      return ok((await this.#load(tx, accountId))!);
    });
  }

  async touch(ref: CredentialRef, now: number): Promise<void> {
    const key = refKey(ref);
    await this.#db.query("UPDATE account_credentials SET last_used_at = $3 WHERE kind = $1 AND ref = $2", [key.kind, key.ref, now]);
  }
}

// --- sessions ----------------------------------------------------------------

type SessionRow = {
  id: string;
  account_id: string;
  credential_kind: string;
  credential_ref: string;
  client: string;
  issued_at: number;
  expires_at: number;
};

function toSession(row: SessionRow): Session {
  return {
    id: row.id,
    accountId: row.account_id,
    client: row.client === "app" ? "app" : "web",
    credential: refFromKey(row.credential_kind, row.credential_ref),
    issuedAt: row.issued_at,
    expiresAt: row.expires_at,
  };
}

export class SqlSessionStore implements SessionStore, SessionAuthenticator {
  readonly #db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  /** `details` are for the session list: how it signed in, and on what. */
  async create(session: Session, details: SessionDetails = {}): Promise<void> {
    const key = refKey(session.credential);
    await this.#db.query(
      "INSERT INTO sessions (id, account_id, credential_kind, credential_ref, client, issued_at, expires_at, method, user_agent, last_seen_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $6)",
      [session.id, session.accountId, key.kind, key.ref, session.client, session.issuedAt, session.expiresAt, details.method ?? null, details.userAgent?.slice(0, 300) ?? null],
    );
  }

  /** Every live session of an account, newest first, with what the list shows. */
  async listForAccount(accountId: string, now: number): Promise<ListedSession[]> {
    const rows = await this.#db.query<SessionRow & { method: string | null; user_agent: string | null; last_seen_at: number | null }>(
      "SELECT * FROM sessions WHERE account_id = $1 AND expires_at > $2 ORDER BY COALESCE(last_seen_at, issued_at) DESC, issued_at DESC",
      [accountId, now],
    );
    return rows.map((row) => ({
      session: toSession(row),
      method: row.method,
      userAgent: row.user_agent,
      lastSeenAt: row.last_seen_at ?? row.issued_at,
    }));
  }

  /** One session of this account; false if it is not this account's. */
  async revokeForAccount(accountId: string, id: string): Promise<boolean> {
    return (await this.#db.query("DELETE FROM sessions WHERE id = $1 AND account_id = $2 RETURNING id", [id, accountId])).length > 0;
  }

  /** Every session of the account but one: "sign out everywhere else". */
  async revokeOthers(accountId: string, keepId: string): Promise<number> {
    return (await this.#db.query("DELETE FROM sessions WHERE account_id = $1 AND id <> $2 RETURNING id", [accountId, keepId])).length;
  }

  async get(id: string): Promise<Session | undefined> {
    const [row] = await this.#db.query<SessionRow>("SELECT * FROM sessions WHERE id = $1", [id]);
    return row ? toSession(row) : undefined;
  }

  async revoke(id: string): Promise<boolean> {
    return (await this.#db.query("DELETE FROM sessions WHERE id = $1 RETURNING id", [id])).length > 0;
  }

  async revokeAllForAccount(accountId: string): Promise<number> {
    return (await this.#db.query("DELETE FROM sessions WHERE account_id = $1 RETURNING id", [accountId])).length;
  }

  /** Sessions opened with one credential, e.g. a wallet being unlinked. */
  async revokeByCredential(accountId: string, ref: CredentialRef): Promise<number> {
    const key = refKey(ref);
    return (
      await this.#db.query(
        "DELETE FROM sessions WHERE account_id = $1 AND credential_kind = $2 AND credential_ref = $3 RETURNING id",
        [accountId, key.kind, key.ref],
      )
    ).length;
  }

  async sweep(now: number): Promise<number> {
    return (await this.#db.query("DELETE FROM sessions WHERE expires_at <= $1 RETURNING id", [now])).length;
  }

  async authenticate(token: string, now: number): Promise<Session | undefined> {
    const session = await this.get(sessionIdOf(token));
    if (!session || session.expiresAt <= now) return undefined;
    // "Last active", to the nearest few minutes: one write per session per SEEN_EVERY_MS at most.
    await this.#db.query("UPDATE sessions SET last_seen_at = $2 WHERE id = $1 AND (last_seen_at IS NULL OR last_seen_at < $3)", [
      session.id,
      now,
      now - SEEN_EVERY_MS,
    ]);
    return session;
  }
}

const SEEN_EVERY_MS = 5 * 60 * 1000;

/** How a session signed in: email code, password, wallet, google. */
export type SessionDetails = { method?: string; userAgent?: string };

export type ListedSession = { session: Session; method: string | null; userAgent: string | null; lastSeenAt: number };

/** For callers that want a new session from a token they just made. */
export function sessionFor(
  token: string,
  accountId: string,
  credential: CredentialRef,
  client: SessionClient,
  now: number,
  ttlMs: number,
): Session {
  return { id: sessionIdOf(token), accountId, credential, client, issuedAt: now, expiresAt: now + ttlMs };
}

// --- email codes (private to this module) -----------------------------------------

export type EmailCodeRow = {
  id: string;
  email: string;
  /** "login" signs in (or up); "link" adds the email to a signed-in profile. Default "login". */
  purpose?: string;
  code_hash: string;
  created_at: number;
  expires_at: number;
  attempts: number;
};

export class SqlEmailCodeStore {
  readonly #db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  /** Every code sent to the address, whatever it was for: the hourly limit is per inbox. */
  async countSince(email: string, since: number): Promise<number> {
    const [row] = await this.#db.query<{ n: number }>("SELECT COUNT(*) AS n FROM email_codes WHERE email = $1 AND created_at > $2", [email, since]);
    return Number(row?.n ?? 0);
  }

  /** A new code replaces any outstanding one for the same purpose: only the latest email works. */
  async replace(row: EmailCodeRow, now: number): Promise<void> {
    const purpose = row.purpose ?? "login";
    await this.#db.transaction(async (tx) => {
      await tx.query("UPDATE email_codes SET consumed_at = $2 WHERE email = $1 AND purpose = $3 AND consumed_at IS NULL", [row.email, now, purpose]);
      await tx.query(
        "INSERT INTO email_codes (id, email, code_hash, created_at, expires_at, attempts, purpose) VALUES ($1, $2, $3, $4, $5, 0, $6)",
        [row.id, row.email, row.code_hash, row.created_at, row.expires_at, purpose],
      );
    });
  }

  async outstanding(email: string, purpose = "login"): Promise<EmailCodeRow | undefined> {
    const [row] = await this.#db.query<EmailCodeRow>(
      "SELECT id, email, code_hash, created_at, expires_at, attempts FROM email_codes WHERE email = $1 AND purpose = $2 AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1",
      [email, purpose],
    );
    return row;
  }

  /** Counts a wrong guess; returns the attempts used so far. */
  async recordFailure(id: string): Promise<number> {
    const [row] = await this.#db.query<{ attempts: number }>("UPDATE email_codes SET attempts = attempts + 1 WHERE id = $1 RETURNING attempts", [id]);
    return row?.attempts ?? Number.POSITIVE_INFINITY;
  }

  /** Single use: true for exactly one caller, however many race. */
  async consume(id: string, now: number): Promise<boolean> {
    return (await this.#db.query("UPDATE email_codes SET consumed_at = $2 WHERE id = $1 AND consumed_at IS NULL RETURNING id", [id, now])).length === 1;
  }

  async sweep(before: number): Promise<number> {
    return (await this.#db.query("DELETE FROM email_codes WHERE expires_at < $1 RETURNING id", [before])).length;
  }
}

