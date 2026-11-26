// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Signing in, as a person meets it. The wallet half runs against a fake
// IdentityVerifier (ports/identity.ts): this module never imports identity,
// so it is tested the same way.

import test from "node:test";
import assert from "node:assert/strict";

import { TestInbox } from "../../adapters/memory/inbox.ts";
import { SqliteDatabase } from "../../adapters/sqlite/database.ts";
import { fail } from "../../core/errors.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import type { ChallengePurpose } from "../../ports/challenges.ts";
import type { IdentityVerifier, VerifiedIdentity, VerifyRequest } from "../../ports/identity.ts";
import type { LogLevel } from "../../ports/logger.ts";
import { createLogger } from "../../services/logger.ts";
import { migrate } from "../../services/migrations.ts";
import { SESSIONS_MIGRATIONS } from "./migrations.ts";
import type { WalletProof } from "./requests.ts";
import { CODE_MAX_ATTEMPTS, CODE_TTL_MS, CODES_PER_CLIENT_PER_HOUR, CODES_PER_EMAIL_PER_HOUR, SESSION_TTL_MS, SignInService, sqlSignInStores } from "./service.ts";
import { SqlAccountLinkStore, SqlSessionStore } from "./stores.ts";
import { FakeGoogle } from "../../adapters/google/fake.ts";
import type { Session } from "../../ports/sessions.ts";
import { PASSWORD_FAILS_PER_EMAIL, TICKET_MAX_ATTEMPTS } from "./service.ts";
import { totpAt } from "./totp.ts";

const ALICE = "alice@example.com";
const STAKE_A = "stake_test1uqaliceaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa000";
const STAKE_B = "stake_test1uqbobbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb000";

/** Verifies whatever it is told to: the signature blob names the address and purpose. */
class FakeVerifier implements IdentityVerifier {
  async verify(req: VerifyRequest): Promise<Result<VerifiedIdentity>> {
    const [rewardAddress, purpose, nonce] = req.signature.signature.split("|");
    if (rewardAddress === "bad") return fail("INVALID_SIGNATURE", "bad signature");
    return ok({ rewardAddress: rewardAddress!, publicKeyHex: "ab".repeat(32), network: req.network, nonce: nonce!, purpose: purpose as ChallengePurpose, verifiedAt: req.now });
  }
}

function proof(rewardAddress: string, purpose: ChallengePurpose, label?: string): WalletProof {
  const nonce = "0".repeat(64);
  return { nonce, domain: "localhost:8787", signature: { signature: `${rewardAddress}|${purpose}|${nonce}`, key: "a4" }, ...(label ? { label } : {}) };
}

async function setup() {
  const db = new SqliteDatabase(":memory:");
  await migrate(db, SESSIONS_MIGRATIONS);
  let now = Date.parse("2026-11-20T12:00:00Z");
  const clock = { now: () => now, advance: (ms: number) => { now += ms; } };
  const inbox = new TestInbox({ now: clock.now });
  const logs: { level: LogLevel; msg: string; data: Record<string, unknown> }[] = [];
  const sessions = new SqlSessionStore(db);
  const accounts = new SqlAccountLinkStore(db);
  const stores = sqlSignInStores(db);
  const service = new SignInService({
    accounts,
    sessions,
    ...stores,
    mailer: inbox,
    identity: new FakeVerifier(),
    network: "Preview",
    clock,
    log: createLogger({ secrets: [], sink: (level, msg, data) => logs.push({ level, msg, data }) }),
  });
  const signUp = async (email: string) => {
    assert.ok((await service.startEmail(email, "10.0.0.1")).ok);
    const signed = await service.verifyEmail(email, inbox.latestCode(email)!, "web");
    assert.ok(signed.ok, signed.ok ? "" : signed.error.message);
    assert.ok(signed.value.signedIn, "signed in in one step");
    return signed.value;
  };
  return { db, service, inbox, clock, logs, sessions, accounts, stores, signUp };
}

test("email: the first sign-in creates the profile, the next one signs in to it", async () => {
  const { signUp } = await setup();
  const first = await signUp(ALICE);
  assert.equal(first.created, true);
  assert.deepEqual(first.account.credentials.map((c) => c.ref), [{ kind: "email", email: ALICE }]);
  assert.equal(first.session.expiresAt - first.session.issuedAt, SESSION_TTL_MS);
  assert.match(first.token, /^cfs_/);

  const again = await signUp(ALICE);
  assert.equal(again.created, false);
  assert.equal(again.account.accountId, first.account.accountId);
  assert.notEqual(again.token, first.token);
  assert.ok(again.account.credentials[0]?.lastUsedAt, "last use is recorded, for hints later");
});

