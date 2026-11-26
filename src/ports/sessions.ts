// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Sessions, and the account they belong to: one account, several kinds of
// credential, any of them able to log in. Email is the anchor: every
// account keeps at least one verified email.
//
// The rules that make that safe are the work, not the storage:
//   * linking a credential that already belongs to another account is refused;
//   * unlinking the last credential is refused — it orphans the account;
//   * linking needs a fresh "link"-purpose proof from the credential being
//     added, not just a session from the one already there.

import type { Result } from "../core/result.ts";
import type { OAuthProviderId } from "./oauth.ts";

/** One way of proving you are the account holder. */
export type CredentialRef =
  | { kind: "email"; email: string }
  | { kind: "wallet"; rewardAddress: string }
  | { kind: "oauth"; providerId: OAuthProviderId; subject: string };

/** Who holds the session: a browser (cookie) or an app (bearer token). */
export type SessionClient = "web" | "app";

/** What is worth remembering about a credential besides what it is. */
export type CredentialInfo = {
  /** A wallet's own name, as CIP-30 reported it ("Lace", "Eternl"). */
  label?: string;
  /** A wallet's Ed25519 public key, hex. Public; shown as a hint once signed in. */
  publicKeyHex?: string;
};

export type LinkedCredential = CredentialInfo & {
  ref: CredentialRef;
  linkedAt: number;
  lastUsedAt?: number;
};

export type LinkedAccount = {
  /** Opaque, stable, never derived from a credential — credentials can be unlinked. */
  accountId: string;
  credentials: readonly LinkedCredential[];
  createdAt: number;
};

export type Session = {
  /** The hash of the session token. The token itself is never stored. */
  id: string;
  accountId: string;
  client: SessionClient;
  /** Which credential was actually used for this login. */
  credential: CredentialRef;
  issuedAt: number;
  expiresAt: number;
};

export interface SessionStore {
  create(session: Session): Promise<void>;
  get(id: string): Promise<Session | undefined>;
  /** True if a live session was revoked, false if it was unknown or already gone. */
  revoke(id: string): Promise<boolean>;
  /** Every session for an account — the "sign out everywhere" primitive. Returns the count. */
  revokeAllForAccount(accountId: string): Promise<number>;
  sweep(now: number): Promise<number>;
}

/** Turns a presented token (cookie or bearer) into a live session, or nothing. */
export interface SessionAuthenticator {
  authenticate(token: string, now: number): Promise<Session | undefined>;
}

export interface AccountLinkStore {
  findByCredential(ref: CredentialRef): Promise<LinkedAccount | undefined>;
  get(accountId: string): Promise<LinkedAccount | undefined>;
  /** Creates an account holding exactly one credential. */
  create(accountId: string, first: CredentialRef, now: number, info?: CredentialInfo): Promise<Result<LinkedAccount>>;
  /** Refuses a credential already attached to another account; a no-op if already on this one. */
  link(accountId: string, ref: CredentialRef, now: number, info?: CredentialInfo): Promise<Result<LinkedAccount>>;
  /** Refuses removing the last credential on the account, and the last email. */
  unlink(accountId: string, ref: CredentialRef): Promise<Result<LinkedAccount>>;
  /** Record that a credential was just used to sign in. */
  touch(ref: CredentialRef, now: number): Promise<void>;
}
