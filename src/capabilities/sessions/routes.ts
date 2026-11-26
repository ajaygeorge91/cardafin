// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The sign-in routes. People, not machines: "public" before sign-in,
// "session" after. A browser gets its session as an HttpOnly cookie and
// never sees the token; an app (`client: "app"`) gets the token in the
// response, to keep in its secure storage and send as
// `Authorization: Bearer cfs_…`.

import { CardafinError } from "../../core/errors.ts";
import type { Result } from "../../core/result.ts";
import type { LinkedAccount, Session } from "../../ports/sessions.ts";
import type { CapabilityContext, CapabilityResult, CapabilityRoute, SetCookie } from "../types.ts";
import { SESSION_COOKIE } from "../types.ts";
import {
  parseEmailLinkVerify,
  parseEmailStart,
  parseEmailVerify,
  parseEmpty,
  parsePasswordSet,
  parsePasswordSignIn,
  parseSessionId,
  parseTotpCode,
  parseTotpFinish,
  parseUnlink,
  parseWalletLink,
  parseWalletSignIn,
} from "./requests.ts";
import type { SignedIn, SignInDeps, SignInStep } from "./service.ts";
import { requireService, SESSION_TTL_MS, SignInService, sqlSignInStores } from "./service.ts";
import { SqlSessionStore } from "./stores.ts";

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw result.error;
  return result.value;
}

const clearCookie: SetCookie = { name: SESSION_COOKIE, value: "", maxAgeSeconds: 0 };

/** The account as its holder may see it: what signs in, and when. */
export function accountView(account: LinkedAccount) {
  return {
    accountId: account.accountId,
    createdAt: account.createdAt,
    emails: account.credentials
      .filter((c) => c.ref.kind === "email")
      .map((c) => ({ email: c.ref.kind === "email" ? c.ref.email : "", linkedAt: c.linkedAt, lastUsedAt: c.lastUsedAt ?? null })),
    wallets: account.credentials
      .filter((c) => c.ref.kind === "wallet")
      .map((c) => ({
        rewardAddress: c.ref.kind === "wallet" ? c.ref.rewardAddress : "",
        label: c.label ?? null,
        publicKeyHex: c.publicKeyHex ?? null,
        linkedAt: c.linkedAt,
        lastUsedAt: c.lastUsedAt ?? null,
      })),
  };
}

function sessionView(session: Session) {
  const credential = session.credential;
  return {
    accountId: session.accountId,
    client: session.client,
    expiresAt: session.expiresAt,
    signedInWith:
      credential.kind === "email"
        ? { kind: "email", email: credential.email }
        : credential.kind === "wallet"
          ? { kind: "wallet", rewardAddress: credential.rewardAddress }
          : { kind: "oauth", providerId: credential.providerId },
  };
}

/** A sign-in that may need a second step: in, or `{ signedIn: false, needs: "totp", ticket }`. */
export function stepResult(step: SignInStep): CapabilityResult {
  if (step.signedIn) return signedInResult(step);
  return { status: 200, body: { signedIn: false, needs: step.needs, ticket: step.ticket, expiresAt: step.expiresAt } };
}

export function signedInResult(signed: SignedIn): CapabilityResult {
  const body = {
    signedIn: true,
    created: signed.created,
    ...sessionView(signed.session),
    account: accountView(signed.account),
    ...(signed.session.client === "app" ? { token: signed.token } : {}),
  };
  return signed.session.client === "web"
    ? { status: 200, body, cookies: [{ name: SESSION_COOKIE, value: signed.token, maxAgeSeconds: SESSION_TTL_MS / 1000 }] }
    : { status: 200, body };
}

/** The service on a capability context, for the routes here and for the OAuth glue in src/http. */
export function signInDepsFrom(ctx: CapabilityContext): SignInDeps | undefined {
  if (!ctx.db || !ctx.mailer || !ctx.identity || !ctx.accounts) return undefined;
  return {
    accounts: ctx.accounts,
    sessions: ctx.sessions instanceof SqlSessionStore ? ctx.sessions : new SqlSessionStore(ctx.db),
    ...sqlSignInStores(ctx.db),
    mailer: ctx.mailer,
    identity: ctx.identity,
    network: ctx.network,
    clock: ctx.clock,
    log: ctx.log,
    ...(ctx.people ? { people: ctx.people } : {}),
  };
}