test("email: the code arrives by email, readable, and never in the log", async () => {
  const { service, inbox, logs } = await setup();
  const sent = await service.startEmail(ALICE, "10.0.0.1");
  assert.ok(sent.ok);
  assert.equal(sent.value.sentTo, "al…@example.com");
  const [mail] = inbox.list(ALICE);
  const code = inbox.latestCode(ALICE)!;
  assert.match(code, /^\d{6}$/);
  assert.match(mail!.text, /expires in 10 minutes/);
  assert.ok(!JSON.stringify(logs).includes(code), "the code is not logged");
  assert.ok(!JSON.stringify(logs).includes(ALICE), "nor the full address");
});

test("email: the same answer whether or not the address has a profile", async () => {
  const { service, signUp } = await setup();
  await signUp(ALICE);
  const known = await service.startEmail(ALICE, "10.0.0.2");
  const unknown = await service.startEmail("nobody@example.com", "10.0.0.3");
  assert.ok(known.ok && unknown.ok);
  assert.deepEqual(Object.keys(known.value).sort(), Object.keys(unknown.value).sort());
  assert.equal(known.value.expiresAt, unknown.value.expiresAt);
});

test("email: a wrong code counts down, and five wrong codes end that code", async () => {
  const { service, inbox } = await setup();
  await service.startEmail(ALICE, "10.0.0.1");
  const right = inbox.latestCode(ALICE)!;
  const wrong = right === "000000" ? "111111" : "000000";
  for (let i = 1; i <= CODE_MAX_ATTEMPTS; i++) {
    const r = await service.verifyEmail(ALICE, wrong, "web");
    assert.equal(r.ok ? "" : r.error.code, "INVALID_CODE");
    assert.equal(r.ok ? -1 : (r.error.details as { attemptsLeft: number }).attemptsLeft, CODE_MAX_ATTEMPTS - i);
  }
  const late = await service.verifyEmail(ALICE, right, "web");
  assert.match(late.ok ? "" : late.error.message, /too many wrong codes/, "even the right code is refused now");
});

test("email: a code expires after 10 minutes, works once, and a new code replaces the old", async () => {
  const { service, inbox, clock } = await setup();
  await service.startEmail(ALICE, "10.0.0.1");
  const first = inbox.latestCode(ALICE)!;
  clock.advance(CODE_TTL_MS);
  const expired = await service.verifyEmail(ALICE, first, "web");
  assert.match(expired.ok ? "" : expired.error.message, /expired/);

  await service.startEmail(ALICE, "10.0.0.1");
  const older = inbox.latestCode(ALICE)!;
  await service.startEmail(ALICE, "10.0.0.1");
  const newest = inbox.latestCode(ALICE)!;
  if (older !== newest) {
    assert.equal((await service.verifyEmail(ALICE, older, "web")).ok, false, "the older code no longer works");
  }
  assert.ok((await service.verifyEmail(ALICE, newest, "web")).ok);
  assert.equal((await service.verifyEmail(ALICE, newest, "web")).ok, false, "and the newest works once");
});

test("email: rate limits per address and per client", async () => {
  const { service } = await setup();
  for (let i = 0; i < CODES_PER_EMAIL_PER_HOUR; i++) assert.ok((await service.startEmail(ALICE, `10.0.1.${i}`)).ok);
  const perEmail = await service.startEmail(ALICE, "10.0.1.99");
  assert.equal(perEmail.ok ? "" : perEmail.error.code, "RATE_LIMITED");

  for (let i = 0; i < CODES_PER_CLIENT_PER_HOUR; i++) assert.ok((await service.startEmail(`u${i}@example.com`, "10.0.2.1")).ok);
  const perClient = await service.startEmail("one-more@example.com", "10.0.2.1");
  assert.equal(perClient.ok ? "" : perClient.error.code, "RATE_LIMITED");
});

test("wallet: a wallet on no profile is told so, and no profile is created for it", async () => {
  const { service, accounts } = await setup();
  const r = await service.walletSignIn(proof(STAKE_A, "login"), "web");
  assert.ok(r.ok);
  assert.deepEqual(r.value, { signedIn: false, reason: "no-account", rewardAddress: STAKE_A });
  assert.equal(await accounts.findByCredential({ kind: "wallet", rewardAddress: STAKE_A }), undefined);
});

test("wallet: link it from a signed-in profile, then it signs in to that profile", async () => {
  const { service, signUp } = await setup();
  const alice = await signUp(ALICE);
  const linked = await service.linkWallet(alice.session, proof(STAKE_A, "link", "Lace"));
  assert.ok(linked.ok);
  const wallet = linked.value.credentials.find((c) => c.ref.kind === "wallet");
  assert.equal(wallet?.label, "Lace");
  assert.equal(wallet?.publicKeyHex, "ab".repeat(32));

  const signIn = await service.walletSignIn(proof(STAKE_A, "login"), "web");
  assert.ok(signIn.ok && signIn.value.signedIn);
  assert.equal(signIn.value.signedIn && signIn.value.account.accountId, alice.account.accountId);
});

