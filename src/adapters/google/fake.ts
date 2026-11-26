// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A stand-in for Google, for the dev console and the tests: its "consent
// screen" is a dev-only page where you type an email and press Continue.
// It keeps the parts of the real flow that matter — the state round trip
// and PKCE — so the checks behind them are exercised: a code is bound to
// its redirect URI and to the S256 challenge it was issued for, and works
// once. Never wired into the production server.

import { createHash, randomBytes } from "node:crypto";

import { fail } from "../../core/errors.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import type { AuthorizeRequest, OAuthProvider, OAuthSubject } from "../../ports/oauth.ts";

/** Where the dev console serves the fake consent screen. */
export const FAKE_GOOGLE_PATH = "/dev/google";

type Issued = { subject: OAuthSubject; redirectUri: string; codeChallenge: string };

export class FakeGoogle implements OAuthProvider {
  readonly id = "google";
  readonly #codes = new Map<string, Issued>();
  readonly #base: string;

  /** `base`: the origin the consent page is served from ("" for same-origin). */
  constructor(base = "") {
    this.#base = base;
  }

  authorizeUrl(req: AuthorizeRequest): string {
    const q = new URLSearchParams({
      state: req.state,
      redirect_uri: req.redirectUri,
      code_challenge: req.codeChallenge,
      code_challenge_method: "S256",
      scope: (req.scopes ?? []).join(" "),
    });
    return `${this.#base}${FAKE_GOOGLE_PATH}?${q.toString()}`;
  }

  /** The same Google account for the same email, every time. */
  static subjectFor(email: string): string {
    return `dev-${createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 20)}`;
  }

  /**
   * The person pressed Continue as `email`: issue a code and say where the
   * browser goes next (the redirect URI, with code and state).
   */
  consent(input: { email: string; state: string; redirectUri: string; codeChallenge: string; emailVerified?: boolean }): string {
    const email = input.email.trim().toLowerCase();
    const code = randomBytes(18).toString("base64url");
    this.#codes.set(code, {
      subject: { providerId: this.id, subject: FakeGoogle.subjectFor(email), email, emailVerified: input.emailVerified ?? true },
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
    });
    const back = new URL(input.redirectUri, "http://placeholder.invalid");
    back.searchParams.set("code", code);
    back.searchParams.set("state", input.state);
    return input.redirectUri.startsWith("http") ? back.toString() : `${back.pathname}${back.search}`;
  }

  async exchangeCode(code: string, redirectUri: string, codeVerifier: string): Promise<Result<OAuthSubject>> {
    const issued = this.#codes.get(code);
    this.#codes.delete(code);
    if (!issued) return fail("INVALID_REQUEST", "Google did not accept that sign-in; start again", { reason: "bad-code" });
    if (issued.redirectUri !== redirectUri) {
      return fail("INVALID_REQUEST", "Google did not accept that sign-in; start again", { reason: "redirect-mismatch" });
    }
    if (createHash("sha256").update(codeVerifier).digest("base64url") !== issued.codeChallenge) {
      return fail("INVALID_REQUEST", "Google did not accept that sign-in; start again", { reason: "pkce-mismatch" });
    }
    return ok(issued.subject);
  }
}
