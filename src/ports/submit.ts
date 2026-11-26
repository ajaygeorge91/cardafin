// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Putting a signed transaction on chain. The test network checks and
// applies it in memory; a real-network adapter hands it to a node or an
// API (Blockfrost's /tx/submit).

import type { Result } from "../core/result.ts";

export interface TxSubmitter {
  /** The whole signed transaction, CBOR. Resolves with its id once accepted, or why it was refused. */
  submitTx(tx: Uint8Array): Promise<Result<{ txHash: string }>>;
  /** The chain's current slot (one a second), for a transaction's time limit and a policy's lock. */
  currentSlot(): Promise<number>;
}