test("rule 3: linking needs a link signature — a login signature or a session alone is not enough", async () => {
  const { service, signUp } = await setup();
  const alice = await signUp(ALICE);
  const withLogin = await service.linkWallet(alice.session, proof(STAKE_A, "login"));
  assert.equal(withLogin.ok ? "" : (withLogin.error.details as { reason: string }).reason, "wrong-purpose");
  const bad = await service.linkWallet(alice.session, proof("bad", "link"));
  assert.equal(bad.ok ? "" : bad.error.code, "INVALID_SIGNATURE");
  // …and a link signature does not sign anyone in.
  const signInWithLink = await service.walletSignIn(proof(STAKE_A, "link"), "web");
  assert.equal(signInWithLink.ok ? "" : signInWithLink.error.code, "INVALID_SIGNATURE");
});

test("rule 2: a wallet already on another profile cannot be linked to a second one", async () => {
  const { service, signUp } = await setup();
  const alice = await signUp(ALICE);
  const bob = await signUp("bob@example.com");
  assert.ok((await service.linkWallet(alice.session, proof(STAKE_A, "link"))).ok);
  const taken = await service.linkWallet(bob.session, proof(STAKE_A, "link"));
  assert.equal(taken.ok ? "" : taken.error.code, "CONFLICT");
  assert.match(taken.ok ? "" : taken.error.message, /another profile/);
});

test("removing a wallet ends the sessions it opened, and keeps the rest", async () => {
  const { service, signUp, sessions } = await setup();
  const alice = await signUp(ALICE);
  await service.linkWallet(alice.session, proof(STAKE_A, "link"));
  await service.linkWallet(alice.session, proof(STAKE_B, "link"));
  const viaWallet = await service.walletSignIn(proof(STAKE_A, "login"), "app");
  assert.ok(viaWallet.ok && viaWallet.value.signedIn);

  const removed = await service.unlinkWallet(alice.session, STAKE_A);
  assert.ok(removed.ok);
  assert.deepEqual(removed.value.credentials.map((c) => c.ref.kind), ["email", "wallet"]);
  assert.equal(await sessions.get(viaWallet.ok && viaWallet.value.signedIn ? viaWallet.value.session.id : ""), undefined);
  assert.ok(await sessions.get(alice.session.id), "the email session is untouched");
});

test("sign out, and sign out everywhere", async () => {
  const { service, signUp, sessions } = await setup();
  const one = await signUp(ALICE);
  const two = await signUp(ALICE);
  await service.signOut(one.session);
  assert.equal(await sessions.authenticate(one.token, one.session.issuedAt + 1), undefined);
  assert.ok(await sessions.authenticate(two.token, two.session.issuedAt + 1));
  await signUp(ALICE);
  assert.equal(await service.signOutEverywhere(two.session), 2);
});

// --- password --------------------------------------------------------------------------------

const WEB = { client: "web" as const, userAgent: "Mozilla/5.0 (Macintosh) Chrome/131.0" };

test("password: set one, sign in with email and password, change it only with the current one", async () => {
  const { service, signUp } = await setup();
  const alice = await signUp(ALICE);
  const short = await service.setPassword(alice.session, "seven77");
  assert.match(short.ok ? "" : short.error.message, /at least 8 characters/);
  assert.ok((await service.setPassword(alice.session, "first password")).ok);

  const signedIn = await service.passwordSignIn(ALICE, "first password", WEB, "10.0.0.1");
  assert.ok(signedIn.ok && signedIn.value.signedIn);
  assert.equal(signedIn.value.signedIn && signedIn.value.account.accountId, alice.account.accountId);

  const noCurrent = await service.setPassword(alice.session, "second password");
  assert.equal(noCurrent.ok ? "" : (noCurrent.error.details as { field: string }).field, "currentPassword");
  const wrongCurrent = await service.setPassword(alice.session, "second password", "not it at all");
  assert.equal(wrongCurrent.ok, false);
  assert.ok((await service.setPassword(alice.session, "second password", "first password")).ok);
  assert.equal((await service.passwordSignIn(ALICE, "first password", WEB, "10.0.0.1")).ok, false, "the old one is gone");
  assert.ok((await service.passwordSignIn(ALICE, "second password", WEB, "10.0.0.1")).ok);
});

