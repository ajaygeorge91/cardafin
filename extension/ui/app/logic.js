// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The full view's pure logic: routes, amounts, explorer links, dates. No DOM, no
// chrome.*, so extension/test/app-logic.test.mjs runs it under node --test.

export const PAGES = ['portfolio', 'activity', 'nfts', 'staking', 'address-book', 'sites', 'settings', 'wallets', 'send', 'receive'];

export const NAV = [
  ['portfolio', 'Portfolio'],
  ['activity', 'Activity'],
  ['nfts', 'NFTs'],
  ['staking', 'Staking'],
  ['address-book', 'Address book'],
  ['sites', 'Connected sites'],
  ['settings', 'Settings'],
  ['wallets', 'Wallets'],
];

/**
 * '#/nfts/abc?x=1' -> { page: 'nfts', arg: 'abc', query: { x: '1' } }.
 * Unknown or empty hashes go to the portfolio.
 */
export function parseRoute(hash) {
  const raw = String(hash ?? '').replace(/^#\/?/, '');
  const [path, qs = ''] = raw.split('?');
  const [page, ...rest] = path.split('/').filter(Boolean);
  const query = Object.fromEntries(new URLSearchParams(qs));
  if (!PAGES.includes(page)) return { page: 'portfolio', arg: null, query: {} };
  return { page, arg: rest.length ? decodeURIComponent(rest.join('/')) : null, query };
}

/** The hash for a route: routeHash('send', null, { unit }) -> '#/send?unit=…'. */
export function routeHash(page, arg = null, query = {}) {
  const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();
  return `#/${page}${arg ? `/${encodeURIComponent(arg)}` : ''}${qs ? `?${qs}` : ''}`;
}

/**
 * A typed amount -> base units as a string of digits.
 * parseAmount('12.5', 6) -> { ok: true, value: '12500000' }
 * Accepts thousands separators; refuses negatives, zero, and more fraction digits than the asset has.
 */
export function parseAmount(text, decimals = 0) {
  const s = String(text ?? '').trim().replace(/[,_\s]/g, '');
  if (!s) return { ok: false, error: 'Enter an amount.' };
  if (!/^\d*\.?\d*$/.test(s) || s === '.') return { ok: false, error: 'That is not a number.' };
  const [whole = '', frac = ''] = s.split('.');
  if (frac.length > decimals) {
    return { ok: false, error: decimals ? `At most ${decimals} digits after the point.` : 'This asset has no fractions.' };
  }
  const digits = ((whole || '0') + frac.padEnd(decimals, '0')).replace(/^0+(?=\d)/, '');
  if (BigInt(digits) === 0n) return { ok: false, error: 'Enter more than zero.' };
  return { ok: true, value: digits };
}

/** Base units -> the plain text an amount field shows ('12500000', 6 -> '12.5'). */
export function plainAmount(quantity, decimals = 0) {
  const q = BigInt(quantity);
  if (!decimals) return q.toString();
  const base = 10n ** BigInt(decimals);
  const frac = (q % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return `${q / base}${frac ? `.${frac}` : ''}`;
}

/** Where a transaction can be looked at, per network. */
export function explorerTxUrl(network, hash, devServer = 'http://localhost:8787') {
  const h = encodeURIComponent(hash);
  switch (network) {
    case 'dev': return `${String(devServer).replace(/\/+$/, '')}/explorer/tx/${h}`;
    case 'preview': return `https://preview.cexplorer.io/tx/${h}`;
    case 'preprod': return `https://preprod.cexplorer.io/tx/${h}`;
    case 'mainnet': return `https://cexplorer.io/tx/${h}`;
    default: return null;
  }
}

export const NETWORK_NAMES = { preview: 'Preview', preprod: 'Preprod', dev: 'Dev console', mainnet: 'Mainnet' };
export const isTestNetwork = (network) => network !== 'mainnet';

/** The cardafin site's Mint page, or null when the wallet is not linked. */
export function mintUrl(cardafin) {
  if (!cardafin?.linked || !cardafin.server) return null;
  return `${String(cardafin.server).replace(/\/+$/, '')}/tokens`;
}

/** 'dc6a0d…2465' */
export const shortPolicy = (id) => (id && id.length > 12 ? `${id.slice(0, 6)}…${id.slice(-4)}` : id || '');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayStart = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/** 'Today, 10:42' · 'Yesterday, 09:01' · 'Nov 23' · 'Nov 23, 2025' (local time). */
export function whenText(at, now = Date.now()) {
  const d = new Date(at);
  const days = Math.round((dayStart(now) - dayStart(at)) / 86400e3);
  if (days === 0) return `Today, ${hhmm(d)}`;
  if (days === 1) return `Yesterday, ${hhmm(d)}`;
  const md = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return d.getFullYear() === new Date(now).getFullYear() ? md : `${md}, ${d.getFullYear()}`;
}

/** A future moment as 'in 2 days' · 'in 5 hours' · 'in 12 minutes' · 'soon'. */
export function untilText(at, now = Date.now()) {
  const ms = at - now;
  if (!(ms > 60e3)) return 'soon';
  const plural = (n, w) => `in ${n} ${w}${n === 1 ? '' : 's'}`;
  if (ms >= 36 * 3600e3) return plural(Math.round(ms / 86400e3), 'day');
  if (ms >= 3600e3) return plural(Math.round(ms / 3600e3), 'hour');
  return plural(Math.round(ms / 60e3), 'minute');
}

/** What an activity item was, in a few words. */
export function activityTitle(item) {
  const raw = item.counterparty;
  // A bare address is long: show its ends, as everywhere else.
  const who = typeof raw === 'string' && /^(addr|stake)(_test)?1[0-9a-z]{30,}$/.test(raw) ? `${raw.slice(0, 12)}…${raw.slice(-6)}` : raw;
  switch (item.kind) {
    case 'sent': return who ? `Sent to ${who}` : 'Sent';
    case 'received': return who ? `Received from ${who}` : 'Received';
    case 'self': return 'Between your addresses';
    case 'stake': return who || 'Staking';
    case 'mint': return who || 'Minted';
    case 'contract': return who ? `Signed for ${who}` : 'Contract';
    default: return who || item.kind;
  }
}

export const KIND_NAMES = { sent: 'Sent', received: 'Received', self: 'Self', stake: 'Staking', mint: 'Mint', contract: 'Contract' };

/** The delta a one-line summary shows: the first token if any, else ADA. */
export function headlineDelta(deltas = []) {
  return deltas.find((d) => d.unit !== 'lovelace') ?? deltas[0] ?? null;
}

/** Saturation as the bar shows it: { pct: 112, width: 100, over: true }. */
export function saturationBar(saturation) {
  const pct = Math.round(Number(saturation || 0) * 100);
  return { pct, width: Math.max(0, Math.min(100, pct)), over: pct > 100 };
}

/** 0.015 -> '1.5%' */
export const percent = (x) => `${Number((Number(x || 0) * 100).toFixed(2))}%`;

/** Assets matching a filter box (name, ticker, policy id or fingerprint). */
export function filterAssets(assets, text) {
  const q = String(text ?? '').trim().toLowerCase();
  if (!q) return assets;
  return assets.filter((a) => [a.name, a.ticker, a.policyId, a.fingerprint, a.unit === 'lovelace' ? 'ada cardano' : '']
    .some((v) => String(v ?? '').toLowerCase().includes(q)));
}

/** A bech32 address or an '@username' — what the address book and Send accept. */
export function recipientError(text) {
  const s = String(text ?? '').trim();
  if (!s) return 'Enter an address or @username.';
  if (/^@[a-z0-9_]{2,32}$/i.test(s)) return null;
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s)) return null; // email, resolved through cardafin
  if (/^(addr|addr_test)1[02-9ac-hj-np-z]{20,}$/.test(s)) return null;
  return 'That is not an address or @username.';
}

/** The removal confirmation: the typed name must match the wallet's name exactly (trimmed). */
export const confirmsName = (typed, name) => String(typed ?? '').trim() === String(name ?? '').trim() && !!String(name ?? '').trim();

export const MAINNET_PHRASE = 'I UNDERSTAND';
export const confirmsMainnet = (typed) => String(typed ?? '').trim() === MAINNET_PHRASE;
