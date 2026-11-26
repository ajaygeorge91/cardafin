// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The user-facing routes over real HTTP, wired the way the dev console and
// the server wire them (createUserServices): cookies, the app token, the
// browser checks, and the whole email-then-wallet journey with real
// signatures from identity's test signer.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import assert from "node:assert/strict";

import { createMemoryApp } from "../adapters/memory/app.ts";
import { TestInbox } from "../adapters/memory/inbox.ts";
import { SqliteDatabase } from "../adapters/sqlite/database.ts";
import { createTestSigner } from "../capabilities/identity/testkit.ts";
import { CAPABILITIES } from "../capabilities/registry.ts";
import { createHttpHandler } from "./router.ts";
import { createUserServices } from "./services.ts";
import { FakeGoogle } from "../adapters/google/fake.ts";
import { createGoogleRoutes } from "./oauth-routes.ts";
import { systemClock } from "../services/clock.ts";
import { totpAt } from "../capabilities/sessions/totp.ts";
import { seededTestnet } from "../adapters/testnet/scenario.ts";
import { bytesToHex } from "../core/assets.ts";
import { encodeBaseAddress } from "../core/address.ts";

type Answer = { status: number; body: any; cookie?: string; setCookie?: string };

async function serve(t: test.TestContext, opts: { secureCookies?: boolean; services?: boolean; google?: boolean; chain?: boolean } = {}) {
  const inbox = new TestInbox();
  const app = createMemoryApp("Preview", { logSink: () => {} });
  const net = seededTestnet();
  const { services } = await createUserServices({
    db: new SqliteDatabase(":memory:"),
    mailer: inbox,
    capabilities: CAPABILITIES,
    ...(opts.chain ? { chain: { accounts: net, stake: net, assets: net, delegator: net, submitter: net }, network: "Preview" as const } : {}),
  });
  const api = createHttpHandler({
    wallet: app.wallet,
    tx: app.tx,
    config: { network: "Preview", apiKeys: ["machine-key-123456"] },
    log: app.log,
    capabilities: CAPABILITIES,
    ...(opts.services === false ? {} : { services }),
    secureCookies: opts.secureCookies ?? false,
  });
  const google = new FakeGoogle();
  let host = "";
  const googleRoutes = createGoogleRoutes({
    ...(opts.services === false ? {} : { services }),
    ...(opts.google === false ? {} : { provider: google }),
    redirectUri: () => `http://${host}/v1/sessions/google/callback`,
    network: "Preview",
    log: app.log,
    clock: systemClock,
    secureCookies: opts.secureCookies ?? false,
  });
  const server = createServer((req, res) => {
    void googleRoutes(req, res).then((handled) => (handled ? undefined : api(req, res)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(() => server.close());

  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> => {
    const res = await fetch(`http://${host}${path}`, {
      method,
      headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const setCookie = res.headers.get("set-cookie") ?? undefined;
    return { status: res.status, body: await res.json().catch(() => undefined), ...(setCookie ? { setCookie, cookie: setCookie.split(";")[0] } : {}) };
  };

  /** Sign up (or in) by email; returns the cookie header to send. */
  const signIn = async (email: string): Promise<Answer> => {
    assert.equal((await call("POST", "/v1/sessions/email/start", { email })).status, 200);
    return call("POST", "/v1/sessions/email/verify", { email, code: inbox.latestCode(email) });
  };

  /** A wallet signature for `purpose`, as the browser would make it. */
  const walletProof = async (signer: ReturnType<typeof createTestSigner>, purpose: "login" | "link") => {
    const challenge = await call("POST", "/v1/identity/challenge", { domain: "localhost:8787", purpose });
    assert.equal(challenge.status, 200, "issuing a challenge is public: no API key");
    const signature = signer.signData(new TextEncoder().encode(challenge.body.message), 0);
    return { nonce: challenge.body.nonce, domain: "localhost:8787", signature, label: "Cardafin Web Wallet" };
  };

  /** A browser navigation: no redirects followed, cookies sent as given. */
  const visit = async (path: string, cookie = "") => {
    const res = await fetch(path.startsWith("http") ? path : `http://${host}${path}`, { redirect: "manual", headers: cookie ? { cookie } : {} });
    return { status: res.status, location: res.headers.get("location") ?? "", setCookies: res.headers.getSetCookie() };
  };

  return { call, signIn, walletProof, inbox, host, visit, google };
}

test("signing in by email sets an HttpOnly session cookie, and the token is not in the body", async (t) => {
  const { signIn } = await serve(t);
  const res = await signIn("ajay@example.com");
  assert.equal(res.status, 200);
  assert.equal(res.body.signedIn, true);
  assert.equal(res.body.created, true);
  assert.equal(res.body.token, undefined, "a browser never sees the token");
  assert.match(res.setCookie ?? "", /^cardafin_session=cfs_[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000$/);
});

test("behind HTTPS the cookie is Secure too", async (t) => {
  const { signIn } = await serve(t, { secureCookies: true });
  assert.match((await signIn("ajay@example.com")).setCookie ?? "", /; Secure$/);
});

test("an app gets the token in the body, no cookie, and uses it as a bearer", async (t) => {
  const { call, inbox } = await serve(t);
  await call("POST", "/v1/sessions/email/start", { email: "ajay@example.com" });
  const res = await call("POST", "/v1/sessions/email/verify", { email: "ajay@example.com", code: inbox.latestCode("ajay@example.com"), client: "app" });
  assert.equal(res.setCookie, undefined);
  assert.match(res.body.token, /^cfs_/);
  assert.equal(res.body.client, "app");
  const me = await call("GET", "/v1/profiles/me", undefined, { authorization: `Bearer ${res.body.token}` });
  assert.equal(me.status, 200);
  assert.equal(me.body.session.client, "app");
});

test("people need no API key; machines still do; and an API key is not a session", async (t) => {
  const { call } = await serve(t);
  assert.equal((await call("GET", "/v1/sessions/current")).status, 200);
  assert.equal((await call("GET", "/v1/wallet/address")).status, 401, "machine routes are unchanged");
  const withKey = await call("GET", "/v1/profiles/me", undefined, { authorization: "Bearer machine-key-123456" });
  assert.equal(withKey.status, 401);
  assert.equal(withKey.body.error.code, "NOT_SIGNED_IN");
});

test("cookie-backed POSTs must be JSON, from this site", async (t) => {
  const { call, host } = await serve(t);
  const form = await fetch(`http://${host}/v1/sessions/email/start`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "email=ajay%40example.com",
  });
  assert.equal(form.status, 415);
  const crossSite = await call("POST", "/v1/sessions/signout", {}, { origin: "https://evil.example.net" });
  assert.equal(crossSite.status, 403);
  assert.equal(crossSite.body.error.code, "FORBIDDEN_ORIGIN");
  const sameSite = await call("POST", "/v1/sessions/signout", {}, { origin: `http://${host}` });
  assert.equal(sameSite.status, 200);
  // The Cardafin Wallet extension posts from its own origin, which no web page can send.
  const extension = await call("POST", "/v1/sessions/signout", {}, { origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop" });
  assert.equal(extension.status, 200);
  // A look-alike web origin is still refused.
  const lookAlike = await call("POST", "/v1/sessions/signout", {}, { origin: "https://chrome-extension.evil.example" });
  assert.equal(lookAlike.status, 403);
});

test("without a database the sign-in routes say so, instead of failing oddly", async (t) => {
  const { call } = await serve(t, { services: false });
  const res = await call("POST", "/v1/sessions/email/start", { email: "ajay@example.com" });
  assert.equal(res.status, 503);
  assert.equal(res.body.error.code, "NOT_CONFIGURED");
});

test("the journey: email sign-up, username, link a wallet, sign out, sign back in with the wallet", async (t) => {
  const { call, signIn, walletProof } = await serve(t);
  const signer = createTestSigner();

  // A wallet on its own gets "no account" — email comes first.
  const early = await call("POST", "/v1/sessions/wallet", await walletProof(signer, "login"));
  assert.equal(early.status, 200);
  assert.equal(early.body.signedIn, false);
  assert.equal(early.body.reason, "no-account");
  assert.equal(early.setCookie, undefined);

  const signedUp = await signIn("ajay@example.com");
  const cookie = { cookie: signedUp.cookie! };
  assert.equal((await call("GET", "/v1/profiles/me", undefined, cookie)).body.needs, "username");

  const check = await call("GET", "/v1/profiles/username/check?username=ajay_george_1", undefined, cookie);
  assert.deepEqual(check.body, { username: "ajay_george_1", available: true, problems: [], message: null });
  const claimed = await call("POST", "/v1/profiles/username", { username: "ajay_george_1" }, cookie);
  assert.equal(claimed.status, 200);
  assert.equal(claimed.body.needs, null);

  // A login signature cannot link; a link signature can.
  const wrongPurpose = await call("POST", "/v1/sessions/link/wallet", await walletProof(signer, "login"), cookie);
  assert.equal(wrongPurpose.status, 401);
  const linked = await call("POST", "/v1/sessions/link/wallet", await walletProof(signer, "link"), cookie);
  assert.equal(linked.status, 200, JSON.stringify(linked.body));
  assert.equal(linked.body.account.wallets[0].label, "Cardafin Web Wallet");
  const stake = linked.body.account.wallets[0].rewardAddress;

  assert.equal((await call("POST", "/v1/sessions/signout", {}, cookie)).status, 200);
  assert.equal((await call("GET", "/v1/profiles/me", undefined, cookie)).status, 401);

  const back = await call("POST", "/v1/sessions/wallet", await walletProof(signer, "login"));
  assert.equal(back.body.signedIn, true);
  assert.equal(back.body.account.accountId, signedUp.body.account.accountId);
  const me = await call("GET", "/v1/profiles/me", undefined, { cookie: back.cookie! });
  assert.equal(me.body.username, "ajay_george_1");
  assert.deepEqual(me.body.session.signedInWith, { kind: "wallet", value: stake });

  // Another profile cannot take this wallet.
  const bob = await signIn("bob@example.com");
  const stolen = await call("POST", "/v1/sessions/link/wallet", await walletProof(signer, "link"), { cookie: bob.cookie! });
  assert.equal(stolen.status, 409);

  // The username is taken for everyone else.
  const taken = await call("POST", "/v1/profiles/username", { username: "AJAY_GEORGE_1" }, { cookie: bob.cookie! });
  assert.equal(taken.status, 409);
});

/** "name=value" of a Set-Cookie list, by name. */
function cookieNamed(setCookies: string[], name: string): string | undefined {
  return setCookies.map((c) => c.split(";")[0]!).find((c) => c.startsWith(`${name}=`));
}

test("google over HTTP: start → consent → callback signs in with a cookie, bound to the browser that started", async (t) => {
  const { visit, google, call } = await serve(t);
  const start = await visit("/v1/sessions/google/start?mode=signin");
  assert.equal(start.status, 302);
  const binding = cookieNamed(start.setCookies, "cardafin_oauth");
  assert.ok(binding, "the browser is bound with a cookie");
  assert.match(start.setCookies[0]!, /HttpOnly; SameSite=Lax/);
  const auth = new URL(start.location, "http://localhost");
  assert.equal(auth.pathname, "/dev/google");
  assert.equal(auth.searchParams.get("code_challenge")?.length, 43, "an S256 challenge");
  const back = google.consent({ email: "g@example.com", state: auth.searchParams.get("state")!, redirectUri: auth.searchParams.get("redirect_uri")!, codeChallenge: auth.searchParams.get("code_challenge")! });

  const elsewhere = await visit(back, "cardafin_oauth=another-browsers-binding");
  assert.equal(elsewhere.status, 302);
  assert.equal(elsewhere.location, "/signin?error=google-expired", "the callback in another browser is refused");

  // The state was used up by that attempt: start again in the right browser.
  const again = await visit("/v1/sessions/google/start?mode=signin");
  const auth2 = new URL(again.location, "http://localhost");
  const back2 = google.consent({ email: "g@example.com", state: auth2.searchParams.get("state")!, redirectUri: auth2.searchParams.get("redirect_uri")!, codeChallenge: auth2.searchParams.get("code_challenge")! });
  const done = await visit(back2, cookieNamed(again.setCookies, "cardafin_oauth")!);
  assert.equal(done.status, 302);
  assert.equal(done.location, "/profile");
  const session = cookieNamed(done.setCookies, "cardafin_session");
  assert.match(session ?? "", /^cardafin_session=cfs_/);
  const methods = await call("GET", "/v1/sessions/methods", undefined, { cookie: session! });
  assert.equal(methods.status, 200);
  assert.deepEqual([methods.body.google.linked, methods.body.google.email, methods.body.emails[0].email], [true, "g@example.com", "g@example.com"]);
});

test("google over HTTP: link mode from the profile; cancel comes back with a reason; not configured says so", async (t) => {
  const { visit, google, signIn, call } = await serve(t);
  const alice = await signIn("ajay@example.com");
  const start = await visit("/v1/sessions/google/start?mode=link", alice.cookie!);
  const auth = new URL(start.location, "http://localhost");
  const back = google.consent({ email: "work@example.com", state: auth.searchParams.get("state")!, redirectUri: auth.searchParams.get("redirect_uri")!, codeChallenge: auth.searchParams.get("code_challenge")! });
  const done = await visit(back, `${alice.cookie!}; ${cookieNamed(start.setCookies, "cardafin_oauth")!}`);
  assert.equal(done.location, "/profile?google=connected");
  const methods = await call("GET", "/v1/sessions/methods", undefined, { cookie: alice.cookie! });
  assert.equal(methods.body.google.email, "work@example.com");
  const unlinked = await call("POST", "/v1/sessions/unlink", { kind: "google" }, { cookie: alice.cookie! });
  assert.equal(unlinked.status, 200);

  const cancelled = await visit("/v1/sessions/google/callback?error=access_denied&state=x");
  assert.equal(cancelled.location, "/signin?error=google-cancelled");

  const off = await serve(t, { google: false });
  assert.deepEqual((await off.call("GET", "/v1/sessions/google")).body, { configured: false });
  const offStart = await off.visit("/v1/sessions/google/start?mode=signin");
  assert.equal(offStart.status, 503);
});

test("password and authenticator app over HTTP: set, sign in, second step, recovery code", async (t) => {
  const { call, signIn } = await serve(t);
  const alice = await signIn("ajay@example.com");
  const cookie = { cookie: alice.cookie! };
  assert.equal((await call("POST", "/v1/sessions/password/set", { password: "short" }, cookie)).status, 400);
  assert.equal((await call("POST", "/v1/sessions/password/set", { password: "a long enough one" }, cookie)).status, 200);

  const setup = await call("POST", "/v1/sessions/totp/setup", {}, cookie);
  assert.equal(setup.status, 200);
  assert.match(setup.body.uri, /^otpauth:\/\/totp\/cardafin:ajay%40example\.com\?secret=[A-Z2-7]{32}&issuer=cardafin$/);
  const enabled = await call("POST", "/v1/sessions/totp/enable", { code: totpAt(setup.body.secret, Date.now()) }, cookie);
  assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
  assert.equal(enabled.body.recoveryCodes.length, 10);

  const wrong = await call("POST", "/v1/sessions/password", { email: "ajay@example.com", password: "not the one" });
  assert.equal(wrong.status, 401);
  const first = await call("POST", "/v1/sessions/password", { email: "ajay@example.com", password: "a long enough one" });
  assert.equal(first.status, 200);
  assert.deepEqual([first.body.signedIn, first.body.needs], [false, "totp"]);
  assert.equal(first.setCookie, undefined, "no session before the second step");
  const done = await call("POST", "/v1/sessions/totp", { ticket: first.body.ticket, code: enabled.body.recoveryCodes[0] });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.match(done.setCookie ?? "", /^cardafin_session=cfs_/);

  const list = await call("GET", "/v1/sessions/list", undefined, { cookie: done.cookie! });
  assert.equal(list.body.sessions.length, 2);
  assert.equal(list.body.sessions.find((s: { current: boolean }) => s.current).method, "password");
  const others = await call("POST", "/v1/sessions/signout-others", {}, { cookie: done.cookie! });
  assert.equal(others.body.revoked, 1);
  assert.equal((await call("GET", "/v1/profiles/me", undefined, cookie)).status, 401, "the first browser is signed out");
});

test("the wallet link over HTTP: a login signature → an app token → profile → pay-address for another person → notifications", async (t) => {
  const { call, signIn, walletProof } = await serve(t, { chain: true });
  const alice = createTestSigner();
  const bob = createTestSigner();

  // Both are on cardafin with a wallet (email first, then a link signature); Bob says where he receives.
  const aliceWeb = { cookie: (await signIn("alice@example.com")).cookie! };
  assert.equal((await call("POST", "/v1/profiles/username", { username: "alice_k" }, aliceWeb)).status, 200);
  assert.equal((await call("POST", "/v1/sessions/link/wallet", await walletProof(alice, "link"), aliceWeb)).status, 200);
  const bobWeb = { cookie: (await signIn("bob@example.com")).cookie! };
  assert.equal((await call("POST", "/v1/profiles/username", { username: "bob_b" }, bobWeb)).status, 200);
  assert.equal((await call("POST", "/v1/sessions/link/wallet", await walletProof(bob, "link"), bobWeb)).status, 200);
  const bobHex = bytesToHex(bob.keyHash);
  const bobAddress = encodeBaseAddress(0, bobHex, bobHex);
  assert.ok(bobAddress.ok);
  const receiving = await call("POST", "/v1/accounts/receiving", { receiveAddress: bobAddress.value }, bobWeb);
  assert.equal(receiving.status, 200, JSON.stringify(receiving.body));

  // The browser wallet signs in as an app: a token in the body, no cookie.
  const signedIn = await call("POST", "/v1/sessions/wallet", { ...(await walletProof(alice, "login")), label: "Cardafin Wallet", client: "app" });
  assert.equal(signedIn.status, 200, JSON.stringify(signedIn.body));
  assert.equal(signedIn.body.signedIn, true);
  assert.equal(signedIn.setCookie, undefined, "an app gets no cookie");
  assert.match(signedIn.body.token, /^cfs_[A-Za-z0-9_-]{43}$/);
  const app = { authorization: `Bearer ${signedIn.body.token}` };

  const me = await call("GET", "/v1/profiles/me", undefined, app);
  assert.equal(me.status, 200);
  assert.equal(me.body.username, "alice_k");
  assert.equal(me.body.session.client, "app");

  const pay = await call("POST", "/v1/accounts/pay-address", { to: "@bob_b" }, app);
  assert.equal(pay.status, 200, JSON.stringify(pay.body));
  assert.equal(pay.body.display, "@bob_b");
  assert.equal(pay.body.address, bobAddress.value, "Bob has no spare account: his account's own address, on this server's network");
  assert.match(pay.body.address, /^addr_test1/);
  assert.equal(pay.body.oneTime, false);
  assert.ok(pay.body.expiresAt > Date.now());

  const nobody = await call("POST", "/v1/accounts/pay-address", { to: "@nobody_here" }, app);
  const walletless = await call("POST", "/v1/accounts/pay-address", { to: "someone@example.com" }, app);
  assert.equal(nobody.status, 400);
  assert.equal(nobody.body.error.details.reason, "cannot-pay");
  assert.equal(walletless.body.error.details.reason, "cannot-pay");
  assert.equal((await call("POST", "/v1/accounts/pay-address", { to: "@bob_b", amount: 1 }, app)).status, 400, "closed body");

  const news = await call("GET", "/v1/accounts/notifications", undefined, app);
  assert.equal(news.status, 200);
  assert.deepEqual(news.body, { items: [], cursor: 0, waiting: 0 });
  assert.equal((await call("GET", "/v1/accounts/notifications?since=abc", undefined, app)).status, 400);
  assert.equal((await call("GET", "/v1/accounts/notifications", undefined, bobWeb)).status, 200, "the website's cookie works too");

  // Without the token, nothing; signed out, the token is dead.
  assert.equal((await call("POST", "/v1/accounts/pay-address", { to: "@bob_b" })).status, 401);
  assert.equal((await call("GET", "/v1/accounts/notifications")).status, 401);
  assert.equal((await call("POST", "/v1/sessions/signout", {}, app)).status, 200);
  assert.equal((await call("GET", "/v1/profiles/me", undefined, app)).status, 401);
  assert.equal((await call("GET", "/v1/accounts/notifications", undefined, app)).status, 401);
});