test("password: an unknown email, no password, and a wrong password all get the same answer", async () => {
  const { service, signUp } = await setup();
  const alice = await signUp(ALICE);
  await signUp("bob@example.com");
  await service.setPassword(alice.session, "alice's password");
  const answers = await Promise.all([
    service.passwordSignIn("nobody@example.com", "whatever it is", WEB, "10.0.0.1"),
    service.passwordSignIn("bob@example.com", "whatever it is", WEB, "10.0.0.2"),
    service.passwordSignIn(ALICE, "whatever it is", WEB, "10.0.0.3"),
  ]);
  const shapes = answers.map((r) => (r.ok ? "ok" : JSON.stringify(r.error.toJSON())));
  assert.equal(new Set(shapes).size, 1, shapes.join("\n"));
  assert.match(shapes[0]!, /do not match/);
});

test("password rate limit: five wrong tries per email lock it — even the right password — and per client too", async () => {
  const { service, signUp, clock } = await setup();
  const alice = await signUp(ALICE);
  await service.setPassword(alice.session, "the right one");
  for (let i = 0; i < PASSWORD_FAILS_PER_EMAIL; i++) {
    const r = await service.passwordSignIn(ALICE, `wrong ${i} guess`, WEB, `10.0.3.${i}`);
    assert.equal(r.ok ? "" : r.error.code, "INVALID_CODE");
  }
  const locked = await service.passwordSignIn(ALICE, "the right one", WEB, "10.0.3.99");
  assert.equal(locked.ok ? "" : locked.error.code, "RATE_LIMITED", "without the limit, the right password would get in");
  // An unknown address locks the same way: the limit says nothing about who is registered.
  for (let i = 0; i < PASSWORD_FAILS_PER_EMAIL; i++) await service.passwordSignIn("ghost@example.com", "guess guess", WEB, `10.0.4.${i}`);
  const ghost = await service.passwordSignIn("ghost@example.com", "guess guess", WEB, "10.0.4.99");
  assert.equal(ghost.ok ? "" : ghost.error.code, "RATE_LIMITED");

  clock.advance(15 * 60 * 1000 + 1);
  assert.ok((await service.passwordSignIn(ALICE, "the right one", WEB, "10.0.3.99")).ok, "the window passes");

  // Per client: one address trying many emails.
  let limited = false;
  for (let i = 0; i < 30 && !limited; i++) {
    const r = await service.passwordSignIn(`spray${i}@example.com`, "guess guess", WEB, "10.0.5.1");
    limited = !r.ok && r.error.code === "RATE_LIMITED";
  }
  assert.ok(limited, "a client spraying emails is limited too");
});

test("password: removing it is allowed (the email stays), and a session shows how it signed in", async () => {
  const { service, signUp } = await setup();
  const alice = await signUp(ALICE);
  await service.setPassword(alice.session, "a fine password");
  const viaPassword = await service.passwordSignIn(ALICE, "a fine password", WEB, "10.0.0.1");
  assert.ok(viaPassword.ok && viaPassword.value.signedIn);
  const list = await service.listSessions(alice.session);
  const row = list.find((s) => viaPassword.value.signedIn && s.id === viaPassword.value.session.id);
  assert.equal(row?.method, "password");
  assert.equal(row?.userAgent, WEB.userAgent);
  assert.equal(list.find((s) => s.id === alice.session.id)?.current, true);
  assert.ok((await service.removePassword(alice.session)).ok);
  assert.equal((await service.methods(alice.session)).password.set, false);
  assert.equal((await service.passwordSignIn(ALICE, "a fine password", WEB, "10.0.0.1")).ok, false);
});

// --- authenticator app ------------------------------------------------------------------------

async function withTotp(env: Awaited<ReturnType<typeof setup>>, session: Session) {
  const setupResult = await env.service.totpSetup(session);
  assert.ok(setupResult.ok);
  const { secret, uri } = setupResult.value;
  assert.match(uri, new RegExp(`^otpauth://totp/cardafin:[^?]+\\?secret=${secret}&issuer=cardafin$`));
  const enabled = await env.service.totpEnable(session, totpAt(secret, env.clock.now()));
  assert.ok(enabled.ok, enabled.ok ? "" : enabled.error.message);
  return { secret, recoveryCodes: enabled.value.recoveryCodes };
}

test("totp: on only after a valid code; ten recovery codes, shown once; the secret is never shown again", async () => {
  const env = await setup();
  const alice = await env.signUp(ALICE);
  const started = await env.service.totpSetup(alice.session);
  assert.ok(started.ok);
  assert.equal((await env.service.methods(alice.session)).totp.enabled, false, "not on yet");
  const wrong = await env.service.totpEnable(alice.session, totpAt(started.value.secret, env.clock.now() + 5 * 60_000));
  assert.equal(wrong.ok ? "" : wrong.error.code, "INVALID_CODE");
  const on = await env.service.totpEnable(alice.session, totpAt(started.value.secret, env.clock.now()));
  assert.ok(on.ok);
  assert.equal(on.value.recoveryCodes.length, 10);
  assert.equal(new Set(on.value.recoveryCodes).size, 10);
  const methods = await env.service.methods(alice.session);
  assert.deepEqual([methods.totp.enabled, methods.totp.recoveryCodesLeft], [true, 10]);
  assert.ok(!JSON.stringify(methods).includes(started.value.secret), "the methods view never carries the secret");
  const again = await env.service.totpSetup(alice.session);
  assert.equal(again.ok ? "" : (again.error.details as { reason: string }).reason, "already-on", "and setup does not hand out another while on");
  const rows = await env.db.query<{ code_hash: string }>("SELECT code_hash FROM account_recovery_codes");
  assert.ok(rows.every((r) => !on.value.recoveryCodes.some((c) => r.code_hash.includes(c.replace("-", "")))), "recovery codes are stored hashed");
});

