// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// env → typed Config. Pure: `loadConfig` takes the environment as a plain
// object argument and this module never reaches for the real one, which is
// what makes every rule below testable (and is asserted by config.test.ts).
// See docs/ARCHITECTURE.md §6.

import { CardafinError } from "./core/errors.ts";
import { fail } from "./core/errors.ts";
import type { Network } from "./core/network.ts";
import { blockfrostUrl, isMainnet, parseNetwork } from "./core/network.ts";
import type { Result } from "./core/result.ts";
import { ok } from "./core/result.ts";

export type Config = {
  network: Network;
  blockfrostProjectId: string;
  /** Derived from the network, never configured: they must not disagree. */
  blockfrostUrl: string;
  mnemonic: string;
  mainnetConfirmed: boolean;
  httpPort: number;
  apiKeys: string[];
  /**
   * Profiles and sign-in: a Postgres database and an SMTP mailer. All three
   * settings or none — without them those routes answer 503.
   */
  profiles?: { databaseUrl: string; smtpUrl: string; mailFrom: string };
  /** Session cookies marked Secure. On unless CARDAFIN_COOKIE_SECURE=false (plain-http testing only). */
  secureCookies: boolean;
  /**
   * "Continue with Google": an OAuth client from the Google Cloud console.
   * All three settings or none — without them the Google routes say it is
   * not configured and the pages show it switched off.
   */
  google?: { clientId: string; clientSecret: string; redirectUrl: string };
};

/** The exact string `CARDAFIN_MAINNET_CONFIRM` must hold to touch Mainnet. */
export const MAINNET_CONFIRM_TOKEN = "I_UNDERSTAND_REAL_FUNDS";

/** The value shipped in `.env.example`; a copied-but-unedited file. */
export const PLACEHOLDER_PROJECT_ID = "YOUR_BLOCKFROST_KEY_HERE";

export const DEFAULT_NETWORK: Network = "Preview";
export const DEFAULT_HTTP_PORT = 8787;
export const MAX_PORT = 65535;

/** BIP-39 phrase lengths. Word *validity* is the KeyPort's business. */
export const MNEMONIC_WORD_COUNTS: readonly number[] = [12, 15, 18, 21, 24];

/**
 * Shell quoting survives `--env-file`: `CARDAFIN_MNEMONIC="abandon … art"`
 * can arrive with the quotes attached. Strip one matching pair.
 */
function stripQuotes(s: string): string {
  if (s.length >= 2) {
    const first = s[0];
    const last = s[s.length - 1];
    if ((first === '"' || first === "'") && first === last) {
      return s.slice(1, -1);
    }
  }
  return s;
}

function countWords(s: string): number {
  return s.split(/\s+/).filter((w) => w !== "").length;
}

