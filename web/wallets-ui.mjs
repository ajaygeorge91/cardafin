// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Words and small pictures for wallets, shared by the profile, the wallet
// page and the tracked-addresses page: kinds of wallet, where an account
// came from, what it can do.

import { colorFor, el } from './holdings.mjs';

/** The preset kinds of wallet, and "your own label". */
export const KINDS = {
  phone: { name: 'Phone' },
  browser: { name: 'Browser' },
  hardware: { name: 'Hardware' },
  watch: { name: 'Watch-only' },
  custom: { name: 'Your own label' },
};

/** The name to show for a wallet's kind: the preset's, or the person's own label. */
export function kindName(wallet) {
  if (!wallet.kind) return null;
  return wallet.kind === 'custom' ? wallet.kindLabel ?? KINDS.custom.name : KINDS[wallet.kind]?.name ?? null;
}

/** The square mark for a wallet: its name's first letter. */
export function walletBadge(wallet, className = 'ic') {
  const badge = el('span', { className, title: kindName(wallet) ?? '', textContent: String(wallet.name ?? '?').charAt(0).toUpperCase() });
  badge.style.setProperty('--c', colorFor(wallet.name));
  return badge;
}

/**
 * Why these accounts are together, in a few words — always a fact cardafin
 * saw (one wallet shared them), never a guess that they share a phrase.
 */
export function provenanceText(wallet) {
  const p = wallet.provenance;
  if (!p) return '';
  if (p.sources.length === 1 && p.sources[0] === 'paste') return 'pasted account key';
  if (p.sourceWallets.length === 1) {
    const many = wallet.stakeAccounts.length + (wallet.available?.length ?? 0) > 1;
    return p.sources.includes('connect') ? `${many ? 'shared together' : 'shared'} by ${p.sourceWallets[0]}` : `linked with ${p.sourceWallets[0]}`;
  }
  return 'linked wallet';
}

export function accountName(a) {
  return a.accountIndex === null ? 'Stake account' : `Account ${a.accountIndex}`;
}

/** Proven yours (its stake key signed: counted, signs you in), or only watched. */
export function accessTag(a) {
  return a.linked
    ? el('span', { className: 'tag green', title: 'Its stake key signed: counted, and it signs you in', textContent: 'Proven yours' })
    : el('span', { className: 'tag', title: 'Not proven yours: not counted, cannot sign you in', textContent: 'Watch-only' });
}

/** Where an account key came from, for the key details. */
export function sourceText(a) {
  if (!a.hasAccountKey) return a.linked ? 'linked by signature · no account key' : '—';
  if (a.source === 'paste') return 'pasted by you';
  return a.sourceWallet ? `shared on connect · ${a.sourceWallet}` : 'shared on connect';
}