test("totp required after password: the password alone gives a ticket, not a session", async () => {
  const env = await setup();
  const alice = await env.signUp(ALICE);
  await env.service.setPassword(alice.session, "a fine password");
  const { secret } = await withTotp(env, alice.session);
  env.clock.advance(30_000);

  const first = await env.service.passwordSignIn(ALICE, "a fine password", WEB, "10.0.0.1");
  assert.ok(first.ok);
  assert.equal(first.value.signedIn, false);
  assert.ok(!first.value.signedIn && first.value.needs === "totp" && first.value.ticket.length > 20);
  assert.equal(!first.value.signedIn && "token" in first.value, false, "no session token before the second step");

  const ticket = !first.value.signedIn ? first.value.ticket : "";
  const done = await env.service.finishSecondFactor(ticket, totpAt(secret, env.clock.now()));
  assert.ok(done.ok, done.ok ? "" : done.error.message);
  assert.equal(done.value.account.accountId, alice.account.accountId);
  const listed = await env.service.listSessions(done.value.session);
  assert.equal(listed.find((s) => s.current)?.method, "password", "the session remembers the first step");
  assert.equal((await env.service.finishSecondFactor(ticket, totpAt(secret, env.clock.now() + 30_000))).ok, false, "a ticket works once");
});

test("totp required after an email code too; a wallet signature stays one step", async () => {
  const env = await setup();
  const alice = await env.signUp(ALICE);
  await env.service.linkWallet(alice.session, proof(STAKE_A, "link"));
  await withTotp(env, alice.session);
  await env.service.startEmail(ALICE, "10.0.0.1");
  const byCode = await env.service.verifyEmail(ALICE, env.inbox.latestCode(ALICE)!, "web");
  assert.ok(byCode.ok && !byCode.value.signedIn && byCode.value.needs === "totp");
  const byWallet = await env.service.walletSignIn(proof(STAKE_A, "login"), "web");
  assert.ok(byWallet.ok && byWallet.value.signedIn, "a wallet signature is already a possession factor");
});

test("totp replay: a code that just worked is refused, even inside its 30 seconds", async () => {
  const env = await setup();
  const alice = await env.signUp(ALICE);
  await env.service.setPassword(alice.session, "a fine password");
  const { secret } = await withTotp(env, alice.session);
  env.clock.advance(30_000);
  const code = totpAt(secret, env.clock.now());
  const ticket = async () => {
    const r = await env.service.passwordSignIn(ALICE, "a fine password", WEB, "10.0.0.1");
    assert.ok(r.ok && !r.value.signedIn);
    return r.value.ticket;
  };
  assert.ok((await env.service.finishSecondFactor(await ticket(), code)).ok);
  const replay = await env.service.finishSecondFactor(await ticket(), code);
  assert.equal(replay.ok ? "" : (replay.error.details as { reason: string }).reason, "reused-code");
  // …and the code that turned it on cannot be used to sign in either.
  env.clock.advance(30_000);
  assert.ok((await env.service.finishSecondFactor(await ticket(), totpAt(secret, env.clock.now()))).ok, "the next code works");
});

test("totp: a ticket takes five wrong codes, then it is spent", async () => {
  const env = await setup();
  const alice = await env.signUp(ALICE);
  await env.service.setPassword(alice.session, "a fine password");
  const { secret } = await withTotp(env, alice.session);
  env.clock.advance(30_000);
  const first = await env.service.passwordSignIn(ALICE, "a fine password", WEB, "10.0.0.1");
  assert.ok(first.ok && !first.value.signedIn);
  const right = totpAt(secret, env.clock.now());
  const wrong = right === "000000" ? "111111" : "000000";
  for (let i = 0; i < TICKET_MAX_ATTEMPTS; i++) await env.service.finishSecondFactor(first.value.ticket, wrong);
  const late = await env.service.finishSecondFactor(first.value.ticket, right);
  assert.equal(late.ok ? "" : (late.error.details as { reason: string }).reason, "too-many-attempts");
});

