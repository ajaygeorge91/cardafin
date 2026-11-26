// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// identity: wallet login. A CIP-30 wallet signs a server-issued challenge
// (CIP-8 / COSE_Sign1) and this verifies it. See README.md.

import type { CapabilityModule } from "../types.ts";
import { identityRoutes } from "./routes.ts";

export const identityCapability: CapabilityModule = {
  name: "identity",
  summary: "CIP-8 / COSE_Sign1 verification: the server half of browser wallet login.",
  routes: (ctx) => identityRoutes(ctx),
};
