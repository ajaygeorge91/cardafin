// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The sessions module's stores, as a contract: run on SQLite by
// stores.test.ts and on real Postgres by src/adapters/postgres/stores.pg-test.ts.
// The link rules are here at the storage level; service.test.ts has them
// again at the level a person meets them.

import test from "node:test";
import assert from "node:assert/strict";

import type { SqlDatabase } from "../../ports/database.ts";
import type { CredentialRef } from "../../ports/sessions.ts";
import { migrate } from "../../services/migrations.ts";
import { SESSIONS_MIGRATIONS } from "./migrations.ts";
import { SqlAccountLinkStore, SqlEmailCodeStore, SqlSessionStore, sessionFor } from "./stores.ts";
import { SqlOAuthStateStore, SqlPasswordStore, SqlTicketStore, SqlTotpStore } from "./factors.ts";
import { newSessionToken } from "./tokens.ts";

const EMAIL: CredentialRef = { kind: "email", email: "ajay@example.com" };
const EMAIL2: CredentialRef = { kind: "email", email: "second@example.com" };
const WALLET: CredentialRef = { kind: "wallet", rewardAddress: "stake_test1uqexampleexampleexampleexampleexampleexample000" };
const GOOGLE: CredentialRef = { kind: "oauth", providerId: "google", subject: "1234:5678" };

async function setup(open: () => Promise<SqlDatabase>) {
  const db = await open();
  await migrate(db, SESSIONS_MIGRATIONS);
  return {
    db,
    accounts: new SqlAccountLinkStore(db),
    sessions: new SqlSessionStore(db),
    codes: new SqlEmailCodeStore(db),
    passwords: new SqlPasswordStore(db),
    totp: new SqlTotpStore(db),
    tickets: new SqlTicketStore(db),
    states: new SqlOAuthStateStore(db),
  };
}

