// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// sessions: signing in — by emailed code, password, Google or wallet
// signature, with an optional authenticator app — and the
// sign-in methods on an account. See README.md.

import type { CapabilityModule } from "../types.ts";
import { SESSIONS_MIGRATIONS } from "./migrations.ts";
import { sessionsRoutes } from "./routes.ts";

export const sessionsCapability: CapabilityModule = {
  name: "sessions",
  summary: "Sign in by email code, password, Google or wallet; an authenticator app as a second step; one account, many sign-in methods.",
  routes: (ctx) => sessionsRoutes(ctx),
  migrations: SESSIONS_MIGRATIONS,
};
