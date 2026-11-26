// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Google sign-in: OAuth 2.0 authorization code flow with PKCE, and the ID
// token it returns, checked here rather than trusted — signature (RS256,
// against Google's published keys), issuer, audience, expiry, and whether
// Google vouches for the email. `fetch` and node:crypto only; `fetch` is
// injectable so the checks are tested offline with a key made in the test.

import { createPublicKey, verify as verifySignature } from "node:crypto";
import type { JsonWebKey } from "node:crypto";

import { fail } from "../../core/errors.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import type { AuthorizeRequest, OAuthProvider, OAuthSubject } from "../../ports/oauth.ts";

export const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
/** Clock difference tolerated between Google and this server. */
const SKEW_SECONDS = 60;

export type GoogleOptions = {
  clientId: string;
  clientSecret: string;
  fetch?: typeof fetch;
  now?: () => number;
};

type Jwk = JsonWebKey & { kid?: string };

function decodePart(part: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const refused = (reason: string, message = "Google did not accept that sign-in; start again"): Result<never> =>
  fail("PROVIDER_ERROR", message, { provider: "google", reason });

export class GoogleOAuthProvider implements OAuthProvider {
  readonly id = "google";
  readonly #o: Required<GoogleOptions>;
  #keys: { keys: Jwk[]; until: number } | undefined;

  constructor(options: GoogleOptions) {
    this.#o = { fetch: globalThis.fetch.bind(globalThis), now: () => Date.now(), ...options };
  }

  authorizeUrl(req: AuthorizeRequest): string {
    const q = new URLSearchParams({
      client_id: this.#o.clientId,
      redirect_uri: req.redirectUri,
      response_type: "code",
      scope: (req.scopes ?? ["openid", "email"]).join(" "),
      state: req.state,
      code_challenge: req.codeChallenge,
      code_challenge_method: "S256",
      prompt: "select_account",
    });
    return `${GOOGLE_AUTHORIZE_URL}?${q.toString()}`;
  }

  async exchangeCode(code: string, redirectUri: string, codeVerifier: string): Promise<Result<OAuthSubject>> {
    let res: Response;
    try {
      res = await this.#o.fetch(GOOGLE_TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: this.#o.clientId,
          client_secret: this.#o.clientSecret,
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
          code_verifier: codeVerifier,
        }).toString(),
      });
    } catch {
      return refused("unreachable", "Google could not be reached; try again");
    }
    const body = (await res.json().catch(() => undefined)) as { id_token?: unknown } | undefined;
    if (!res.ok || typeof body?.id_token !== "string") return refused("token-exchange");
    return this.verifyIdToken(body.id_token);
  }

  /** Every check on the ID token. Public for its tests. */
  async verifyIdToken(token: string): Promise<Result<OAuthSubject>> {
    const parts = token.split(".");
    if (parts.length !== 3) return refused("malformed-token");
    const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
    const header = decodePart(headerPart);
    const claims = decodePart(payloadPart);
    if (!header || !claims || header["alg"] !== "RS256" || typeof header["kid"] !== "string") return refused("malformed-token");

    const key = await this.#key(header["kid"]);
    if (!key) return refused("unknown-key");
    const signed = verifySignature(
      "RSA-SHA256",
      Buffer.from(`${headerPart}.${payloadPart}`),
      createPublicKey({ key, format: "jwk" }),
      Buffer.from(signaturePart, "base64url"),
    );
    if (!signed) return refused("bad-signature");

    const now = Math.floor(this.#o.now() / 1000);
    if (!ISSUERS.includes(String(claims["iss"]))) return refused("wrong-issuer");
    const aud = claims["aud"];
    if (!(aud === this.#o.clientId || (Array.isArray(aud) && aud.includes(this.#o.clientId)))) return refused("wrong-audience");
    if (typeof claims["exp"] !== "number" || claims["exp"] + SKEW_SECONDS < now) return refused("expired");
    if (typeof claims["iat"] === "number" && claims["iat"] - SKEW_SECONDS > now) return refused("not-yet-valid");
    if (typeof claims["sub"] !== "string" || claims["sub"] === "") return refused("no-subject");

    const email = typeof claims["email"] === "string" ? claims["email"].toLowerCase() : undefined;
    // Google sends a boolean; older tokens a string.
    const emailVerified = claims["email_verified"] === true || claims["email_verified"] === "true";
    return ok({ providerId: this.id, subject: claims["sub"], ...(email ? { email } : {}), emailVerified: Boolean(email) && emailVerified });
  }

  /** Google's signing keys, cached for as long as Google says (refetched once for an unknown kid). */
  async #key(kid: string): Promise<Jwk | undefined> {
    const now = this.#o.now();
    const find = () => this.#keys?.keys.find((k) => k.kid === kid);
    if (this.#keys && this.#keys.until > now && find()) return find();
    try {
      const res = await this.#o.fetch(GOOGLE_JWKS_URL);
      const body = (await res.json()) as { keys?: Jwk[] };
      const maxAge = /max-age=(\d+)/.exec(res.headers.get("cache-control") ?? "")?.[1];
      this.#keys = { keys: Array.isArray(body.keys) ? body.keys : [], until: now + Math.min(Number(maxAge ?? 3600), 86400) * 1000 };
    } catch {
      return undefined;
    }
    return find();
  }
}