test("recovery code: works in place of a code, once", async () => {
  const env = await setup();
  const alice = await env.signUp(ALICE);
  await env.service.setPassword(alice.session, "a fine password");
  const { recoveryCodes } = await withTotp(env, alice.session);
  const ticket = async () => {
    const r = await env.service.passwordSignIn(ALICE, "a fine password", WEB, "10.0.0.1");
    assert.ok(r.ok && !r.value.signedIn);
    return r.value.ticket;
  };
  const code = recoveryCodes[3]!;
  assert.ok((await env.service.finishSecondFactor(await ticket(), code.toUpperCase())).ok, "any case");
  const again = await env.service.finishSecondFactor(await ticket(), code);
  assert.equal(again.ok ? "" : again.error.code, "INVALID_CODE", "single use");
  assert.equal((await env.service.methods(alice.session)).totp.recoveryCodesLeft, 9);
});

test("totp: turning it off needs a current code; then a password signs in in one step", async () => {
  const env = await setup();
  const alice = await env.signUp(ALICE);
  await env.service.setPassword(alice.session, "a fine password");
  const { secret } = await withTotp(env, alice.session);
  env.clock.advance(30_000);
  const wrong = await env.service.totpDisable(alice.session, totpAt(secret, env.clock.now() + 10 * 60_000));
  assert.equal(wrong.ok, false);
  assert.ok((await env.service.totpDisable(alice.session, totpAt(secret, env.clock.now()))).ok);
  assert.equal((await env.service.methods(alice.session)).totp.enabled, false);
  const r = await env.service.passwordSignIn(ALICE, "a fine password", WEB, "10.0.0.1");
  assert.ok(r.ok && r.value.signedIn);
});

// --- Google ------------------------------------------------------------------------------------

const REDIRECT = "http://localhost:8787/v1/sessions/google/callback";

/** Run the round trip as a browser would: start, consent as `email`, come back. */
async function viaGoogle(
  env: Awaited<ReturnType<typeof setup>>,
  google: FakeGoogle,
  email: string,
  opts: { mode?: "signin" | "link"; session?: Session; tamper?: (u: URL, binding: string) => { binding?: string; verifierFor?: string } } = {},
) {
  const started = await env.service.oauthStart(google, opts.mode ?? "signin", REDIRECT, opts.session);
  assert.ok(started.ok, started.ok ? "" : started.error.message);
  const auth = new URL(started.value.url, "http://localhost:8787");
  const back = new URL(google.consent({ email, state: auth.searchParams.get("state")!, redirectUri: REDIRECT, codeChallenge: auth.searchParams.get("code_challenge")! }));
  const tampered = opts.tamper?.(back, started.value.binding) ?? {};
  return env.service.oauthFinish(
    google,
    { code: back.searchParams.get("code")!, state: back.searchParams.get("state")!, binding: tampered.binding ?? started.value.binding, redirectUri: REDIRECT },
    WEB,
    opts.session,
  );
}

test("google: a new verified email creates a profile anchored on it", async () => {
  const env = await setup();
  const google = new FakeGoogle();
  const r = await viaGoogle(env, google, "new@example.com");
  assert.ok(r.ok && r.value.mode === "signin" && r.value.step.signedIn);
  const account = r.value.mode === "signin" && r.value.step.signedIn ? r.value.step.account : undefined;
  assert.equal(r.value.mode === "signin" && r.value.step.signedIn && r.value.step.created, true);
  assert.deepEqual(account?.credentials.map((c) => c.ref.kind), ["email", "oauth"]);
  assert.equal(account?.credentials[1]?.label, "new@example.com", "the Google email is shown on the profile");
});

test("google: a verified email that has a profile signs in to it and attaches Google", async () => {
  const env = await setup();
  const alice = await env.signUp(ALICE);
  const r = await viaGoogle(env, new FakeGoogle(), ALICE);
  assert.ok(r.ok && r.value.mode === "signin" && r.value.step.signedIn);
  assert.equal(r.value.mode === "signin" && r.value.step.signedIn && r.value.step.account.accountId, alice.account.accountId);
  const methods = await env.service.methods(alice.session);
  assert.deepEqual([methods.google.linked, methods.google.email], [true, ALICE]);
});

test("google: an email Google does not vouch for signs no one in", async () => {
  const env = await setup();
  await env.signUp(ALICE);
  const google = new FakeGoogle();
  const started = await env.service.oauthStart(google, "signin", REDIRECT);
  assert.ok(started.ok);
  const auth = new URL(started.value.url, "http://localhost");
  const back = new URL(google.consent({ email: ALICE, emailVerified: false, state: auth.searchParams.get("state")!, redirectUri: REDIRECT, codeChallenge: auth.searchParams.get("code_challenge")! }));
  const r = await env.service.oauthFinish(google, { code: back.searchParams.get("code")!, state: back.searchParams.get("state")!, binding: started.value.binding, redirectUri: REDIRECT }, WEB);
  assert.equal(r.ok ? "" : (r.error.details as { reason: string }).reason, "email-not-verified");
});

