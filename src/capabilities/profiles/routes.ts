// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Profile routes. The whole profile is shown only to the person it belongs
// to, and usernames are checked only by someone choosing one. Anyone may see
// the public side — a username and the display name its owner chose — which
// is what a payer sees anyway.

import { CardafinError } from "../../core/errors.ts";
import type { Result } from "../../core/result.ts";
import type { CapabilityContext, CapabilityRoute } from "../types.ts";
import { ProfileService } from "./service.ts";
import { SqlProfileStore } from "./store.ts";

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw result.error;
  return result.value;
}

function closed(body: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new CardafinError("INVALID_REQUEST", "body must be a JSON object");
  }
  const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
  if (unknown.length > 0) {
    throw new CardafinError("INVALID_REQUEST", `unknown field(s): ${unknown.join(", ")}`, { allowed });
  }
  return body as Record<string, unknown>;
}

export function profilesRoutes(ctx: CapabilityContext): CapabilityRoute[] {
  let service: ProfileService | undefined;
  const profiles = (): ProfileService => {
    if (!service && ctx.db && ctx.accounts) {
      service = new ProfileService({ profiles: new SqlProfileStore(ctx.db), accounts: ctx.accounts, clock: ctx.clock });
    }
    if (!service) {
      throw new CardafinError("NOT_CONFIGURED", "profiles need a database, which this server was started without");
    }
    return service;
  };

  return [
    {
      method: "GET",
      path: "/profiles/me",
      access: "session",
      handler: async ({ session }) => ({ status: 200, body: await profiles().me(session!) }),
    },
    {
      method: "POST",
      path: "/profiles/me",
      access: "session",
      handler: async ({ body, session }) => {
        const b = closed(body, ["displayName"]);
        return { status: 200, body: unwrap(await profiles().setDisplayName(session!, b["displayName"])) };
      },
    },
    {
      method: "GET",
      path: "/profiles/public",
      access: "public",
      handler: async ({ query }) => {
        const username = query.get("username");
        if (!username) throw new CardafinError("INVALID_REQUEST", "pass ?username=", { field: "username" });
        const found = await profiles().publicProfile(username);
        if (!found) return { status: 404, body: { error: { code: "NOT_FOUND", message: "no one has that username" } } };
        return { status: 200, body: found };
      },
    },
    {
      method: "GET",
      path: "/profiles/username/check",
      access: "session",
      handler: async ({ query }) => {
        const username = query.get("username");
        if (username === null) {
          throw new CardafinError("INVALID_REQUEST", "pass ?username=", { field: "username" });
        }
        return { status: 200, body: await profiles().check(username) };
      },
    },
    {
      method: "POST",
      path: "/profiles/username",
      access: "session",
      handler: async ({ body, session }) => {
        const b = closed(body, ["username"]);
        if (typeof b["username"] !== "string") {
          throw new CardafinError("INVALID_REQUEST", "username must be a string", { field: "username" });
        }
        return { status: 200, body: unwrap(await profiles().claimUsername(session!, b["username"])) };
      },
    },
    {
      method: "POST",
      path: "/profiles/username/change",
      access: "session",
      handler: async ({ body, session }) => {
        const b = closed(body, ["username"]);
        if (typeof b["username"] !== "string") {
          throw new CardafinError("INVALID_REQUEST", "username must be a string", { field: "username" });
        }
        return { status: 200, body: unwrap(await profiles().changeUsername(session!, b["username"])) };
      },
    },
  ];
}
