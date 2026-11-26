// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Choose the provider for a network. Every provider has the same shape:
//
//   network, networkId
//   tip()                         -> { slot, epoch, time (ms), block }
//   params()                      -> core ProtocolParams + keyDeposit, poolDeposit (numbers)
//   utxos(addresses)              -> Utxo[]  (core shape, bigint assets)
//   accountAddresses(stake)       -> string[]
//   account(stake)                -> { registered, poolId, rewards, controlled, drep, deposit }  (bigints)
//   txs(addresses, { before, limit }) -> TxSummary[], newest first; before = a time in ms
//        TxSummary = { hash, at, block, inputs: [{ address, assets }], outputs: [...], fee,
//                      certs: [{ type: 'registration'|'deregistration'|'delegation'|'vote'|'other', stakeAddress, poolId }],
//                      withdrawals: [{ rewardAddress, amount }], mint: Assets }
//   assets(units)                 -> { [unit]: { name, ticker, decimals, image, isNft, description } }
//   pools({ query })              -> Pool[] (message API shape, amounts as strings)
//   submit(cborHex)               -> tx hash
//
// Errors are ProviderError { code: 'NETWORK' } (could not reach, timed out,
// bad answer) or { code: 'INVALID' } (the network refused a transaction).

import { createDevProvider, DEFAULT_DEV_SERVER } from './dev.js';
import { createKoiosProvider, KOIOS_URLS } from './koios.js';

export { ProviderError } from './http.js';
export { DEFAULT_DEV_SERVER, KOIOS_URLS };

export const NETWORKS = ['preview', 'preprod', 'mainnet', 'dev'];

/**
 * @param {{ network: 'preview'|'preprod'|'mainnet'|'dev', fetch?: typeof fetch, devServer?: string,
 *           koiosBase?: string, timeoutMs?: number, retryDelayMs?: number, sleep?: (ms: number) => Promise<void> }} opts
 */
export function createProvider({ network, fetch = globalThis.fetch, devServer = DEFAULT_DEV_SERVER, koiosBase, ...http }) {
  if (network === 'dev') return createDevProvider({ server: devServer, fetch, ...http });
  if (!KOIOS_URLS[network]) throw new Error(`unknown network ${network}`);
  return createKoiosProvider({ network, fetch, ...(koiosBase ? { base: koiosBase } : {}), ...http });
}
