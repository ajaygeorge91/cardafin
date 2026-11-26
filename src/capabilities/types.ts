// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What the router knows about a capability.
//
// A capability declares its routes in its own folder and `registry.ts` lists
// it in one line, so adding one never means editing a shared table.
// `registry.test.ts` enforces the rule that makes that safe: a capability's
// paths all live under /<its own name>.

import type { Network } from "../core/network.ts";
import type { ChallengeStore } from "../ports/challenges.ts";
import type { Clock } from "../ports/clock.ts";
import type { Migration, SqlDatabase } from "../ports/database.ts";
import type { IdentityVerifier } from "../ports/identity.ts";
import type { Logger } from "../ports/logger.ts";
import type { Mailer } from "../ports/mailer.ts";
import type { AccountLinkStore, Session, SessionAuthenticator, SessionStore } from "../ports/sessions.ts";
import type { AccountReader } from "../ports/accounts.ts";
import type { AssetInfoReader } from "../ports/asset-info.ts";
import type { StakeDelegator, StakeReader } from "../ports/stake.ts";
import type { TxSubmitter } from "../ports/submit.ts";
import type { PeopleDirectory } from "../ports/people.ts";
import type { ChainExplorer } from "../ports/explorer.ts";
import type { AccountFunds } from "../ports/funds.ts";

/** What a module reads from the chain. The test network, or a real-network adapter. */
export type ChainPorts = {
  readonly accounts: AccountReader;
  readonly stake: StakeReader;
  readonly assets: AssetInfoReader;
  /** Only where a delegation can be applied directly: the test network. */
  readonly delegator?: StakeDelegator;
  /** Where signed transactions go. Without it, nothing can be sent. */
  readonly submitter?: TxSubmitter;
  /** The chain as an explorer reads it. Without it, /v1/explorer answers 503. */
  readonly explorer?: ChainExplorer;
};

/**
 * Ports only — never an adapter, never `process.env`. The optional ones are
 * there when the composition root wired them (the dev console and the
 * server do; a bare router in a test may not). A route that needs one that
 * is missing answers 503 NOT_CONFIGURED rather than failing to build.
 */
export type CapabilityContext = {
  readonly network: Network;
  readonly log: Logger;
  readonly clock: Clock;
  readonly db?: SqlDatabase;
  readonly mailer?: Mailer;
  /** Shared by identity (which issues challenges) and sessions (which verifies them). */
  readonly challenges?: ChallengeStore;
  readonly identity?: IdentityVerifier;
  readonly accounts?: AccountLinkStore;
  readonly sessions?: SessionStore & SessionAuthenticator;
  readonly chain?: ChainPorts;
  /** Who has which username: for finding a person to pay. */
  readonly people?: PeopleDirectory;
  /** What one of a person's accounts can spend: for minting from it. */
  readonly funds?: AccountFunds;
};

/** The session cookie's name. Set by the sessions module, read by the router. */
export const SESSION_COOKIE = "cardafin_session";

/** Every session token starts with this, so a bearer session token is never mistaken for an API key. */
export const SESSION_TOKEN_PREFIX = "cfs_";

/** Who may call a route. */
export type RouteAccess =
  /** Machine clients holding a CARDAFIN_API_KEYS bearer key. The default. */
  | "api-key"
  /** Anyone: a browser before sign-in, an app. The session is passed if there is one. */
  | "public"
  /** Signed in: a session cookie (web) or an `Authorization: Bearer cfs_…` token (app). */
  | "session";

/** No `IncomingMessage`: auth, headers and body limits stay with the router. */
export type CapabilityInput = {
  /** Parsed JSON body; `{}` for a GET or an empty body. */
  readonly body: unknown;
  readonly query: URLSearchParams;
  /** The signed-in session, when there is one. Always present on "session" routes. */
  readonly session?: Session;
  /** For rate limits and audit. */
  readonly client: { readonly ip: string; readonly userAgent: string };
};

export type SetCookie = {
  readonly name: string;
  /** "" with maxAgeSeconds 0 clears it. */
  readonly value: string;
  readonly maxAgeSeconds: number;
};

export type CapabilityResult = {
  readonly status: number;
  readonly body: unknown;
  /** Always HttpOnly, SameSite=Lax, Path=/; Secure when the router is told so. */
  readonly cookies?: readonly SetCookie[];
};

export type CapabilityRoute = {
  readonly method: "GET" | "POST";
  /** Under `/v1`, and must start with `/<capability name>`. */
  readonly path: string;
  readonly access?: RouteAccess;
  readonly handler: (input: CapabilityInput) => Promise<CapabilityResult> | CapabilityResult;
};

export type CapabilityModule = {
  /** Must equal the folder name under `src/capabilities/`. */
  readonly name: string;
  readonly summary: string;
  readonly routes: (ctx: CapabilityContext) => readonly CapabilityRoute[];
  /** Tables this module owns. Ids start with "<name>/". Applied in registry order. */
  readonly migrations?: readonly Migration[];
};
