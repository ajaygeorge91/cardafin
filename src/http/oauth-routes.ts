// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// "Continue with Google": the three routes that are browser navigations, not
// JSON calls, so they live beside the router rather than in it —
//
//   GET /v1/sessions/google                → { configured }
//   GET /v1/sessions/google/start?mode=signin|link
//                                          → 302 to Google, with a binding cookie
//   GET /v1/sessions/google/callback       → 302 to /profile, or /signin?error=…
//
// The rules are the sessions module's (SignInService.oauthStart/oauthFinish);
// this file only reads cookies, sets them, and redirects. The binding
// cookie ties the callback to the browser that started the flow, so a
// callback URL someone else started (login CSRF) is refused.

import type { IncomingMessage, ServerResponse } from "node:http";

import { signInDepsFrom } from "../capabilities/sessions/routes.ts";
import { SESSION_TTL_MS, SignInService } from "../capabilities/sessions/service.ts";
import { SESSION_COOKIE, SESSION_TOKEN_PREFIX } from "../capabilities/types.ts";
import { isCardafinError } from "../core/errors.ts";
import type { Network } from "../core/network.ts";
import type { Clock } from "../ports/clock.ts";
import type { Logger } from "../ports/logger.ts";
import type { OAuthProvider } from "../ports/oauth.ts";
import type { Session } from "../ports/sessions.ts";
import type { UserServices } from "./services.ts";

export const OAUTH_BINDING_COOKIE = "cardafin_oauth";
const BASE = "/v1/sessions/google";

export type GoogleRoutesOptions = {
  services?: UserServices;
  /** Absent: Google sign-in is not configured, and the routes say so. */
  provider?: OAuthProvider;
  /** Where Google sends the browser back. A function for the dev console, which knows only the Host. */
  redirectUri: string | ((req: IncomingMessage) => string);
  network: Network;
  log: Logger;
  clock: Clock;
  secureCookies: boolean;
};

function cookies(req: IncomingMessage): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of String(req.headers.cookie ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name) out.set(name, rest.join("="));
  }
  return out;
}

function cookie(name: string, value: string, maxAgeSeconds: number, secure: boolean, path = "/"): string {
  return [`${name}=${value}`, `Path=${path}`, "HttpOnly", "SameSite=Lax", `Max-Age=${maxAgeSeconds}`, ...(secure ? ["Secure"] : [])].join("; ");
}

function redirect(res: ServerResponse, location: string, setCookies: string[] = []): void {
  res.writeHead(302, { location, "cache-control": "no-store", ...(setCookies.length ? { "set-cookie": setCookies } : {}) });
  res.end();
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

/** A short, stable word for the page to turn into a sentence. */
function reasonOf(error: unknown): string {
  if (!isCardafinError(error)) return "google-failed";
  const reason = (error.details as { reason?: string } | undefined)?.reason;
  if (reason === "linked-elsewhere") return "google-linked-elsewhere";
  if (reason === "bad-state") return "google-expired";
  if (reason === "email-not-verified") return "google-email-unverified";
  if (error.code === "NOT_SIGNED_IN") return "signin-first";
  return "google-failed";
}

/** Answers the Google routes; false for any other path. */
export function createGoogleRoutes(opts: GoogleRoutesOptions): (req: IncomingMessage, res: ServerResponse) => Promise<boolean> {
  let service: SignInService | undefined;
  const signIn = (): SignInService | undefined => {
    if (!service && opts.services) {
      const deps = signInDepsFrom({ ...opts.services, network: opts.network, log: opts.log, clock: opts.clock });
      if (deps) service = new SignInService(deps);
    }
    return service;
  };
  const redirectUri = (req: IncomingMessage) => (typeof opts.redirectUri === "function" ? opts.redirectUri(req) : opts.redirectUri);

  async function sessionOf(req: IncomingMessage): Promise<Session | undefined> {
    const token = cookies(req).get(SESSION_COOKIE);
    if (!token?.startsWith(SESSION_TOKEN_PREFIX) || !opts.services?.sessions) return undefined;
    return opts.services.sessions.authenticate(token, opts.clock.now());
  }

  return async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== BASE && !url.pathname.startsWith(`${BASE}/`)) return false;
    if (req.method !== "GET") {
      json(res, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "method not allowed" } });
      return true;
    }
    const provider = opts.provider;
    const service = signIn();

    if (url.pathname === BASE) {
      json(res, 200, { configured: Boolean(provider && service) });
      return true;
    }
    if (!provider || !service) {
      json(res, 503, { error: { code: "NOT_CONFIGURED", message: "Google sign-in is not configured on this server" } });
      return true;
    }

    if (url.pathname === `${BASE}/start`) {
      const mode = url.searchParams.get("mode") === "link" ? "link" : "signin";
      const session = await sessionOf(req);
      const started = await service.oauthStart(provider, mode, redirectUri(req), session);
      if (!started.ok) {
        redirect(res, `/signin?error=${reasonOf(started.error)}`);
        return true;
      }
      redirect(res, started.value.url, [cookie(OAUTH_BINDING_COOKIE, started.value.binding, 600, opts.secureCookies, BASE)]);
      return true;
    }

    if (url.pathname === `${BASE}/callback`) {
      const session = await sessionOf(req);
      const back = session ? "/profile" : "/signin";
      const clearBinding = cookie(OAUTH_BINDING_COOKIE, "", 0, opts.secureCookies, BASE);
      const code = url.searchParams.get("code");
      const state = url.searchParams.get("state");
      if (!code || !state) {
        // "Cancel" on Google's screen comes back as ?error=access_denied.
        redirect(res, `${back}?error=${url.searchParams.has("error") ? "google-cancelled" : "google-failed"}`, [clearBinding]);
        return true;
      }
      try {
        const finished = await service.oauthFinish(
          provider,
          { code, state, binding: cookies(req).get(OAUTH_BINDING_COOKIE), redirectUri: redirectUri(req) },
          { client: "web", userAgent: String(req.headers["user-agent"] ?? "") },
          session,
        );
        if (!finished.ok) {
          opts.log.info("google sign-in refused", { code: finished.error.code, reason: reasonOf(finished.error) });
          redirect(res, `${back}?error=${reasonOf(finished.error)}`, [clearBinding]);
          return true;
        }
        if (finished.value.mode === "link") {
          redirect(res, "/profile?google=connected", [clearBinding]);
          return true;
        }
        const step = finished.value.step;
        if (!step.signedIn) {
          // The ticket rides in the fragment: never sent to a server, never in a Referer.
          redirect(res, `/signin#totp=${step.ticket}`, [clearBinding]);
          return true;
        }
        redirect(res, "/profile", [clearBinding, cookie(SESSION_COOKIE, step.token, SESSION_TTL_MS / 1000, opts.secureCookies)]);
      } catch (error) {
        opts.log.error("google sign-in failed", { error: error instanceof Error ? error.message : String(error) });
        redirect(res, `${back}?error=google-failed`, [clearBinding]);
      }
      return true;
    }

    json(res, 404, { error: { code: "NOT_FOUND", message: "not found" } });
    return true;
  };
}
