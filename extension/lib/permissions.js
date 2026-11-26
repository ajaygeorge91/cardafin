// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Which sites may use the CIP-30 API: state.sites, keyed by origin, each with
// the networks the person approved it for and the account it sees. A site is
// connected only on a network it was approved for, and only while its wallet
// still exists.

/** A web origin as the background sees it (scheme://host[:port]); undefined if it is not one. */
export function normaliseOrigin(origin) {
  try {
    const url = new URL(String(origin));
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

/** The site record, if `origin` is connected on `network` to a wallet that still exists. */
export function connection(state, origin, network) {
  const site = state.sites?.[origin];
  if (!site || !site.networks?.includes(network)) return undefined;
  const wallet = state.vault?.wallets?.find((w) => w.id === site.walletId);
  if (!wallet) return undefined;
  if (wallet.kind === 'hd' && !wallet.accounts?.some((a) => a.index === site.account)) return undefined;
  return site;
}

export const isConnected = (state, origin, network) => connection(state, origin, network) !== undefined;

/** Connect (or extend to another network); the site sees `walletId`/`account`. Mutates `state`. */
export function connect(state, origin, network, walletId, account, now) {
  const prev = state.sites[origin];
  const sameAccount = prev && prev.walletId === walletId && prev.account === account;
  state.sites[origin] = {
    networks: sameAccount ? [...new Set([...prev.networks, network])] : [network],
    walletId,
    account,
    connectedAt: sameAccount ? prev.connectedAt : now,
  };
  return state;
}

export function revoke(state, origin) {
  delete state.sites[origin];
  return state;
}

/** Drop every site of a wallet (or of one of its accounts). */
export function revokeWallet(state, walletId, account) {
  for (const [origin, site] of Object.entries(state.sites)) {
    if (site.walletId === walletId && (account === undefined || site.account === account)) delete state.sites[origin];
  }
  return state;
}

/** For sites.list: the account as a name a person reads. */
export function list(state) {
  return Object.entries(state.sites ?? {}).map(([origin, site]) => {
    const wallet = state.vault?.wallets?.find((w) => w.id === site.walletId);
    const account = wallet?.kind === 'hd' ? wallet.accounts.find((a) => a.index === site.account) : null;
    const name = wallet ? (account ? `${wallet.name} · ${account.name}` : wallet.name) : 'Removed wallet';
    return { origin, networks: [...site.networks], account: { walletId: site.walletId, index: site.account, name }, connectedAt: site.connectedAt };
  });
}
