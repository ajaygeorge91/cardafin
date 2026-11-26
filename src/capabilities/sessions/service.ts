// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Signing in, and the sign-in methods on an account.
//
// Email is the anchor: signing in with an email that has no account creates
// one (sign-up), while a wallet that is on no account gets a polite "not
// yet" — the person signs up with email, then links the wallet.
//
// The link rules live here and in the stores, each with a test:
//   * one credential, one account — a wallet on another profile is refused;
//   * linking a wallet needs a fresh signature for purpose "link" from that
//     wallet; a login signature, or a session alone, is not enough;
//   * the last email, and the last credential, cannot be removed.
//
// Second factor: with an authenticator app on, a password or an email code
// is only the first step — the answer is a short-lived ticket, finished with
// a code from the app (or a recovery code). A wallet signature is already
// proof of something you hold, so wallet sign-in stays one step.

import { maskEmail } from "../../core/email.ts";
import { CardafinError, fail } from "../../core/errors.ts";
import type { Network } from "../../core/network.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import type { Clock } from "../../ports/clock.ts";
import type { IdentityVerifier, VerifiedIdentity } from "../../ports/identity.ts";
import type { Logger } from "../../ports/logger.ts";
import type { Mailer } from "../../ports/mailer.ts";
import type { OAuthProvider } from "../../ports/oauth.ts";
import type { PeopleDirectory } from "../../ports/people.ts";
import type { AccountLinkStore, CredentialRef, LinkedAccount, Session, SessionClient } from "../../ports/sessions.ts";
import type { SqlDatabase } from "../../ports/database.ts";
import { SqlOAuthStateStore, SqlPasswordStore, SqlTicketStore, SqlTotpStore } from "./factors.ts";
import { decoyHash, hashPassword, passwordProblem, verifyPassword } from "./password.ts";
import type { WalletProof } from "./requests.ts";
import type { ListedSession, SqlSessionStore } from "./stores.ts";
import { refKey, sessionFor, SqlEmailCodeStore } from "./stores.ts";
import { hashEmailCode, newAccountId, newCodeId, newEmailCode, newOpaque, newSessionToken, pkceChallenge, sameHash, sha256Hex } from "./tokens.ts";
import {
  hashRecoveryCode,
  looksLikeRecoveryCode,
  matchTotp,
  newRecoveryCode,
  newTotpSecret,
  otpauthUri,
  RECOVERY_CODE_COUNT,
} from "./totp.ts";

export const CODE_TTL_MS = 10 * 60 * 1000;
export const CODE_MAX_ATTEMPTS = 5;
export const CODES_PER_EMAIL_PER_HOUR = 5;
export const CODES_PER_CLIENT_PER_HOUR = 20;
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Wrong passwords: per address (known or not) and per client, in a sliding window. */
export const PASSWORD_FAILS_PER_EMAIL = 5;
export const PASSWORD_FAILS_PER_CLIENT = 20;
export const PASSWORD_FAIL_WINDOW_MS = 15 * 60 * 1000;
/** The second step: a ticket lives 5 minutes and takes 5 wrong codes. */
export const TICKET_TTL_MS = 5 * 60 * 1000;
export const TICKET_MAX_ATTEMPTS = 5;
/** Wrong authenticator codes per account, across tickets and settings. */
export const TOTP_FAILS_PER_ACCOUNT = 10;
/** A pending authenticator setup must be confirmed within this. */
export const TOTP_SETUP_TTL_MS = 15 * 60 * 1000;
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

/** A fixed-window counter per key, in memory: enough for one process. */
export class RateLimiter {
  readonly #hits = new Map<string, number[]>();
  readonly #limit: number;
  readonly #windowMs: number;

  constructor(limit: number, windowMs: number) {
    this.#limit = limit;
    this.#windowMs = windowMs;
  }