export function sessionStoresContract(label: string, open: () => Promise<SqlDatabase>): void {
  const it = (name: string, fn: (s: Awaited<ReturnType<typeof setup>>) => Promise<void>) =>
    test(`${label}: ${name}`, async () => {
      const s = await setup(open);
      try {
        await fn(s);
      } finally {
        await s.db.close();
      }
    });

  it("an account is created with one credential and found by it", async ({ accounts }) => {
    const created = await accounts.create("acct_1", EMAIL, 100);
    assert.ok(created.ok);
    assert.deepEqual(created.value.credentials, [{ ref: EMAIL, linkedAt: 100 }]);
    assert.equal((await accounts.findByCredential(EMAIL))?.accountId, "acct_1");
    assert.equal(await accounts.findByCredential(WALLET), undefined);
    assert.equal(await accounts.get("acct_nobody"), undefined);
  });

  it("credentials of every kind round-trip, with their label, key and last use", async ({ accounts }) => {
    await accounts.create("acct_1", EMAIL, 100);
    assert.ok((await accounts.link("acct_1", WALLET, 200, { label: "Lace", publicKeyHex: "ab".repeat(32) })).ok);
    assert.ok((await accounts.link("acct_1", GOOGLE, 300)).ok);
    await accounts.touch(WALLET, 400);
    const account = await accounts.get("acct_1");
    assert.deepEqual(account?.credentials, [
      { ref: EMAIL, linkedAt: 100 },
      { ref: WALLET, linkedAt: 200, lastUsedAt: 400, label: "Lace", publicKeyHex: "ab".repeat(32) },
      { ref: GOOGLE, linkedAt: 300 },
    ]);
    assert.equal((await accounts.findByCredential(GOOGLE))?.accountId, "acct_1", "an oauth subject with a colon in it survives");
  });

  it("rule 2: a credential on another account is refused, never moved or merged", async ({ accounts }) => {
    await accounts.create("acct_a", EMAIL, 1);
    await accounts.create("acct_b", EMAIL2, 2);
    assert.ok((await accounts.link("acct_a", WALLET, 3)).ok);

    const moved = await accounts.link("acct_b", WALLET, 4);
    assert.equal(moved.ok, false);
    assert.equal(moved.ok ? "" : moved.error.code, "CONFLICT");
    assert.equal((await accounts.findByCredential(WALLET))?.accountId, "acct_a", "still where it was");

    const stolen = await accounts.create("acct_c", EMAIL, 5);
    assert.equal(stolen.ok ? "" : stolen.error.code, "CONFLICT");
    assert.equal(await accounts.get("acct_c"), undefined, "the half-made account was rolled back");
  });

  it("rule 2, racing: two links of one wallet at once — exactly one wins", async ({ accounts }) => {
    await accounts.create("acct_a", EMAIL, 1);
    await accounts.create("acct_b", EMAIL2, 2);
    const results = await Promise.all([accounts.link("acct_a", WALLET, 3), accounts.link("acct_b", WALLET, 3)]);
    assert.equal(results.filter((r) => r.ok).length, 1);
  });

  it("linking what is already on the account is a no-op that refreshes label and key", async ({ accounts }) => {
    await accounts.create("acct_1", EMAIL, 1);
    await accounts.link("acct_1", WALLET, 2, { label: "Lace" });
    const again = await accounts.link("acct_1", WALLET, 9, { label: "Eternl", publicKeyHex: "cd".repeat(32) });
    assert.ok(again.ok);
    const wallet = again.value.credentials.find((c) => c.ref.kind === "wallet");
    assert.deepEqual(wallet, { ref: WALLET, linkedAt: 2, label: "Eternl", publicKeyHex: "cd".repeat(32) });
  });

  it("rule 1: the last email and the last credential cannot be removed", async ({ accounts }) => {
    await accounts.create("acct_1", EMAIL, 1);
    const only = await accounts.unlink("acct_1", EMAIL);
    assert.equal(only.ok ? "" : only.error.code, "CONFLICT");

    await accounts.link("acct_1", WALLET, 2);
    const lastEmail = await accounts.unlink("acct_1", EMAIL);
    assert.equal(lastEmail.ok ? "" : (lastEmail.error.details as { reason: string }).reason, "last-email");

    await accounts.link("acct_1", EMAIL2, 3);
    assert.ok((await accounts.unlink("acct_1", EMAIL)).ok, "one of two emails can go");
    assert.ok((await accounts.unlink("acct_1", WALLET)).ok);
    assert.deepEqual((await accounts.get("acct_1"))?.credentials.map((c) => c.ref), [EMAIL2]);
    const notHere = await accounts.unlink("acct_1", WALLET);
    assert.equal(notHere.ok ? "" : notHere.error.code, "INVALID_REQUEST");
  });

  it("sessions: stored by hash, found by token, expired ones refused and swept", async ({ accounts, sessions }) => {
    await accounts.create("acct_1", EMAIL, 1);
    const token = newSessionToken();
    const session = sessionFor(token, "acct_1", WALLET, "app", 1000, 500);
    await sessions.create(session);
    assert.notEqual(session.id, token, "the token itself is never stored");
    assert.deepEqual(await sessions.authenticate(token, 1200), session);
    assert.equal(await sessions.authenticate(token, 1500), undefined, "expired");
    assert.equal(await sessions.authenticate(`${token}x`, 1200), undefined);
    assert.equal(await sessions.sweep(1500), 1);
    assert.equal(await sessions.get(session.id), undefined);
  });

  it("sessions: revoke one, revoke by credential, revoke all", async ({ accounts, sessions }) => {
    await accounts.create("acct_1", EMAIL, 1);
    const make = async (ref: CredentialRef) => {
      const token = newSessionToken();
      await sessions.create(sessionFor(token, "acct_1", ref, "web", 1, 1_000_000));
      return token;
    };
    const [a, b, c] = [await make(EMAIL), await make(WALLET), await make(WALLET)];
    assert.equal(await sessions.revoke((await sessions.authenticate(a, 2))!.id), true);
    assert.equal(await sessions.revoke("nope"), false);
    assert.equal(await sessions.revokeByCredential("acct_1", WALLET), 2);
    assert.equal(await sessions.authenticate(b, 2), undefined);
    assert.equal(await sessions.authenticate(c, 2), undefined);
    await make(EMAIL);
    await make(EMAIL);
    assert.equal(await sessions.revokeAllForAccount("acct_1"), 2);
  });

  it("email codes: only the latest works, attempts count, and consuming is single-use", async ({ codes }) => {
    const row = (id: string, at: number) => ({ id, email: "a@example.com", code_hash: "00", created_at: at, expires_at: at + 100, attempts: 0 });
    await codes.replace(row("c1", 10), 10);
    await codes.replace(row("c2", 20), 20);
    assert.equal((await codes.outstanding("a@example.com"))?.id, "c2", "a new code replaces the old one");
    assert.equal(await codes.countSince("a@example.com", 0), 2, "both count toward the hourly limit");
    assert.equal(await codes.recordFailure("c2"), 1);
    assert.equal(await codes.recordFailure("c2"), 2);
    const racing = await Promise.all([codes.consume("c2", 30), codes.consume("c2", 30)]);
    assert.deepEqual(racing.sort(), [false, true]);
    assert.equal(await codes.outstanding("a@example.com"), undefined);
    assert.equal(await codes.sweep(1000), 2);
  });

  it("email codes: a code to add an email is kept apart from sign-in codes", async ({ codes }) => {
    const row = (id: string, at: number, purpose?: string) => ({ id, email: "a@example.com", code_hash: "00", created_at: at, expires_at: at + 100, attempts: 0, ...(purpose ? { purpose } : {}) });
    await codes.replace(row("login1", 10), 10);
    await codes.replace(row("link1", 20, "link"), 20);
    assert.equal((await codes.outstanding("a@example.com"))?.id, "login1", "a link code does not replace the sign-in code");
    assert.equal((await codes.outstanding("a@example.com", "link"))?.id, "link1");
    assert.equal(await codes.countSince("a@example.com", 0), 2, "both count toward the inbox's hourly limit");
  });

  it("sessions: listed with how they signed in and on what; revoke one of yours, or all but one", async ({ accounts, sessions }) => {
    await accounts.create("acct_1", EMAIL, 1);
    await accounts.create("acct_2", EMAIL2, 1);
    const a = sessionFor(newSessionToken(), "acct_1", EMAIL, "web", 100, 1_000_000);
    const b = sessionFor(newSessionToken(), "acct_1", WALLET, "app", 200, 1_000_000);
    const other = sessionFor(newSessionToken(), "acct_2", EMAIL2, "web", 300, 1_000_000);
    await sessions.create(a, { method: "password", userAgent: "Mozilla/5.0 Safari" });
    await sessions.create(b);
    await sessions.create(other);
    const listed = await sessions.listForAccount("acct_1", 500);
    assert.deepEqual(listed.map((l) => [l.session.id, l.method, l.userAgent, l.lastSeenAt]), [
      [b.id, null, null, 200],
      [a.id, "password", "Mozilla/5.0 Safari", 100],
    ]);
    assert.equal(await sessions.revokeForAccount("acct_2", a.id), false, "not another account's");
    assert.equal(await sessions.revokeOthers("acct_1", a.id), 1);
    assert.deepEqual((await sessions.listForAccount("acct_1", 500)).map((l) => l.session.id), [a.id]);
    assert.ok(await sessions.get(other.id));
  });

  it("passwords: one per account, replaced, removed", async ({ accounts, passwords }) => {
    await accounts.create("acct_1", EMAIL, 1);
    assert.equal(await passwords.get("acct_1"), undefined);
    await passwords.set("acct_1", "scrypt$h1", 10);
    await passwords.set("acct_1", "scrypt$h2", 20);
    assert.deepEqual(await passwords.get("acct_1"), { hash: "scrypt$h2", updatedAt: 20 });
    assert.equal(await passwords.remove("acct_1"), true);
    assert.equal(await passwords.remove("acct_1"), false);
  });

  it("totp: pending until enabled; each step accepted once, racing or not; recovery codes single use", async ({ accounts, totp }) => {
    await accounts.create("acct_1", EMAIL, 1);
    await totp.setPending("acct_1", "SECRETA", 10);
    await totp.setPending("acct_1", "SECRETB", 11);
    assert.equal(await totp.useStep("acct_1", 5), false, "nothing is accepted while only pending");
    assert.equal(await totp.enable("acct_1", "SECRETA", 100, 12), false, "only the latest pending secret");
    assert.equal(await totp.enable("acct_1", "SECRETB", 100, 12), true);
    assert.deepEqual(await totp.get("acct_1"), { secret: "SECRETB", enabledAt: 12, lastStep: 100, pendingSecret: null, pendingAt: null });
    assert.equal(await totp.useStep("acct_1", 100), false, "the step that turned it on");
    const racing = await Promise.all([totp.useStep("acct_1", 101), totp.useStep("acct_1", 101)]);
    assert.deepEqual(racing.sort(), [false, true]);
    assert.equal(await totp.useStep("acct_1", 100), false, "never backwards");

    await totp.replaceRecoveryCodes("acct_1", ["h1", "h2"], 20);
    assert.equal(await totp.recoveryCodesLeft("acct_1"), 2);
    const twice = await Promise.all([totp.useRecoveryCode("acct_1", "h1", 30), totp.useRecoveryCode("acct_1", "h1", 30)]);
    assert.deepEqual(twice.sort(), [false, true]);
    assert.equal(await totp.recoveryCodesLeft("acct_1"), 1);
    await totp.remove("acct_1");
    assert.equal(await totp.get("acct_1"), undefined);
    assert.equal(await totp.recoveryCodesLeft("acct_1"), 0);
  });

  it("tickets and oauth states: single use, swept when old", async ({ accounts, tickets, states }) => {
    await accounts.create("acct_1", EMAIL, 1);
    await tickets.create({ id: "t1", accountId: "acct_1", credential: GOOGLE, method: "google", client: "app", userAgent: "UA", createdAt: 10, expiresAt: 20, attempts: 0 });
    assert.deepEqual(await tickets.get("t1"), { id: "t1", accountId: "acct_1", credential: GOOGLE, method: "google", client: "app", userAgent: "UA", createdAt: 10, expiresAt: 20, attempts: 0 });
    assert.equal(await tickets.recordFailure("t1"), 1);
    const racing = await Promise.all([tickets.consume("t1", 15), tickets.consume("t1", 15)]);
    assert.deepEqual(racing.sort(), [false, true]);
    assert.equal(await tickets.get("t1"), undefined);
    assert.equal(await tickets.sweep(100), 1);

    const state = { id: "s1", bindingHash: "b1", providerId: "google", mode: "link" as const, accountId: "acct_1", codeVerifier: "v1", createdAt: 10, expiresAt: 20 };
    await states.create(state);
    const taken = await Promise.all([states.take("s1"), states.take("s1")]);
    assert.deepEqual(taken.filter(Boolean), [state]);
    await states.create({ ...state, id: "s2" });
    assert.equal(await states.sweep(100), 1);
  });
}
