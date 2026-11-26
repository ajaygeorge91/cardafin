// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// profiles: the person behind an account — username and display name — and
// the profile page's view of it. See README.md.

import type { CapabilityModule } from "../types.ts";
import { PROFILES_MIGRATIONS } from "./migrations.ts";
import { profilesRoutes } from "./routes.ts";

export const profilesCapability: CapabilityModule = {
  name: "profiles",
  summary: "The person behind an account: a username, a display name, and the profile page's view.",
  routes: (ctx) => profilesRoutes(ctx),
  migrations: PROFILES_MIGRATIONS,
};
