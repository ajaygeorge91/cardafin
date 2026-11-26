// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Ed25519 verification lives in core now (the test network checks
// transaction witnesses with it too); identity keeps this name for it.

export { verifyEd25519 } from "../../core/ed25519.ts";