  /** True while the key is at its limit. Counts nothing. */
  full(key: string, now: number): boolean {
    return (this.#hits.get(key) ?? []).filter((t) => t > now - this.#windowMs).length >= this.#limit;
  }

  /** Counts a hit; false if the key is already at its limit. */
  take(key: string, now: number): boolean {
    const recent = (this.#hits.get(key) ?? []).filter((t) => t > now - this.#windowMs);
    if (recent.length >= this.#limit) {
      this.#hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.#hits.set(key, recent);
    return true;
  }
}

export type SignedIn = {
  session: Session;
  /** Shown to its holder once: as a cookie (web) or in the response (app). */
  token: string;
  account: LinkedAccount;
  /** True when this sign-in created the account. */
  created: boolean;
};

/** The first step was right, and the account wants a code from its authenticator app too. */
export type NeedsSecondFactor = { signedIn: false; needs: "totp"; ticket: string; expiresAt: number };

/** What a password or email-code sign-in answers: in, or one more step. */
export type SignInStep = ({ signedIn: true } & SignedIn) | NeedsSecondFactor;

export type WalletSignInResult =
  | ({ signedIn: true } & SignedIn)
  | { signedIn: false; reason: "no-account"; rewardAddress: string };

/** Who is asking, for the session list. */
export type ClientInfo = { client: SessionClient; userAgent?: string };

export type SignInDeps = {
  accounts: AccountLinkStore;
  sessions: SqlSessionStore;
  codes: SqlEmailCodeStore;
  passwords: SqlPasswordStore;
  totp: SqlTotpStore;
  tickets: SqlTicketStore;
  oauthStates: SqlOAuthStateStore;
  mailer: Mailer;
  identity: IdentityVerifier;
  network: Network;
  clock: Clock;
  log: Logger;
  /** For the authenticator app's label: the username, when there is one. */
  people?: PeopleDirectory;
};

/** The module's own stores, on one database. */
export function sqlSignInStores(db: SqlDatabase) {
  return {
    codes: new SqlEmailCodeStore(db),
    passwords: new SqlPasswordStore(db),
    totp: new SqlTotpStore(db),
    tickets: new SqlTicketStore(db),
    oauthStates: new SqlOAuthStateStore(db),
  };
}

/** Every way into an account, as its holder sees them on the profile page. */
export type MethodsView = {
  emails: { email: string; verified: true; linkedAt: number; lastUsedAt: number | null; removable: boolean; reason: string | null }[];
  password: { set: boolean; updatedAt: number | null; removable: boolean; reason: string | null };
  totp: { enabled: boolean; enabledAt: number | null; recoveryCodesLeft: number };
  google: { linked: boolean; email: string | null; linkedAt: number | null; lastUsedAt: number | null; removable: boolean; reason: string | null };
  wallets: { rewardAddress: string; label: string | null; linkedAt: number; lastUsedAt: number | null; removable: boolean; reason: string | null }[];
};

export type SessionListView = {
  id: string;
  current: boolean;
  client: SessionClient;
  method: string | null;
  signedInWith: { kind: string; value: string; label: string | null };
  userAgent: string | null;
  issuedAt: number;
  lastSeenAt: number;
  expiresAt: number;
};

const ONLY_WAY_IN = "This is the only way you can sign in. Add another first.";
const LAST_EMAIL = "A profile keeps at least one email.";

function sameRef(a: CredentialRef, b: CredentialRef): boolean {
  const x = refKey(a);
  const y = refKey(b);
  return x.kind === y.kind && x.ref === y.ref;
}

/** The method a credential signs in with, for the session list. */
function methodOf(ref: CredentialRef): string {
  return ref.kind === "email" ? "email-code" : ref.kind === "wallet" ? "wallet" : ref.providerId;
}

function emailBody(code: string, purpose: "login" | "link" = "login"): { subject: string; text: string; html: string } {
  const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
  const what = purpose === "link" ? "code to add this email" : "sign-in code";
  return {
    subject: `${spaced} is your cardafin ${what}`,
    text: [
      `Your cardafin ${what} is ${spaced}.`,
      "",
      "It works once and expires in 10 minutes.",
      "If you did not ask for it, you can ignore this email: nobody can sign in without the code.",
    ].join("\n"),
    html: `<div style="font-family:system-ui,sans-serif;max-width:420px;margin:auto;padding:24px;color:#0b1c33">
<p style="font-size:15px">Your cardafin ${what} is</p>
<p style="font-size:34px;font-weight:800;letter-spacing:6px;margin:8px 0 16px">${spaced}</p>
<p style="font-size:14px;color:#4d6580">It works once and expires in 10 minutes. If you did not ask for it, you can ignore this email.</p>
</div>`,
  };
}

export class SignInService {
  readonly #d: SignInDeps;
  readonly #perClient = new RateLimiter(CODES_PER_CLIENT_PER_HOUR, HOUR);
  readonly #passwordFailsByEmail = new RateLimiter(PASSWORD_FAILS_PER_EMAIL, PASSWORD_FAIL_WINDOW_MS);
  readonly #passwordFailsByClient = new RateLimiter(PASSWORD_FAILS_PER_CLIENT, HOUR);
  readonly #totpFails = new RateLimiter(TOTP_FAILS_PER_ACCOUNT, PASSWORD_FAIL_WINDOW_MS);

  constructor(deps: SignInDeps) {
    this.#d = deps;
  }

  // --- email ------------------------------------------------------------------

  /**
   * Send a code. The answer is the same whether or not the email has an
   * account, so nobody can use this to find out who is registered.
   */
  async startEmail(email: string, clientIp: string, purpose: "login" | "link" = "login"): Promise<Result<{ sentTo: string; expiresAt: number }>> {
    const now = this.#d.clock.now();
    if (!this.#perClient.take(clientIp, now)) {
      return fail("RATE_LIMITED", "too many codes requested from here; try again later");
    }
    if ((await this.#d.codes.countSince(email, now - HOUR)) >= CODES_PER_EMAIL_PER_HOUR) {
      return fail("RATE_LIMITED", "too many codes sent to this email in the last hour; use the latest one, or try again later");
    }
    const id = newCodeId();
    const code = newEmailCode();
    await this.#d.codes.replace(
      { id, email, code_hash: hashEmailCode(id, code), created_at: now, expires_at: now + CODE_TTL_MS, attempts: 0, purpose },
      now,
    );
    await this.#d.mailer.send({ to: email, ...emailBody(code, purpose) });
    this.#d.log.info("sign-in code sent", { to: maskEmail(email) });
    return ok({ sentTo: maskEmail(email), expiresAt: now + CODE_TTL_MS });
  }

  /** Check and use up an emailed code. */
  async #useCode(email: string, code: string, purpose: "login" | "link"): Promise<Result<true>> {
    const now = this.#d.clock.now();
    const outstanding = await this.#d.codes.outstanding(email, purpose);
    if (!outstanding || outstanding.expires_at <= now) {
      return fail("INVALID_CODE", "that code has expired or was never sent; request a new one", { reason: "expired" });
    }
    if (outstanding.attempts >= CODE_MAX_ATTEMPTS) {
      return fail("INVALID_CODE", "too many wrong codes; request a new one", { reason: "too-many-attempts" });
    }
    if (!sameHash(hashEmailCode(outstanding.id, code), outstanding.code_hash)) {
      const used = await this.#d.codes.recordFailure(outstanding.id);
      const left = Math.max(0, CODE_MAX_ATTEMPTS - used);
      return fail("INVALID_CODE", left > 0 ? `that code is not right; ${left} ${left === 1 ? "try" : "tries"} left` : "too many wrong codes; request a new one", {
        reason: "wrong-code",
        attemptsLeft: left,
      });
    }
    if (!(await this.#d.codes.consume(outstanding.id, now))) {
      return fail("INVALID_CODE", "that code has already been used; request a new one", { reason: "used" });
    }
    return ok(true);
  }

  async verifyEmail(email: string, code: string, client: SessionClient, userAgent?: string): Promise<Result<SignInStep>> {
    const used = await this.#useCode(email, code, "login");
    if (!used.ok) return used;
    const now = this.#d.clock.now();
    const ref: CredentialRef = { kind: "email", email };
    let account = await this.#d.accounts.findByCredential(ref);
    let created = false;
    if (!account) {
      const made = await this.#d.accounts.create(newAccountId(), ref, now);
      if (made.ok) {
        account = made.value;
        created = true;
      } else {
        // Two first sign-ins with one email racing: the other one won.
        account = await this.#d.accounts.findByCredential(ref);
        if (!account) return made;
      }
    }
    return ok(await this.#firstStepDone(account, ref, "email-code", { client, ...(userAgent ? { userAgent } : {}) }, created));
  }

  /** Add an email to the signed-in profile: a code to that address first. */
  async startEmailLink(session: Session, email: string, clientIp: string): Promise<Result<{ sentTo: string; expiresAt: number }>> {
    const account = await this.#account(session);
    if (account.credentials.some((c) => c.ref.kind === "email" && c.ref.email === email)) {
      return fail("INVALID_REQUEST", "that email is already on your profile", { field: "email", reason: "already-here" });
    }
    return this.startEmail(email, clientIp, "link");
  }

  /**
   * The code from the new address adds it. With `replace`, the email it
   * replaces comes off in the same step ("Verify & replace").
   */
  async verifyEmailLink(session: Session, email: string, code: string, replace?: string): Promise<Result<LinkedAccount>> {
    const used = await this.#useCode(email, code, "link");
    if (!used.ok) return used;
    const linked = await this.#d.accounts.link(session.accountId, { kind: "email", email }, this.#d.clock.now());
    if (!linked.ok || replace === undefined || replace === email) return linked;
    const removed = await this.unlink(session, { kind: "email", email: replace });
    return removed.ok ? removed : linked;
  }

  // --- password ------------------------------------------------------------------------------

  /**
   * Email and password. One answer for an unknown email, an email with no
   * password and a wrong password — and they take the same time.
   */
  async passwordSignIn(email: string, password: string, info: ClientInfo, clientIp: string): Promise<Result<SignInStep>> {
    const now = this.#d.clock.now();
    if (this.#passwordFailsByEmail.full(email, now) || this.#passwordFailsByClient.full(clientIp, now)) {
      return fail("RATE_LIMITED", "too many wrong passwords; wait 15 minutes, or sign in with an email code", { reason: "too-many-passwords" });
    }
    const ref: CredentialRef = { kind: "email", email };
    const account = await this.#d.accounts.findByCredential(ref);
    const stored = account ? await this.#d.passwords.get(account.accountId) : undefined;
    const matches = await verifyPassword(password, stored?.hash ?? (await decoyHash()));
    if (!account || !stored || !matches) {
      this.#passwordFailsByEmail.take(email, now);
      this.#passwordFailsByClient.take(clientIp, now);
      return fail("INVALID_CODE", "that email and password do not match", { reason: "wrong-password" });
    }
    return ok(await this.#firstStepDone(account, ref, "password", info, false));
  }

  /** Set a password, or change one: changing needs the current one. */
  async setPassword(session: Session, password: string, current?: string): Promise<Result<{ set: true; updatedAt: number }>> {
    const problem = passwordProblem(password);
    if (problem) return fail("INVALID_REQUEST", problem, { field: "password" });
    const existing = await this.#d.passwords.get(session.accountId);
    if (existing) {
      const now = this.#d.clock.now();
      if (this.#passwordFailsByClient.full(`account:${session.accountId}`, now)) {
        return fail("RATE_LIMITED", "too many wrong passwords; try again later", { reason: "too-many-passwords" });
      }
      if (current === undefined || !(await verifyPassword(current, existing.hash))) {
        this.#passwordFailsByClient.take(`account:${session.accountId}`, now);
        return fail("INVALID_CODE", "your current password is not right", { field: "currentPassword", reason: "wrong-password" });
      }
    }
    const now = this.#d.clock.now();
    await this.#d.passwords.set(session.accountId, await hashPassword(password), now);
    this.#d.log.info(existing ? "password changed" : "password set", { accountId: session.accountId });
    return ok({ set: true, updatedAt: now });
  }

  async removePassword(session: Session): Promise<Result<{ set: false }>> {
    const account = await this.#account(session);
    if (!(await this.#d.passwords.get(account.accountId))) {
      return fail("INVALID_REQUEST", "there is no password on this profile");
    }
    // Every account keeps an email, so a password is never the last way in;
    // the rule is still the rule.
    if (account.credentials.length === 0) {
      return fail("CONFLICT", "this is the profile's only sign-in method", { reason: "last-credential" });
    }
    await this.#d.passwords.remove(account.accountId);
    this.#d.log.info("password removed", { accountId: account.accountId });
    return ok({ set: false });
  }

  // --- authenticator app ---------------------------------------------------------------------------

  async #totpOn(accountId: string): Promise<boolean> {
    return Boolean((await this.#d.totp.get(accountId))?.secret);
  }

  /** A fresh secret for the app. Shown this once; on only after a code from the app confirms it. */
  async totpSetup(session: Session): Promise<Result<{ secret: string; uri: string }>> {
    const account = await this.#account(session);
    if (await this.#totpOn(account.accountId)) {
      return fail("CONFLICT", "the authenticator app is already on; turn it off first to set up another", { reason: "already-on" });
    }
    const person = await this.#d.people?.get(account.accountId);
    const email = account.credentials.flatMap((c) => (c.ref.kind === "email" ? [c.ref.email] : []))[0];
    const label = person?.username ?? email ?? account.accountId;
    const secret = newTotpSecret();
    await this.#d.totp.setPending(account.accountId, secret, this.#d.clock.now());
    return ok({ secret, uri: otpauthUri(secret, label) });
  }

  /** The first code from the app turns it on, and brings the recovery codes — shown once. */
  async totpEnable(session: Session, code: string): Promise<Result<{ enabled: true; recoveryCodes: string[] }>> {
    const now = this.#d.clock.now();
    const state = await this.#d.totp.get(session.accountId);
    if (state?.secret) return fail("CONFLICT", "the authenticator app is already on", { reason: "already-on" });
    if (!state?.pendingSecret || (state.pendingAt ?? 0) + TOTP_SETUP_TTL_MS <= now) {
      return fail("INVALID_REQUEST", "start the setup again: that key has expired", { reason: "no-setup" });
    }
    if (this.#totpFails.full(session.accountId, now)) {
      return fail("RATE_LIMITED", "too many wrong codes; try again later");
    }
    const step = matchTotp(state.pendingSecret, code, now);
    if (step === undefined) {
      this.#totpFails.take(session.accountId, now);
      return fail("INVALID_CODE", "that code is not right; check the time on your phone and try the next one", { reason: "wrong-code" });
    }
    if (!(await this.#d.totp.enable(session.accountId, state.pendingSecret, step, now))) {
      return fail("CONFLICT", "the setup changed while you were typing; start again", { reason: "no-setup" });
    }
    const recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    await this.#d.totp.replaceRecoveryCodes(session.accountId, recoveryCodes.map((c) => hashRecoveryCode(session.accountId, c)), now);
    this.#d.log.info("authenticator app turned on", { accountId: session.accountId });
    return ok({ enabled: true, recoveryCodes });
  }

  /** Turning it off needs a current code (or a recovery code). */
  async totpDisable(session: Session, code: string): Promise<Result<{ enabled: false }>> {
    if (!(await this.#totpOn(session.accountId))) return fail("INVALID_REQUEST", "the authenticator app is not on");
    const checked = await this.#secondFactor(session.accountId, code);
    if (!checked.ok) return checked;
    await this.#d.totp.remove(session.accountId);
    this.#d.log.info("authenticator app turned off", { accountId: session.accountId });
    return ok({ enabled: false });
  }

  /** A code from the app (each used once), or a recovery code (each used once). */
  async #secondFactor(accountId: string, input: string): Promise<Result<"totp" | "recovery">> {
    const now = this.#d.clock.now();
    if (this.#totpFails.full(accountId, now)) {
      return fail("RATE_LIMITED", "too many wrong codes; wait 15 minutes and try again", { reason: "too-many-codes" });
    }
    const code = input.replace(/\s/g, "");
    if (/^\d{6}$/.test(code)) {
      const state = await this.#d.totp.get(accountId);
      const step = state?.secret ? matchTotp(state.secret, code, now) : undefined;
      if (step !== undefined) {
        if (await this.#d.totp.useStep(accountId, step)) return ok("totp");
        this.#totpFails.take(accountId, now);
        return fail("INVALID_CODE", "that code was just used; wait for the next one", { reason: "reused-code" });
      }
    } else if (looksLikeRecoveryCode(code) && (await this.#d.totp.useRecoveryCode(accountId, hashRecoveryCode(accountId, code), now))) {
      this.#d.log.info("recovery code used", { accountId });
      return ok("recovery");
    }
    this.#totpFails.take(accountId, now);
    return fail("INVALID_CODE", "that code is not right", { reason: "wrong-code" });
  }

  /** The second step: the ticket from the first, and a code. */
  async finishSecondFactor(ticket: string, code: string): Promise<Result<SignedIn>> {
    const now = this.#d.clock.now();
    const id = sha256Hex(`ticket:${ticket}`);
    const found = await this.#d.tickets.get(id);
    if (!found || found.expiresAt <= now) {
      return fail("INVALID_CODE", "that sign-in took too long; start again", { reason: "expired" });
    }
    if (found.attempts >= TICKET_MAX_ATTEMPTS) {
      return fail("INVALID_CODE", "too many wrong codes; start again", { reason: "too-many-attempts" });
    }
    const checked = await this.#secondFactor(found.accountId, code);
    if (!checked.ok) {
      await this.#d.tickets.recordFailure(id);
      return checked;
    }
    if (!(await this.#d.tickets.consume(id, now))) {
      return fail("INVALID_CODE", "that sign-in was already finished; start again", { reason: "used" });
    }
    const account = await this.#d.accounts.get(found.accountId);
    if (!account || !account.credentials.some((c) => sameRef(c.ref, found.credential))) {
      return fail("INVALID_CODE", "that sign-in method is no longer on the profile; start again", { reason: "gone" });
    }
    return ok(await this.#open(account, found.credential, { client: found.client, ...(found.userAgent ? { userAgent: found.userAgent } : {}) }, now, false, found.method));
  }

  /** The first factor checked out: sign in, or hand out a ticket for the second. */
  async #firstStepDone(account: LinkedAccount, ref: CredentialRef, method: string, info: ClientInfo, created: boolean): Promise<SignInStep> {
    const now = this.#d.clock.now();
    if (!created && (await this.#totpOn(account.accountId))) {
      const ticket = newOpaque();
      await this.#d.tickets.create({
        id: sha256Hex(`ticket:${ticket}`),
        accountId: account.accountId,
        credential: ref,
        method,
        client: info.client,
        userAgent: info.userAgent ?? null,
        createdAt: now,
        expiresAt: now + TICKET_TTL_MS,
        attempts: 0,
      });
      await this.#d.tickets.sweep(now - HOUR);
      return { signedIn: false, needs: "totp", ticket, expiresAt: now + TICKET_TTL_MS };
    }
    return { signedIn: true, ...(await this.#open(account, ref, info, now, created, method)) };
  }

  // --- wallets ---------------------------------------------------------------------

  async #verify(proof: WalletProof, purpose: "login" | "link"): Promise<Result<VerifiedIdentity>> {
    const verified = await this.#d.identity.verify({
      signature: proof.signature,
      expectedDomain: proof.domain,
      network: this.#d.network,
      now: this.#d.clock.now(),
    });
    if (!verified.ok) return verified;
    if (verified.value.nonce !== proof.nonce) {
      return fail("INVALID_REQUEST", "the nonce sent does not match the challenge that was signed", { field: "nonce" });
    }
    if (verified.value.purpose !== purpose) {
      return fail(
        "INVALID_SIGNATURE",
        purpose === "link"
          ? "adding a wallet needs a signature made for linking; request a challenge with purpose \"link\""
          : "signing in needs a signature made for signing in; request a challenge with purpose \"login\"",
        { reason: "wrong-purpose", purpose: verified.value.purpose },
      );
    }
    return verified;
  }

  async walletSignIn(proof: WalletProof, client: SessionClient, userAgent?: string): Promise<Result<WalletSignInResult>> {
    const verified = await this.#verify(proof, "login");
    if (!verified.ok) return verified;
    const ref: CredentialRef = { kind: "wallet", rewardAddress: verified.value.rewardAddress };
    const account = await this.#d.accounts.findByCredential(ref);
    if (!account) {
      // Email first: a wallet cannot create a profile on its own.
      return ok({ signedIn: false, reason: "no-account", rewardAddress: verified.value.rewardAddress });
    }
    const now = this.#d.clock.now();
    // Keep the wallet's name and key current, for the profile page.
    await this.#d.accounts.link(account.accountId, ref, now, {
      publicKeyHex: verified.value.publicKeyHex,
      ...(proof.label ? { label: proof.label } : {}),
    });
    return ok({ signedIn: true, ...(await this.#open(account, ref, { client, ...(userAgent ? { userAgent } : {}) }, now, false, "wallet")) });
  }

  async linkWallet(session: Session, proof: WalletProof): Promise<Result<LinkedAccount>> {
    const verified = await this.#verify(proof, "link");
    if (!verified.ok) return verified;
    const linked = await this.#d.accounts.link(
      session.accountId,
      { kind: "wallet", rewardAddress: verified.value.rewardAddress },
      this.#d.clock.now(),
      { publicKeyHex: verified.value.publicKeyHex, ...(proof.label ? { label: proof.label } : {}) },
    );
    if (linked.ok) {
      this.#d.log.info("wallet linked", { accountId: session.accountId });
    }
    return linked;
  }

  async unlinkWallet(session: Session, rewardAddress: string): Promise<Result<LinkedAccount>> {
    return this.unlink(session, { kind: "wallet", rewardAddress });
  }

  /** Take a sign-in method off the profile. The last email, and the last method, stay. */
  async unlink(session: Session, ref: CredentialRef): Promise<Result<LinkedAccount>> {
    const result = await this.#d.accounts.unlink(session.accountId, ref);
    if (result.ok) {
      // A removed method keeps no way in: sessions it opened end with it.
      await this.#d.sessions.revokeByCredential(session.accountId, ref);
      this.#d.log.info("sign-in method removed", { accountId: session.accountId, kind: ref.kind });
    }
    return result;
  }

  // --- OAuth (Google) ------------------------------------------------------------------------------

  /**
   * Begin the round trip: a `state` for the provider to echo, a PKCE
   * verifier kept here, and a `binding` for the caller to set as a cookie so
   * the callback must come back to the same browser.
   */
  async oauthStart(provider: OAuthProvider, mode: "signin" | "link", redirectUri: string, session?: Session): Promise<Result<{ url: string; binding: string }>> {
    if (mode === "link" && !session) return fail("NOT_SIGNED_IN", "sign in first, then connect Google");
    const now = this.#d.clock.now();
    const state = newOpaque();
    const binding = newOpaque();
    const codeVerifier = newOpaque(48);
    await this.#d.oauthStates.sweep(now);
    await this.#d.oauthStates.create({
      id: sha256Hex(`oauth-state:${state}`),
      bindingHash: sha256Hex(`oauth-binding:${binding}`),
      providerId: provider.id,
      mode,
      accountId: mode === "link" ? session!.accountId : null,
      codeVerifier,
      createdAt: now,
      expiresAt: now + OAUTH_STATE_TTL_MS,
    });
    return ok({ url: provider.authorizeUrl({ state, redirectUri, codeChallenge: pkceChallenge(codeVerifier), scopes: ["openid", "email"] }), binding });
  }

  /**
   * The provider sent the browser back. The state must be one we issued,
   * unused, unexpired, for this provider and this browser; the code is
   * traded with the PKCE verifier. Then:
   *   * link — attach to the signed-in account that started it;
   *   * sign in — the account that already has this identity; else the one
   *     with this verified email (and attach it); else a new account,
   *     anchored on that email.
   */
  async oauthFinish(
    provider: OAuthProvider,
    input: { code: string; state: string; binding: string | undefined; redirectUri: string },
    info: ClientInfo,
    session?: Session,
  ): Promise<Result<{ mode: "link"; account: LinkedAccount } | { mode: "signin"; step: SignInStep }>> {
    const now = this.#d.clock.now();
    const state = await this.#d.oauthStates.take(sha256Hex(`oauth-state:${input.state}`));
    if (!state || state.expiresAt <= now || state.providerId !== provider.id) {
      return fail("INVALID_REQUEST", "that sign-in link has expired or was already used; start again", { reason: "bad-state" });
    }
    if (!input.binding || !sameHash(sha256Hex(`oauth-binding:${input.binding}`), state.bindingHash)) {
      return fail("INVALID_REQUEST", "that sign-in was started in another browser; start again here", { reason: "bad-state" });
    }
    const exchanged = await provider.exchangeCode(input.code, input.redirectUri, state.codeVerifier);
    if (!exchanged.ok) return exchanged;
    const who = exchanged.value;
    const ref: CredentialRef = { kind: "oauth", providerId: provider.id, subject: who.subject };
    const label = who.email && who.emailVerified ? who.email : undefined;

    if (state.mode === "link") {
      if (!session || session.accountId !== state.accountId) {
        return fail("NOT_SIGNED_IN", "sign in again, then connect Google", { reason: "session-changed" });
      }
      const linked = await this.#d.accounts.link(session.accountId, ref, now, label ? { label } : {});
      if (linked.ok) this.#d.log.info("oauth linked", { accountId: session.accountId, provider: provider.id });
      return linked.ok ? ok({ mode: "link", account: linked.value }) : linked;
    }

    const holder = await this.#d.accounts.findByCredential(ref);
    if (holder) {
      if (label) await this.#d.accounts.link(holder.accountId, ref, now, { label });
      return ok({ mode: "signin", step: await this.#firstStepDone(holder, ref, provider.id, info, false) });
    }
    if (!who.email || !who.emailVerified) {
      return fail("INVALID_REQUEST", "Google did not confirm that email address, so it cannot sign you in", { reason: "email-not-verified" });
    }
    const emailRef: CredentialRef = { kind: "email", email: who.email.toLowerCase() };
    const byEmail = await this.#d.accounts.findByCredential(emailRef);
    if (byEmail) {
      const linked = await this.#d.accounts.link(byEmail.accountId, ref, now, { label: who.email });
      if (!linked.ok) return linked;
      return ok({ mode: "signin", step: await this.#firstStepDone(linked.value, ref, provider.id, info, false) });
    }
    const made = await this.#d.accounts.create(newAccountId(), emailRef, now);
    if (!made.ok) return made;
    const linked = await this.#d.accounts.link(made.value.accountId, ref, now, { label: who.email });
    if (!linked.ok) return linked;
    return ok({ mode: "signin", step: await this.#firstStepDone(linked.value, ref, provider.id, info, true) });
  }

  // --- what the profile page shows ---------------------------------------------------------------------

  async #account(session: Session): Promise<LinkedAccount> {
    const account = await this.#d.accounts.get(session.accountId);
    if (!account) throw new CardafinError("NOT_SIGNED_IN", "this session's account no longer exists; sign in again");
    return account;
  }

  async methods(session: Session): Promise<MethodsView> {
    const account = await this.#account(session);
    const password = await this.#d.passwords.get(account.accountId);
    const totp = await this.#d.totp.get(account.accountId);
    const credentials = account.credentials;
    const emails = credentials.filter((c) => c.ref.kind === "email");
    const only = credentials.length <= 1;
    const removable = (kind: string): { removable: boolean; reason: string | null } =>
      only ? { removable: false, reason: ONLY_WAY_IN } : kind === "email" && emails.length <= 1 ? { removable: false, reason: LAST_EMAIL } : { removable: true, reason: null };
    const google = credentials.find((c) => c.ref.kind === "oauth" && c.ref.providerId === "google");
    return {
      emails: emails.map((c) => ({
        email: c.ref.kind === "email" ? c.ref.email : "",
        verified: true,
        linkedAt: c.linkedAt,
        lastUsedAt: c.lastUsedAt ?? null,
        ...removable("email"),
      })),
      password: { set: Boolean(password), updatedAt: password?.updatedAt ?? null, ...(credentials.length > 0 ? { removable: true, reason: null } : { removable: false, reason: ONLY_WAY_IN }) },
      totp: {
        enabled: Boolean(totp?.secret),
        enabledAt: totp?.enabledAt ?? null,
        recoveryCodesLeft: totp?.secret ? await this.#d.totp.recoveryCodesLeft(account.accountId) : 0,
      },
      google: google
        ? { linked: true, email: google.label ?? null, linkedAt: google.linkedAt, lastUsedAt: google.lastUsedAt ?? null, ...removable("oauth") }
        : { linked: false, email: null, linkedAt: null, lastUsedAt: null, removable: false, reason: null },
      wallets: credentials.flatMap((c) =>
        c.ref.kind === "wallet"
          ? [{ rewardAddress: c.ref.rewardAddress, label: c.label ?? null, linkedAt: c.linkedAt, lastUsedAt: c.lastUsedAt ?? null, ...removable("wallet") }]
          : [],
      ),
    };
  }

  async listSessions(session: Session): Promise<SessionListView[]> {
    const account = await this.#account(session);
    const listed = await this.#d.sessions.listForAccount(account.accountId, this.#d.clock.now());
    const labelOf = (ref: CredentialRef): string | null => account.credentials.find((c) => sameRef(c.ref, ref))?.label ?? null;
    return listed.map(({ session: s, method, userAgent, lastSeenAt }: ListedSession) => ({
      id: s.id,
      current: s.id === session.id,
      client: s.client,
      method: method ?? methodOf(s.credential),
      signedInWith:
        s.credential.kind === "email"
          ? { kind: "email", value: s.credential.email, label: null }
          : s.credential.kind === "wallet"
            ? { kind: "wallet", value: s.credential.rewardAddress, label: labelOf(s.credential) }
            : { kind: "oauth", value: s.credential.providerId, label: labelOf(s.credential) },
      userAgent,
      issuedAt: s.issuedAt,
      lastSeenAt,
      expiresAt: s.expiresAt,
    }));
  }

  async revokeSession(session: Session, id: string): Promise<Result<{ revoked: true; current: boolean }>> {
    if (!(await this.#d.sessions.revokeForAccount(session.accountId, id))) {
      return fail("INVALID_REQUEST", "no such session on this profile", { field: "id" });
    }
    return ok({ revoked: true, current: id === session.id });
  }

  async signOutOthers(session: Session): Promise<number> {
    return this.#d.sessions.revokeOthers(session.accountId, session.id);
  }

  // --- sessions ----------------------------------------------------------------------

  async #open(account: LinkedAccount, ref: CredentialRef, info: ClientInfo, now: number, created: boolean, method: string): Promise<SignedIn> {
    const token = newSessionToken();
    const session = sessionFor(token, account.accountId, ref, info.client, now, SESSION_TTL_MS);
    await this.#d.sessions.create(session, { method, ...(info.userAgent ? { userAgent: info.userAgent } : {}) });
    await this.#d.accounts.touch(ref, now);
    await this.#d.sessions.sweep(now);
    const fresh = (await this.#d.accounts.get(account.accountId)) ?? account;
    return { session, token, account: fresh, created };
  }

  async signOut(session: Session | undefined): Promise<void> {
    if (session) await this.#d.sessions.revoke(session.id);
  }

  async signOutEverywhere(session: Session): Promise<number> {
    return this.#d.sessions.revokeAllForAccount(session.accountId);
  }
}

export function requireService<T>(service: T | undefined): T {
  if (service === undefined) {
    throw new CardafinError("NOT_CONFIGURED", "sign-in needs a database and a mailer, which this server was started without");
  }
  return service;
}