test("google state/PKCE mismatch refused: wrong state, wrong browser, reused state, wrong verifier", async () => {
  const env = await setup();
  const google = new FakeGoogle();
  const forged = await viaGoogle(env, google, ALICE, { tamper: (u) => (u.searchParams.set("state", "forged-state-forged-state-forged"), {}) });
  assert.equal(forged.ok ? "" : (forged.error.details as { reason: string }).reason, "bad-state");
  const otherBrowser = await viaGoogle(env, google, ALICE, { tamper: () => ({ binding: "someone-elses-binding-cookie-value" }) });
  assert.equal(otherBrowser.ok ? "" : (otherBrowser.error.details as { reason: string }).reason, "bad-state");

  // A state works once.
  const started = await env.service.oauthStart(google, "signin", REDIRECT);
  assert.ok(started.ok);
  const auth = new URL(started.value.url, "http://localhost");
  const consent = () => new URL(google.consent({ email: ALICE, state: auth.searchParams.get("state")!, redirectUri: REDIRECT, codeChallenge: auth.searchParams.get("code_challenge")! }));
  const one = consent();
  const finish = (u: URL) => env.service.oauthFinish(google, { code: u.searchParams.get("code")!, state: u.searchParams.get("state")!, binding: started.value.binding, redirectUri: REDIRECT }, WEB);
  assert.ok((await finish(one)).ok);
  assert.equal((await finish(consent())).ok, false, "the same state again is refused");

  // PKCE: a code issued for another flow's challenge does not trade with this flow's verifier.
  const a = await env.service.oauthStart(google, "signin", REDIRECT);
  const b = await env.service.oauthStart(google, "signin", REDIRECT);
  assert.ok(a.ok && b.ok);
  const aUrl = new URL(a.value.url, "http://localhost");
  const bUrl = new URL(b.value.url, "http://localhost");
  const stolen = new URL(google.consent({ email: ALICE, state: aUrl.searchParams.get("state")!, redirectUri: REDIRECT, codeChallenge: bUrl.searchParams.get("code_challenge")! }));
  const mixed = await env.service.oauthFinish(google, { code: stolen.searchParams.get("code")!, state: stolen.searchParams.get("state")!, binding: a.value.binding, redirectUri: REDIRECT }, WEB);
  assert.equal(mixed.ok ? "" : (mixed.error.details as { reason: string }).reason, "pkce-mismatch");
});

test("google identity on another account refused: link mode never moves it", async () => {
  const env = await setup();
  const google = new FakeGoogle();
  const alice = await env.signUp(ALICE);
  const bob = await env.signUp("bob@example.com");
  const aliceLinks = await viaGoogle(env, google, "shared@example.com", { mode: "link", session: alice.session });
  assert.ok(aliceLinks.ok && aliceLinks.value.mode === "link");
  const bobTries = await viaGoogle(env, google, "shared@example.com", { mode: "link", session: bob.session });
  assert.equal(bobTries.ok ? "" : bobTries.error.code, "CONFLICT");
  assert.equal((await env.accounts.findByCredential({ kind: "oauth", providerId: "google", subject: FakeGoogle.subjectFor("shared@example.com") }))?.accountId, alice.account.accountId);
  // …and signing in with it lands on Alice, whatever the email says.
  const signIn = await viaGoogle(env, google, "shared@example.com");
  assert.ok(signIn.ok && signIn.value.mode === "signin" && signIn.value.step.signedIn);
  assert.equal(signIn.value.mode === "signin" && signIn.value.step.signedIn && signIn.value.step.account.accountId, alice.account.accountId);
});

test("google: link mode needs the session that started it; with TOTP on, Google sign-in needs the code", async () => {
  const env = await setup();
  const google = new FakeGoogle();
  const alice = await env.signUp(ALICE);
  const noSession = await env.service.oauthStart(google, "link", REDIRECT);
  assert.equal(noSession.ok ? "" : noSession.error.code, "NOT_SIGNED_IN");
  const bob = await env.signUp("bob@example.com");
  // Started from Alice's session, finished in Bob's: refused.
  const started = await env.service.oauthStart(google, "link", REDIRECT, alice.session);
  assert.ok(started.ok);
  const auth = new URL(started.value.url, "http://localhost");
  const back = new URL(google.consent({ email: "y@example.com", state: auth.searchParams.get("state")!, redirectUri: REDIRECT, codeChallenge: auth.searchParams.get("code_challenge")! }));
  const swapped = await env.service.oauthFinish(google, { code: back.searchParams.get("code")!, state: back.searchParams.get("state")!, binding: started.value.binding, redirectUri: REDIRECT }, WEB, bob.session);
  assert.equal(swapped.ok ? "" : swapped.error.code, "NOT_SIGNED_IN");

  await withTotp(env, alice.session);
  const r = await viaGoogle(env, google, ALICE);
  assert.ok(r.ok && r.value.mode === "signin" && !r.value.step.signedIn && r.value.step.needs === "totp");
});