export function sessionsRoutes(ctx: CapabilityContext): CapabilityRoute[] {
  let service: SignInService | undefined;
  const signIn = (): SignInService => {
    if (!service) {
      const deps = signInDepsFrom(ctx);
      if (deps) service = new SignInService(deps);
    }
    return requireService(service);
  };

  return [
    {
      method: "POST",
      path: "/sessions/email/start",
      access: "public",
      handler: async ({ body, client }) => {
        const req = unwrap(parseEmailStart(body));
        return { status: 200, body: unwrap(await signIn().startEmail(req.email, client.ip)) };
      },
    },
    {
      method: "POST",
      path: "/sessions/email/verify",
      access: "public",
      handler: async ({ body, client }) => {
        const req = unwrap(parseEmailVerify(body));
        return stepResult(unwrap(await signIn().verifyEmail(req.email, req.code, req.client, client.userAgent)));
      },
    },
    {
      method: "POST",
      path: "/sessions/password",
      access: "public",
      handler: async ({ body, client }) => {
        const req = unwrap(parsePasswordSignIn(body));
        return stepResult(unwrap(await signIn().passwordSignIn(req.email, req.password, { client: req.client, userAgent: client.userAgent }, client.ip)));
      },
    },
    {
      method: "POST",
      path: "/sessions/totp",
      access: "public",
      handler: async ({ body }) => {
        const req = unwrap(parseTotpFinish(body));
        return signedInResult(unwrap(await signIn().finishSecondFactor(req.ticket, req.code)));
      },
    },
    {
      method: "POST",
      path: "/sessions/wallet",
      access: "public",
      handler: async ({ body, client }) => {
        const req = unwrap(parseWalletSignIn(body));
        const result = unwrap(await signIn().walletSignIn(req, req.client, client.userAgent));
        return result.signedIn ? signedInResult(result) : { status: 200, body: result };
      },
    },
    {
      method: "GET",
      path: "/sessions/current",
      access: "public",
      handler: ({ session }) => ({
        status: 200,
        body: session ? { signedIn: true, ...sessionView(session) } : { signedIn: false },
      }),
    },
    {
      method: "GET",
      path: "/sessions/methods",
      access: "session",
      handler: async ({ session }) => ({ status: 200, body: await signIn().methods(session!) }),
    },
    {
      method: "GET",
      path: "/sessions/list",
      access: "session",
      handler: async ({ session }) => ({ status: 200, body: { sessions: await signIn().listSessions(session!) } }),
    },
    {
      method: "POST",
      path: "/sessions/revoke",
      access: "session",
      handler: async ({ body, session }) => {
        const req = unwrap(parseSessionId(body));
        const revoked = unwrap(await signIn().revokeSession(session!, req.id));
        return { status: 200, body: revoked, ...(revoked.current ? { cookies: [clearCookie] } : {}) };
      },
    },
    {
      method: "POST",
      path: "/sessions/signout",
      access: "public",
      handler: async ({ session }) => {
        if (session) await signIn().signOut(session);
        return { status: 200, body: { signedIn: false }, cookies: [clearCookie] };
      },
    },
    {
      method: "POST",
      path: "/sessions/signout-everywhere",
      access: "session",
      handler: async ({ session }) => {
        const revoked = await signIn().signOutEverywhere(session!);
        return { status: 200, body: { signedIn: false, revoked }, cookies: [clearCookie] };
      },
    },
    {
      method: "POST",
      path: "/sessions/signout-others",
      access: "session",
      handler: async ({ body, session }) => {
        unwrap(parseEmpty(body));
        return { status: 200, body: { revoked: await signIn().signOutOthers(session!) } };
      },
    },
    {
      method: "POST",
      path: "/sessions/link/wallet",
      access: "session",
      handler: async ({ body, session }) => {
        const req = unwrap(parseWalletLink(body));
        return { status: 200, body: { account: accountView(unwrap(await signIn().linkWallet(session!, req))) } };
      },
    },
    {
      method: "POST",
      path: "/sessions/link/email/start",
      access: "session",
      handler: async ({ body, session, client }) => {
        const req = unwrap(parseEmailStart(body));
        return { status: 200, body: unwrap(await signIn().startEmailLink(session!, req.email, client.ip)) };
      },
    },
    {
      method: "POST",
      path: "/sessions/link/email/verify",
      access: "session",
      handler: async ({ body, session }) => {
        const req = unwrap(parseEmailLinkVerify(body));
        return { status: 200, body: { account: accountView(unwrap(await signIn().verifyEmailLink(session!, req.email, req.code, req.replace))) } };
      },
    },
    {
      method: "POST",
      path: "/sessions/unlink",
      access: "session",
      handler: async ({ body, session }) => {
        const req = unwrap(parseUnlink(body));
        let ref = req;
        if (req.kind === "google") {
          const account = await ctx.accounts?.get(session!.accountId);
          const google = account?.credentials.find((c) => c.ref.kind === "oauth" && c.ref.providerId === "google");
          if (!google) throw new CardafinError("INVALID_REQUEST", "Google is not connected to this profile");
          ref = google.ref;
        }
        return { status: 200, body: { account: accountView(unwrap(await signIn().unlink(session!, ref as Exclude<typeof req, { kind: "google" }>))) } };
      },
    },
    {
      method: "POST",
      path: "/sessions/password/set",
      access: "session",
      handler: async ({ body, session }) => {
        const req = unwrap(parsePasswordSet(body));
        return { status: 200, body: { password: unwrap(await signIn().setPassword(session!, req.password, req.currentPassword)) } };
      },
    },
    {
      method: "POST",
      path: "/sessions/password/remove",
      access: "session",
      handler: async ({ body, session }) => {
        unwrap(parseEmpty(body));
        return { status: 200, body: { password: unwrap(await signIn().removePassword(session!)) } };
      },
    },
    {
      method: "POST",
      path: "/sessions/totp/setup",
      access: "session",
      handler: async ({ body, session }) => {
        unwrap(parseEmpty(body));
        return { status: 200, body: unwrap(await signIn().totpSetup(session!)) };
      },
    },
    {
      method: "POST",
      path: "/sessions/totp/enable",
      access: "session",
      handler: async ({ body, session }) => {
        const req = unwrap(parseTotpCode(body));
        return { status: 200, body: unwrap(await signIn().totpEnable(session!, req.code)) };
      },
    },
    {
      method: "POST",
      path: "/sessions/totp/disable",
      access: "session",
      handler: async ({ body, session }) => {
        const req = unwrap(parseTotpCode(body));
        return { status: 200, body: unwrap(await signIn().totpDisable(session!, req.code)) };
      },
    },
  ];
}
