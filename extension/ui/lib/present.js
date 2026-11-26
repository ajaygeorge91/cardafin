// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// How the popup and the approve window put things into words. Pure: no DOM,
// no chrome.*, so node --test covers it.

export const NETWORKS = [
  { id: 'preview', label: 'Preview', test: true },
  { id: 'preprod', label: 'Preprod', test: true },
  { id: 'dev', label: 'Dev console', test: true },
  { id: 'mainnet', label: 'Mainnet', test: false },
];

export const networkLabel = (id) => NETWORKS.find((n) => n.id === id)?.label ?? String(id ?? '');
export const isTestNetwork = (id) => id !== 'mainnet';

/**
 * What the To field holds.
 * @returns {'empty'|'address'|'username'|'email'|'handle'|'unknown'}
 */
export function recipientKind(text) {
  const t = String(text ?? '').trim();
  if (!t) return 'empty';
  if (/^@[a-z0-9_][a-z0-9_.-]{0,31}$/i.test(t)) return 'username';
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) return 'email';
  if (/^\$[a-z0-9_.-]+$/i.test(t)) return 'handle';
  if (/^(addr|addr_test)1[02-9ac-hj-np-z]{20,}$/.test(t)) return 'address';
  if (/^(Ae2|DdzFF)[1-9A-HJ-NP-Za-km-z]{20,}$/.test(t)) return 'address'; // Byron
  return 'unknown';
}

/** A bech32 address that belongs to the other kind of network, or null if it fits. */
export function addressNetworkMismatch(text, network) {
  const t = String(text ?? '').trim();
  if (t.startsWith('addr_test1') && network === 'mainnet') return 'This is a test-network address; you are on Mainnet.';
  if (/^addr1/.test(t) && network !== 'mainnet') return 'This is a Mainnet address; you are on a test network.';
  return null;
}

/** 'https://plotmap.com' -> 'plotmap.com'; anything that is not https keeps its scheme, so http shows plainly. */
export function originLabel(origin) {
  try {
    const u = new URL(origin);
    return u.protocol === 'https:' ? u.host : `${u.protocol}//${u.host}`;
  } catch {
    return String(origin ?? '');
  }
}

/** The line under an activity row's title. */
export function activityTitle({ kind, counterparty }) {
  const who = counterparty ? String(counterparty) : '';
  switch (kind) {
    case 'sent': return who ? `Sent to ${who}` : 'Sent';
    case 'received': return who ? `Received from ${who}` : 'Received';
    case 'self': return 'Moved between your addresses';
    case 'stake': return who || 'Staking';
    case 'mint': return who || 'Minted';
    case 'contract': return who ? `Contract · ${who}` : 'Contract';
    default: return who || 'Transaction';
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');

/** 'Today, 10:42' · 'Yesterday' · 'Nov 21' · 'Nov 21, 2025' — in the given time zone offset (minutes, as Date#getTimezoneOffset). */
export function when(at, now = Date.now(), tzOffset = new Date(at).getTimezoneOffset()) {
  const local = (t) => new Date(t - tzOffset * 60e3);
  const a = local(at);
  const n = local(now);
  const day = (d) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const days = Math.round((day(n) - day(a)) / 86400e3);
  if (days === 0) return `Today, ${pad(a.getUTCHours())}:${pad(a.getUTCMinutes())}`;
  if (days === 1) return 'Yesterday';
  const md = `${MONTHS[a.getUTCMonth()]} ${a.getUTCDate()}`;
  return a.getUTCFullYear() === n.getUTCFullYear() ? md : `${md}, ${a.getUTCFullYear()}`;
}

/** Where 'View in explorer' goes. */
export function explorerTxUrl(network, hash, devServer = 'http://localhost:8787') {
  const h = encodeURIComponent(hash);
  switch (network) {
    case 'mainnet': return `https://cardanoscan.io/transaction/${h}`;
    case 'preprod': return `https://preprod.cardanoscan.io/transaction/${h}`;
    case 'preview': return `https://preview.cardanoscan.io/transaction/${h}`;
    case 'dev': return `${String(devServer).replace(/\/+$/, '')}/explorer?tx=${h}`;
    default: return null;
  }
}

/** An asset's round mark: ₳ for ADA, else its first letter. */
export const assetMark = (a) => (a.unit === 'lovelace' ? '₳' : (a.ticker || a.name || '?').trim().charAt(0).toUpperCase() || '?');

/** '8d6d10…88f3' */
export const shortId = (s, head = 6, tail = 4) => (s && s.length > head + tail + 1 ? `${s.slice(0, head)}…${s.slice(-tail)}` : s ?? '');

/** The text a notification count says: '1 new', '3 new', or '' when none. */
export const notificationText = (n) => (n > 0 ? `${n} new` : '');

/** Whether a hex string decodes as printable UTF-8; returns the text or null. */
export function hexToText(hex) {
  const h = String(hex ?? '');
  if (!/^([0-9a-f]{2})*$/i.test(h)) return null;
  const bytes = new Uint8Array(h.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    // eslint-disable-next-line no-control-regex
    return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text) ? null : text;
  } catch {
    return null;
  }
}