export function loadConfig(env: Record<string, string | undefined>): Result<Config> {
  const networkRaw = (env.CARDAFIN_NETWORK ?? "").trim();
  const network = networkRaw === "" ? ok(DEFAULT_NETWORK) : parseNetwork(networkRaw);
  if (!network.ok) {
    return network;
  }

  const projectId = stripQuotes((env.BLOCKFROST_PROJECT_ID ?? "").trim());
  if (projectId === "") {
    return fail(
      "INVALID_REQUEST",
      "BLOCKFROST_PROJECT_ID is required and must not be empty",
      { variable: "BLOCKFROST_PROJECT_ID" },
    );
  }
  if (projectId === PLACEHOLDER_PROJECT_ID) {
    return fail(
      "INVALID_REQUEST",
      `BLOCKFROST_PROJECT_ID is still the placeholder "${PLACEHOLDER_PROJECT_ID}" from .env.example: create a project at blockfrost.io for ${network.value} and paste its id`,
      { variable: "BLOCKFROST_PROJECT_ID" },
    );
  }

  const mnemonic = stripQuotes((env.CARDAFIN_MNEMONIC ?? "").trim()).trim();
  if (mnemonic === "") {
    return fail("INVALID_REQUEST", "CARDAFIN_MNEMONIC is required and must not be empty", {
      variable: "CARDAFIN_MNEMONIC",
    });
  }
  const words = countWords(mnemonic);
  if (!MNEMONIC_WORD_COUNTS.includes(words)) {
    return fail(
      "INVALID_REQUEST",
      `CARDAFIN_MNEMONIC must be ${MNEMONIC_WORD_COUNTS.join(", ")} words, got ${words}`,
      { variable: "CARDAFIN_MNEMONIC", words },
    );
  }

  const mainnetConfirmed =
    (env.CARDAFIN_MAINNET_CONFIRM ?? "").trim() === MAINNET_CONFIRM_TOKEN;
  if (isMainnet(network.value) && !mainnetConfirmed) {
    return fail(
      "MAINNET_NOT_CONFIRMED",
      `CARDAFIN_NETWORK=Mainnet moves real funds: set CARDAFIN_MAINNET_CONFIRM=${MAINNET_CONFIRM_TOKEN} to proceed`,
      { variable: "CARDAFIN_MAINNET_CONFIRM" },
    );
  }

  const portRaw = (env.CARDAFIN_HTTP_PORT ?? "").trim();
  let httpPort = DEFAULT_HTTP_PORT;
  if (portRaw !== "") {
    // Plain digits only. parseInt would read "80abc" as 80, and Number would
    // accept "1e4" and "0x50" — a port typo should be an error, not a guess.
    const parsed = /^\d+$/.test(portRaw) ? Number(portRaw) : Number.NaN;
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_PORT) {
      return fail(
        "INVALID_REQUEST",
        `CARDAFIN_HTTP_PORT must be a whole number between 1 and ${MAX_PORT}, got "${portRaw}"`,
        { variable: "CARDAFIN_HTTP_PORT" },
      );
    }
    httpPort = parsed;
  }

  const profileVars = {
    DATABASE_URL: stripQuotes((env.DATABASE_URL ?? "").trim()),
    SMTP_URL: stripQuotes((env.SMTP_URL ?? "").trim()),
    MAIL_FROM: stripQuotes((env.MAIL_FROM ?? "").trim()),
  };
  const missing = Object.entries(profileVars).filter(([, v]) => v === "").map(([k]) => k);
  if (missing.length > 0 && missing.length < 3) {
    return fail(
      "INVALID_REQUEST",
      `profiles and sign-in need DATABASE_URL, SMTP_URL and MAIL_FROM together; missing ${missing.join(", ")}`,
      { variables: missing },
    );
  }
  if (missing.length === 0 && !/^postgres(ql)?:\/\//.test(profileVars.DATABASE_URL)) {
    return fail("INVALID_REQUEST", "DATABASE_URL must be a postgres:// or postgresql:// URL", { variable: "DATABASE_URL" });
  }
  if (missing.length === 0 && !/^smtps?:\/\//.test(profileVars.SMTP_URL)) {
    return fail("INVALID_REQUEST", "SMTP_URL must be an smtp:// or smtps:// URL", { variable: "SMTP_URL" });
  }

  const cookieSecureRaw = (env.CARDAFIN_COOKIE_SECURE ?? "").trim().toLowerCase();
  if (cookieSecureRaw !== "" && cookieSecureRaw !== "true" && cookieSecureRaw !== "false") {
    return fail("INVALID_REQUEST", "CARDAFIN_COOKIE_SECURE must be true or false", { variable: "CARDAFIN_COOKIE_SECURE" });
  }

  const googleVars = {
    GOOGLE_CLIENT_ID: stripQuotes((env.GOOGLE_CLIENT_ID ?? "").trim()),
    GOOGLE_CLIENT_SECRET: stripQuotes((env.GOOGLE_CLIENT_SECRET ?? "").trim()),
    GOOGLE_REDIRECT_URL: stripQuotes((env.GOOGLE_REDIRECT_URL ?? "").trim()),
  };
  const googleMissing = Object.entries(googleVars).filter(([, v]) => v === "").map(([k]) => k);
  if (googleMissing.length > 0 && googleMissing.length < 3) {
    return fail(
      "INVALID_REQUEST",
      `Google sign-in needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URL together; missing ${googleMissing.join(", ")}`,
      { variables: googleMissing },
    );
  }
  if (googleMissing.length === 0) {
    let redirect: URL | undefined;
    try {
      redirect = new URL(googleVars.GOOGLE_REDIRECT_URL);
    } catch {
      redirect = undefined;
    }
    const local = redirect?.hostname === "localhost" || redirect?.hostname === "127.0.0.1";
    if (!redirect || !(redirect.protocol === "https:" || (redirect.protocol === "http:" && local)) || redirect.pathname !== "/v1/sessions/google/callback") {
      return fail(
        "INVALID_REQUEST",
        "GOOGLE_REDIRECT_URL must be https://<your host>/v1/sessions/google/callback (http only for localhost)",
        { variable: "GOOGLE_REDIRECT_URL" },
      );
    }
  }

  const apiKeys = (env.CARDAFIN_API_KEYS ?? "")
    .split(",")
    .map((k) => k.trim())
    .filter((k) => k !== "");

  return ok({
    network: network.value,
    blockfrostProjectId: projectId,
    blockfrostUrl: blockfrostUrl(network.value),
    mnemonic,
    mainnetConfirmed,
    httpPort,
    apiKeys,
    ...(missing.length === 0
      ? { profiles: { databaseUrl: profileVars.DATABASE_URL, smtpUrl: profileVars.SMTP_URL, mailFrom: profileVars.MAIL_FROM } }
      : {}),
    secureCookies: cookieSecureRaw !== "false",
    ...(googleMissing.length === 0
      ? { google: { clientId: googleVars.GOOGLE_CLIENT_ID, clientSecret: googleVars.GOOGLE_CLIENT_SECRET, redirectUrl: googleVars.GOOGLE_REDIRECT_URL } }
      : {}),
  });
}

/** Everything the logger must scrub. Order is irrelevant; duplicates are not. */
export function secretsOf(config: Config): string[] {
  // The database and SMTP URLs can carry passwords.
  return [config.mnemonic, config.blockfrostProjectId, config.profiles?.databaseUrl ?? "", config.profiles?.smtpUrl ?? "", config.google?.clientSecret ?? ""].filter(
    (s) => typeof s === "string" && s !== "",
  );
}

/**
 * The last gate before anything is submitted. `loadConfig` already refuses an
 * unconfirmed Mainnet, so this only fires for a Config built in code — but
 * every write path calls it anyway, because "real funds" deserves two checks.
 */
export function assertMainnetAllowed(config: Config): void {
  if (isMainnet(config.network) && !config.mainnetConfirmed) {
    throw new CardafinError(
      "MAINNET_NOT_CONFIRMED",
      `refusing to act on Mainnet without CARDAFIN_MAINNET_CONFIRM=${MAINNET_CONFIRM_TOKEN}`,
      { network: config.network },
    );
  }
}
