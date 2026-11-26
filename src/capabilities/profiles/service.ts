// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The profile: who you are here (username, display name) plus how you sign
// in (from the account behind ports/sessions.ts — this module never touches
// the sessions module's tables).

import { CardafinError, fail } from "../../core/errors.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import type { UsernameProblem } from "../../core/username.ts";
import { checkUsername, describeUsernameProblems } from "../../core/username.ts";
import type { Clock } from "../../ports/clock.ts";
import type { AccountLinkStore, LinkedAccount, Session } from "../../ports/sessions.ts";
import type { ProfileRecord, SqlProfileStore } from "./store.ts";

export const DISPLAY_NAME_MAX = 50;

export type ProfileView = {
  accountId: string;
  username: string | null;
  displayName: string | null;
  /** The next thing this profile needs: a username, then nothing. */
  needs: "username" | null;
  createdAt: number;
  emails: { email: string; linkedAt: number; lastUsedAt: number | null }[];
  wallets: { rewardAddress: string; label: string | null; publicKeyHex: string | null; linkedAt: number; lastUsedAt: number | null }[];
  session: { client: string; expiresAt: number; signedInWith: { kind: string; value: string } };
};

/** What anyone may see of a profile: the handle and the name its owner chose to show. Never emails or wallets. */
export type PublicProfile = { username: string; displayName: string | null; memberSince: number };

export type UsernameCheck = { username: string; available: boolean; problems: UsernameProblem[]; message: string | null };

function view(account: LinkedAccount, profile: ProfileRecord | undefined, session: Session): ProfileView {
  const credential = session.credential;
  return {
    accountId: account.accountId,
    username: profile?.username ?? null,
    displayName: profile?.displayName ?? null,
    needs: profile?.username ? null : "username",
    createdAt: account.createdAt,
    emails: account.credentials.flatMap((c) =>
      c.ref.kind === "email" ? [{ email: c.ref.email, linkedAt: c.linkedAt, lastUsedAt: c.lastUsedAt ?? null }] : [],
    ),
    wallets: account.credentials.flatMap((c) =>
      c.ref.kind === "wallet"
        ? [{
            rewardAddress: c.ref.rewardAddress,
            label: c.label ?? null,
            publicKeyHex: c.publicKeyHex ?? null,
            linkedAt: c.linkedAt,
            lastUsedAt: c.lastUsedAt ?? null,
          }]
        : [],
    ),
    session: {
      client: session.client,
      expiresAt: session.expiresAt,
      signedInWith:
        credential.kind === "email"
          ? { kind: "email", value: credential.email }
          : credential.kind === "wallet"
            ? { kind: "wallet", value: credential.rewardAddress }
            : { kind: "oauth", value: credential.providerId },
    },
  };
}

export class ProfileService {
  readonly #profiles: SqlProfileStore;
  readonly #accounts: AccountLinkStore;
  readonly #clock: Clock;

  constructor(deps: { profiles: SqlProfileStore; accounts: AccountLinkStore; clock: Clock }) {
    this.#profiles = deps.profiles;
    this.#accounts = deps.accounts;
    this.#clock = deps.clock;
  }

  async #account(session: Session): Promise<LinkedAccount> {
    const account = await this.#accounts.get(session.accountId);
    if (!account) {
      throw new CardafinError("NOT_SIGNED_IN", "this session's account no longer exists; sign in again");
    }
    return account;
  }

  async me(session: Session): Promise<ProfileView> {
    const account = await this.#account(session);
    return view(account, await this.#profiles.get(account.accountId), session);
  }

  /** A profile as anyone sees it, by username; undefined if there is no such username. */
  async publicProfile(input: string): Promise<PublicProfile | undefined> {
    const username = input.trim().replace(/^@/, "").toLowerCase();
    if (!/^[a-z0-9_]{1,30}$/.test(username)) return undefined;
    const record = await this.#profiles.byUsername(username);
    if (!record?.username) return undefined;
    return { username: record.username, displayName: record.displayName, memberSince: record.createdAt };
  }

  async check(input: string): Promise<UsernameCheck> {
    const { username, problems } = checkUsername(input);
    if (problems.length > 0) {
      return { username, available: false, problems, message: describeUsernameProblems(problems) };
    }
    const taken = await this.#profiles.byUsername(username);
    return { username, available: !taken, problems: [], message: taken ? "That username is taken." : null };
  }

  async claimUsername(session: Session, input: string): Promise<Result<ProfileView>> {
    const { username, problems } = checkUsername(input);
    if (problems.length > 0) {
      return fail("INVALID_REQUEST", describeUsernameProblems(problems), { field: "username", problems });
    }
    const account = await this.#account(session);
    const claimed = await this.#profiles.claimUsername(account.accountId, username, this.#clock.now());
    if (!claimed.ok) return claimed;
    return ok(view(account, claimed.value, session));
  }

  /** Change a username already chosen. Your own current one is not "taken". */
  async changeUsername(session: Session, input: string): Promise<Result<ProfileView>> {
    const { username, problems } = checkUsername(input);
    if (problems.length > 0) {
      return fail("INVALID_REQUEST", describeUsernameProblems(problems), { field: "username", problems });
    }
    const account = await this.#account(session);
    const current = await this.#profiles.get(account.accountId);
    if (current?.username === username) return ok(view(account, current, session));
    const changed = await this.#profiles.changeUsername(account.accountId, username, this.#clock.now());
    if (!changed.ok) return changed;
    return ok(view(account, changed.value, session));
  }

  async setDisplayName(session: Session, input: unknown): Promise<Result<ProfileView>> {
    if (input !== null && typeof input !== "string") {
      return fail("INVALID_REQUEST", "displayName must be text, or null to clear it", { field: "displayName" });
    }
    const name = input === null ? null : input.trim().replace(/\s+/g, " ");
    if (name !== null && (name.length > DISPLAY_NAME_MAX || /[\u0000-\u001f\u007f]/.test(name))) {
      return fail("INVALID_REQUEST", `displayName must be at most ${DISPLAY_NAME_MAX} characters of ordinary text`, { field: "displayName" });
    }
    const account = await this.#account(session);
    const record = await this.#profiles.setDisplayName(account.accountId, name === "" ? null : name, this.#clock.now());
    return ok(view(account, record, session));
  }
}
