// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George
// generated from src/core/network.ts by scripts/vendor-core.mjs — do not edit

// Network identity: the one place that knows testnet-vs-mainnet ids, bech32
// prefixes, Blockfrost hosts and explorer URLs. See docs/ARCHITECTURE.md §3.

                                          
import { ok } from "./result.js";
import { fail } from "./errors.js";

                                                        

export const NETWORKS                     = ["Preview", "Preprod", "Mainnet"];

export function parseNetwork(s        )                  {
  for (const n of NETWORKS) {
    if (n === s) {
      return ok(n);
    }
  }
  return fail(
    "INVALID_REQUEST",
    `unknown network "${s}": expected one of ${NETWORKS.join(", ")}`,
    { allowed: NETWORKS },
  );
}

/** Cardano network id as it appears in the low nibble of an address header. */
export function networkId(n         )        {
  return n === "Mainnet" ? 1 : 0;
}

export function addressPrefix(n         )                       {
  return n === "Mainnet" ? "addr" : "addr_test";
}

export function rewardAddressPrefix(n         )                         {
  return n === "Mainnet" ? "stake" : "stake_test";
}

export function isMainnet(n         )          {
  return n === "Mainnet";
}

export function blockfrostUrl(n         )         {
  return `https://cardano-${n.toLowerCase()}.blockfrost.io/api/v0`;
}

export function explorerTxUrl(n         , txHash        )         {
  switch (n) {
    case "Mainnet":
      return `https://cardanoscan.io/transaction/${txHash}`;
    case "Preprod":
      return `https://preprod.cardanoscan.io/transaction/${txHash}`;
    case "Preview":
      return `https://preview.cardanoscan.io/transaction/${txHash}`;
  }
}