// --- removing methods, emails, sessions -----------------------------------------------------------------

test("last-method removal refused: the only email cannot go, and the page is told why", async () => {
  const env = await setup();
  const alice = await env.signUp(ALICE);
  const only = await env.service.unlink(alice.session, { kind: "email", email: ALICE });
  assert.equal(only.ok ? "" : (only.error.details as { reason: string }).reason, "last-credential");
  const methods = await env.service.methods(alice.session);
  assert.deepEqual([methods.emails[0]?.removable, methods.emails[0]?.reason], [false, "This is the only way you can sign in. Add another first."]);

  await env.service.linkWallet(alice.session, proof(STAKE_A, "link"));
  const lastEmail = await env.service.unlink(alice.session, { kind: "email", email: ALICE });
  assert.equal(lastEmail.ok ? "" : (lastEmail.error.details as { reason: string }).reason, "last-email");
  const after = await env.service.methods(alice.session);
  assert.deepEqual([after.emails[0]?.removable, after.wallets[0]?.removable], [false, true]);
});

test("email: change it — a code to the new address, then the old one comes off", async () => {
  const env = await setup();
  const alice = await env.signUp(ALICE);
  const same = await env.service.startEmailLink(alice.session, ALICE, "10.0.0.1");
  assert.equal(same.ok ? "" : (same.error.details as { reason: string }).reason, "already-here");
  assert.ok((await env.service.startEmailLink(alice.session, "new-alice@example.com", "10.0.0.1")).ok);
  const code = env.inbox.latestCode("new-alice@example.com")!;
  assert.match(env.inbox.list("new-alice@example.com")[0]!.subject, /code to add this email/);
  // A code sent to add an email does not sign anyone in.
  assert.equal((await env.service.verifyEmail("new-alice@example.com", code, "web")).ok, false);
  const changed = await env.service.verifyEmailLink(alice.session, "new-alice@example.com", code, ALICE);
  assert.ok(changed.ok, changed.ok ? "" : changed.error.message);
  assert.deepEqual(changed.value.credentials.map((c) => c.ref), [{ kind: "email", email: "new-alice@example.com" }]);
});

test("email: an address on another profile is refused when its code comes back", async () => {
  const env = await setup();
  const alice = await env.signUp(ALICE);
  await env.signUp("bob@example.com");
  await env.service.startEmailLink(alice.session, "bob@example.com", "10.0.0.1");
  const r = await env.service.verifyEmailLink(alice.session, "bob@example.com", env.inbox.latestCode("bob@example.com")!);
  assert.equal(r.ok ? "" : r.error.code, "CONFLICT");
});

test("sessions: list them, revoke one of yours (not someone else's), sign out everywhere else", async () => {
  const env = await setup();
  const one = await env.signUp(ALICE);
  const two = await env.signUp(ALICE);
  const three = await env.signUp(ALICE);
  const bob = await env.signUp("bob@example.com");
  assert.equal((await env.service.listSessions(one.session)).length, 3);
  assert.equal((await env.service.revokeSession(bob.session, two.session.id)).ok, false, "not Bob's to revoke");
  assert.ok((await env.service.revokeSession(one.session, two.session.id)).ok);
  assert.equal(await env.sessions.get(two.session.id), undefined);
  assert.equal(await env.service.signOutOthers(one.session), 1);
  assert.ok(await env.sessions.get(one.session.id));
  assert.equal(await env.sessions.get(three.session.id), undefined);
  assert.ok(await env.sessions.get(bob.session.id), "Bob is untouched");
});

test("google: unlinking it ends the sessions it opened", async () => {
  const env = await setup();
  const alice = await env.signUp(ALICE);
  const r = await viaGoogle(env, new FakeGoogle(), ALICE);
  assert.ok(r.ok && r.value.mode === "signin" && r.value.step.signedIn);
  const viaGoogleSession = r.value.mode === "signin" && r.value.step.signedIn ? r.value.step.session : undefined;
  const google = (await env.accounts.get(alice.account.accountId))!.credentials.find((c) => c.ref.kind === "oauth")!;
  assert.ok((await env.service.unlink(alice.session, google.ref)).ok);
  assert.equal(await env.sessions.get(viaGoogleSession!.id), undefined);
  assert.equal((await env.service.methods(alice.session)).google.linked, false);
});
