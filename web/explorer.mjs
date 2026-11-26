// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The explorer page: the chain as anyone may see it. One page, one view
// per query — /explorer, ?tx=, ?address=, ?stake=, ?asset=, ?pool=, ?q= —
// and every id links to its own view. Public data only: nothing here asks
// who is signed in.

import { api, messageOf } from './api.mjs';
import { formatAda, formatQuantity, shortAddress } from './auth.mjs';

// --- pure helpers (tested in explorer.test.mjs) -------------------------------------------

export const KIND_ICONS = { payment: '⇄', faucet: '✦', mint: '◆', return: '↩', delegation: '◎' };
export const KIND_NAMES = { payment: 'Payment', faucet: 'Faucet', mint: 'Mint', return: 'Returned to faucet', delegation: 'Stake certificate' };

/** "3 min ago", "5 h ago", "2 days ago" — from a time in ms. */
export function timeAgo(at, now = Date.now()) {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** "12.50 ₳" with sign when asked: "+12.50 ₳" / "−3.00 ₳". */
export function adaText(lovelace, { signed = false } = {}) {
  const n = BigInt(lovelace ?? 0);
  const abs = n < 0n ? -n : n;
  const sign = signed ? (n < 0n ? '−' : n > 0n ? '+' : '') : n < 0n ? '−' : '';
  return `${sign}${formatAda(abs)} ₳`;
}

/** A token amount by its metadata: "1,250 DRIP", "IvanArt01", "3 × 7eae…:CAFE". */
export function tokenText(unit, quantity, info, { signed = false } = {}) {
  const q = BigInt(quantity);
  const abs = q < 0n ? -q : q;
  const sign = signed ? (q < 0n ? '−' : '+') : q < 0n ? '−' : '';
  if (info?.kind === 'nft') return `${sign}${abs === 1n ? '' : `${abs} × `}${info.name}`;
  const name = info?.ticker ?? info?.name ?? `${unit.slice(0, 8)}…`;
  return `${sign}${formatQuantity(abs, info?.decimals ?? 0)} ${name}`;
}

/** Split a value into its ada and its tokens. */
export function splitAssets(assets = {}) {
  const lovelace = BigInt(assets.lovelace ?? 0);
  const tokens = Object.entries(assets).filter(([unit]) => unit !== 'lovelace').map(([unit, q]) => [unit, BigInt(q)]);
  return { lovelace, tokens };
}

/** What a person calls an owner: its label when names are on, else a short id. */
export function ownerName(owner, label, showLabels) {
  if (showLabels && label) return label;
  return shortAddress(owner, owner.startsWith('stake') ? 14 : 16, 6);
}

/**
 * One line for a transaction: "Grace → Heidi", "Faucet → Ivan", "Ivan → (self)".
 * `movement` is the explorer's { from, to }.
 */
/** "Judy · account 0 · enterprise receive 5" → "Judy · account 0": who, not which address. */
export function personOf(label) {
  return label ? label.replace(/ · (enterprise )?(receive|change|address)( \d+)?$/, '') : label;
}

export function storyLine(tx, showLabels) {
  const names = (list) => list.map((p) => ownerName(p.owner, personOf(p.label), showLabels));
  const join = (list) => (list.length <= 2 ? list.join(', ') : `${list.slice(0, 2).join(', ')} +${list.length - 2}`);
  const from = tx.kind === 'faucet' || (tx.kind === 'mint' && tx.inputs === 0) ? ['Faucet'] : names(tx.movement.from);
  if (tx.kind === 'return') return `${join(from)} → Faucet`;
  if (tx.kind === 'mint' && tx.inputs > 0 && tx.movement.to.length === 0) {
    const burned = Object.values(tx.mint ?? {}).some((q) => BigInt(q) < 0n);
    return `${join(from)} ${burned ? 'burned' : 'minted'} tokens`;
  }
  if (tx.kind === 'delegation' && tx.movement.to.length === 0) return `${join(from.length ? from : ['Harness'])} · certificate`;
  const to = names(tx.movement.to);
  return `${join(from)} → ${to.length ? join(to) : 'themselves'}`;
}

/** The kind of address, in plain words. */
export function addressKindText(kind) {
  return {
    base: 'Base address — a payment key and a stake key',
    enterprise: 'Enterprise address — a payment key, no stake part',
    pointer: 'Pointer address',
    'script-base': 'Base address with a script',
  }[kind] ?? kind;
}

// --- the page -----------------------------------------------------------------------------

const doc = globalThis.document;
const $ = (s) => doc.querySelector(s);

function el(tag, props = {}, ...children) {
  const node = Object.assign(doc.createElement(tag), props);
  node.append(...children.flat().filter((c) => c !== undefined && c !== null && c !== false));
  return node;
}

const state = {
  labels: (globalThis.localStorage?.getItem('explorer.labels') ?? 'on') === 'on',
  assets: new Map(),
};

function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2200);
}

function copyButton(text, what = 'Copied') {
  const b = el('button', { type: 'button', className: 'btn btn-quiet', textContent: 'Copy', title: text });
  b.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${what}.`);
    } catch {
      toast('Could not copy: select it by hand.');
    }
  });
  return b;
}

const href = (kind, id) => `/explorer?${kind}=${encodeURIComponent(id)}`;
const link = (kind, id, text, cls = 'link mono') => el('a', { className: cls, href: href(kind, id), textContent: text ?? id, title: id });
const short = (hash, n = 12) => `${hash.slice(0, n)}…`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function ownerLink(owner, label) {
  const kind = owner.startsWith('stake') ? 'stake' : 'address';
  const named = state.labels && label;
  return el('a', { className: named ? 'link' : 'link mono', href: href(kind, owner), title: owner, textContent: ownerName(owner, label, state.labels) });
}

function addressCell(address, label) {
  return el('div', {},
    state.labels && label ? el('div', { className: 'lbl', textContent: label }) : null,
    el('a', { className: 'link mono', href: href('address', address), textContent: shortAddress(address, 20, 8), title: address }));
}

/** Every asset in a value, each on its own line in its own unit: ADA is one line among the rest. */
function amounts(assets, { signed = false } = {}) {
  const { lovelace, tokens } = splitAssets(assets);
  const out = [];
  if (lovelace !== 0n || !tokens.length) out.push({ unit: null, n: lovelace, text: adaText(lovelace, { signed }) });
  for (const [unit, q] of tokens) out.push({ unit, n: q, text: tokenText(unit, q, state.assets.get(unit), { signed }) });
  return out;
}

function valueCell(assets, opts = {}) {
  const all = amounts(assets, opts);
  const shown = opts.max && all.length > opts.max ? all.slice(0, opts.max - 1) : all;
  return el('div', { className: 'lines' },
    ...shown.map((a) => {
      const tone = opts.signed ? (a.n < 0n ? 'neg' : a.n > 0n ? 'pos' : '') : '';
      return a.unit
        ? el('a', { className: tone || 'link', href: href('asset', a.unit), title: a.unit, textContent: a.text })
        : el('span', { className: tone, textContent: a.text });
    }),
    shown.length < all.length ? el('span', { className: 'faint', textContent: `+${all.length - shown.length} more` }) : null);
}

/** One asset's name and amount, for a holdings table. */
function assetNameAmount(unit, q) {
  if (unit === null) return { name: 'ADA', sub: null, amount: formatAda(q) };
  const info = state.assets.get(unit);
  if (info?.kind === 'nft') return { name: info.name, sub: 'NFT', amount: formatQuantity(q) };
  return { name: info?.ticker ?? info?.name ?? `${unit.slice(0, 8)}…`, sub: info?.ticker && info.name !== info.ticker ? info.name : null, amount: formatQuantity(q, info?.decimals ?? 0) };
}

function table(cols, rows) {
  return el('div', { className: 'table-box' },
    el('table', { className: 'data' },
      el('thead', {}, el('tr', {}, ...cols.map((c) => (typeof c === 'string' ? el('th', { textContent: c }) : el('th', { className: c.cls, textContent: c.text }))))),
      el('tbody', {}, ...rows)));
}

function td(content, cls = '') {
  return typeof content === 'string' || typeof content === 'number'
    ? el('td', { className: cls, textContent: String(content) })
    : el('td', { className: cls }, content);
}

function holdingsTable(assets) {
  const { lovelace, tokens } = splitAssets(assets);
  const rows = [...(lovelace !== 0n || !tokens.length ? [[null, lovelace]] : []), ...tokens];
  return table(['Asset', { text: 'Amount', cls: 'r' }], rows.map(([unit, q]) => {
    const a = assetNameAmount(unit, q);
    return el('tr', {},
      td(el('div', {}, unit ? el('a', { className: 'link', href: href('asset', unit), title: unit, textContent: a.name }) : el('b', { textContent: a.name }), a.sub ? el('small', { textContent: a.sub }) : null)),
      td(a.amount, 'r'));
  }));
}

/** A key / value list: [label, value, small?] rows. */
function kv(...pairs) {
  return el('section', { className: 'card kv-card' },
    el('dl', { className: 'kv' }, ...pairs.filter(Boolean).map(([label, value, small]) => el('div', {},
      el('dt', { textContent: label }),
      el('dd', {}, typeof value === 'string' ? el('span', { textContent: value }) : value, small ? (typeof small === 'string' ? el('small', { textContent: small }) : el('small', {}, small)) : null)))));
}

const mono = (text) => el('span', { className: 'mono', textContent: text });

function card(title, sub, ...body) {
  return el('section', { className: 'card flush' }, el('div', { className: 'card-head' }, el('div', {}, el('h2', { textContent: title }), sub ? el('p', { textContent: sub }) : null)), ...body);
}

const empty = (text) => el('p', { className: 'empty', textContent: text });
const note = (text) => el('p', { className: 'note', textContent: text });

function head(kicker, title, { id, copied, sub, pic } = {}) {
  return el('div', { className: 'title' },
    el('div', {},
      kicker ? el('div', { className: 'kicker', textContent: kicker }) : null,
      el('h1', { className: 'page-title', textContent: title }),
      sub ? el('p', { className: 'sub', textContent: sub }) : null,
      id ? el('div', { className: 'idline' }, el('span', { textContent: id }), copyButton(id, copied)) : null),
    pic ?? null);
}

function txRow(tx) {
  const { lovelace, tokens } = splitAssets(tx.movement.moved);
  const mint = Object.entries(tx.mint ?? {});
  let value;
  if (tx.kind === 'mint' && tx.movement.to.length === 0 && mint.length) value = valueCell(Object.fromEntries(mint), { signed: true, max: 3 });
  else if (tx.kind === 'delegation' && lovelace === 0n && !tokens.length) value = el('span', { className: 'muted', textContent: 'certificate' });
  else value = valueCell(tx.movement.moved, { max: 3 });
  return el('tr', {},
    td(KIND_NAMES[tx.kind] ?? tx.kind, 'hide-sm muted top'),
    td(el('div', {},
      el('a', { className: 'link who', style: 'display:block', href: href('tx', tx.hash), textContent: storyLine(tx, state.labels) }),
      el('small', { className: 'mono', textContent: `${tx.hash.slice(0, 10)}…${tx.hash.slice(-6)}` })), 'top'),
    td(value, 'r top'),
    td(el('div', {}, el('span', { textContent: timeAgo(tx.at) }), el('small', { textContent: `block ${tx.block.toLocaleString('en-US')}` })), 'r top'));
}

function refTable(refs, total, what) {
  if (!refs.length) return empty('No transactions yet.');
  return el('div', {},
    table(['Transaction', 'When', { text: 'Type', cls: 'hide-sm' }, { text: `Change to this ${what}`, cls: 'r' }], refs.map((r) => el('tr', {},
      td(link('tx', r.hash, short(r.hash)), 'top'),
      el('td', { className: 'top', title: new Date(r.at).toLocaleString(), textContent: `${timeAgo(r.at)} · epoch ${r.epoch}` }),
      td(KIND_NAMES[r.kind] ?? r.kind, 'hide-sm muted top'),
      td(valueCell(r.net, { signed: true }), 'r top')))),
    total > refs.length ? note(`The newest ${refs.length} of ${total}.`) : null);
}

async function loadAssets() {
  try {
    const { assets } = await api('/v1/explorer/assets');
    for (const a of assets) state.assets.set(a.unit, a);
    return assets;
  } catch {
    return [];
  }
}

function crumbs(...parts) {
  return el('nav', { className: 'crumbs', ariaLabel: 'Where you are' }, el('a', { href: '/explorer', textContent: 'Explorer' }), ...parts.flatMap((p) => [el('span', { textContent: '/' }), el('span', { textContent: p })]));
}

function assetMark(a) {
  const img = a.image && /^data:image\/(svg\+xml|png|jpeg|gif|webp);base64,/.test(a.image);
  return img ? el('span', { className: 'asset-mark nft' }, el('img', { src: a.image, alt: '' })) : null;
}

function assetNameCell(a) {
  return el('div', { style: 'display:flex;align-items:center;gap:12px;min-width:0' },
    a.kind === 'nft' ? assetMark(a) : null,
    el('div', { style: 'min-width:0' },
      el('a', { className: 'link', href: href('asset', a.unit), title: a.fingerprint, textContent: a.ticker ?? a.name ?? short(a.unit) }),
      el('small', { textContent: a.ticker && a.name !== a.ticker ? a.name : `${a.fingerprint.slice(0, 18)}…` })));
}

// --- views --------------------------------------------------------------------------------

async function homeView(page) {
  const per = 15;
  const [summary, latest, { pools }, assets] = await Promise.all([
    api('/v1/explorer/summary'),
    api(`/v1/explorer/txs?limit=${per}&offset=${(page - 1) * per}`),
    api('/v1/explorer/pools'),
    state.assets.size ? Promise.resolve([...state.assets.values()]) : loadAssets(),
  ]);
  const leftMin = Math.round((1 - summary.epochProgress) * summary.epochLengthSeconds / 60);
  const left = leftMin < 90 ? `${leftMin} min` : `${Math.round(leftMin / 60)} h`;
  const pages = Math.max(1, Math.ceil(latest.total / per));
  const tokens = assets.filter((a) => a.kind !== 'nft').sort((a, b) => b.holderCount - a.holderCount);
  const nfts = assets.filter((a) => a.kind === 'nft');
  const stat = (value, label, extra) => el('div', { className: 'stat' }, el('b', { textContent: value }), extra ?? null, el('span', { textContent: label }));
  return [
    head(null, 'Explorer', { sub: `Every transaction, address, token and pool on ${summary.network}.` }),
    el('div', { className: 'stats' },
      stat(`Epoch ${summary.epoch}`, `${Math.floor(summary.epochProgress * 100)}% · next in ${left}`, el('div', { className: 'progress', role: 'progressbar', ariaValueNow: String(Math.floor(summary.epochProgress * 100)), ariaLabel: 'Epoch progress' }, el('i', { style: `width:${(summary.epochProgress * 100).toFixed(1)}%` }))),
      stat(summary.tip ? summary.tip.block.toLocaleString('en-US') : '—', 'Block height'),
      stat(summary.txCount.toLocaleString('en-US'), `Transactions · ${summary.txsLast24h} today`),
      stat(summary.utxos.toLocaleString('en-US'), 'Unspent outputs'),
      stat(summary.addressesUsed.toLocaleString('en-US'), 'Addresses used'),
      stat(`${summary.stakeDelegated} / ${summary.stakeRegistered}`, 'Stake keys delegated'),
      stat(String(summary.pools), 'Stake pools'),
      stat(String(assets.length), `Assets · ${nfts.length} NFTs`)),
    el('div', { className: 'cols' },
      card('Latest transactions', `Page ${page} of ${pages}`,
        table([{ text: 'Type', cls: 'hide-sm' }, 'Transaction', { text: 'Moved', cls: 'r' }, { text: 'When', cls: 'r' }], latest.txs.map(txRow)),
        el('div', { className: 'pager' },
          page > 1 ? el('a', { className: 'btn btn-ghost', href: page === 2 ? '/explorer' : `/explorer?page=${page - 1}`, textContent: 'Newer' }) : el('span'),
          el('span', { textContent: `${latest.total} in all` }),
          page < pages ? el('a', { className: 'btn btn-ghost', href: `/explorer?page=${page + 1}`, textContent: 'Older' }) : el('span'))),
      el('div', { className: 'stack' },
        card('Stake pools', null,
          table(['Pool', 'Saturation', { text: 'Margin', cls: 'r' }], pools.map((p) => el('tr', {},
            td(el('div', {}, el('a', { className: 'link', href: href('pool', p.poolId), textContent: p.ticker }), el('small', { textContent: p.name }))),
            td(el('span', { className: `sat${p.saturationPercent > 100 ? ' over' : ''}` }, el('span', { className: 'bar' }, el('i', { style: `width:${Math.min(100, p.saturationPercent)}%` })), `${p.saturationPercent}%`)),
            td(`${p.marginPercent}%`, 'r'))))),
        card('Tokens', 'Most holders first',
          table(['Token', { text: 'Supply', cls: 'r' }, { text: 'Holders', cls: 'r' }], tokens.slice(0, 8).map((a) => el('tr', {},
            td(assetNameCell(a)), td(formatQuantity(a.supply, a.decimals), 'r'), td(String(a.holderCount), 'r'))))),
        card('NFTs', `${nfts.length} on this network`,
          table(['NFT', { text: 'Holders', cls: 'r' }], nfts.slice(-6).reverse().map((a) => el('tr', {}, td(assetNameCell(a)), td(String(a.holderCount), 'r')))),
          nfts.length > 6 ? note('Search by name to find the others.') : null))),
  ];
}

function depositRow(deposit) {
  if (deposit > 0n) return ['Deposit paid', adaText(deposit), 'held while the stake key is registered'];
  if (deposit < 0n) return ['Deposit refunded', adaText(-deposit), 'the stake key was deregistered'];
  return null;
}

async function txView(hash) {
  if (!state.assets.size) await loadAssets();
  const tx = await api(`/v1/explorer/tx?hash=${encodeURIComponent(hash)}`);
  const isFaucet = tx.kind === 'faucet' || (tx.kind === 'mint' && tx.inputList.length === 0);
  const mint = Object.entries(tx.mint).map(([u, q]) => [u, BigInt(q)]);
  const party = (p) => el('div', {}, ownerLink(p.owner, personOf(p.label)), state.labels && p.label ? el('small', { className: 'mono', textContent: shortAddress(p.owner, 14, 6) }) : null);
  const parties = (list) => el('div', { className: 'lines' }, ...list.map(party));
  const to = tx.kind === 'return' ? 'Test network faucet'
    : tx.movement.to.length ? parties(tx.movement.to)
      : el('span', { className: 'muted', textContent: tx.kind === 'delegation' ? 'A stake certificate' : mint.length ? 'Themselves: tokens minted or burned' : 'Themselves: a move between their own addresses' });
  return [
    crumbs('Transaction'),
    head(KIND_NAMES[tx.kind] ?? tx.kind, 'Transaction', { id: tx.hash, copied: 'Transaction id copied' }),
    tx.note ? el('div', { className: 'notice warn' }, el('div', { textContent: tx.note })) : null,
    kv(
      ['From', isFaucet ? 'Test network faucet' : parties(tx.movement.from)],
      ['To', to],
      ['Moved', valueCell(tx.movement.moved)],
      ['Time', new Date(tx.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' }), timeAgo(tx.at)],
      ['Block', tx.block.toLocaleString('en-US'), mono(`${tx.blockHash.slice(0, 24)}…`)],
      ['Epoch', String(tx.epoch), `slot ${tx.slot.toLocaleString('en-US')}`],
      ['Fee', adaText(tx.fee), `${tx.size.toLocaleString('en-US')} bytes`],
      depositRow(BigInt(tx.deposit ?? 0))),
    card('Inputs', tx.inputList.length ? plural(tx.inputList.length, 'output') + ' of earlier transactions, spent here' : 'None: this transaction spent nothing',
      tx.inputList.length ? table(['Address', { text: 'Assets', cls: 'r' }, 'Spends'], tx.inputList.map((i) => el('tr', {},
        td(addressCell(i.address, i.label), 'top'),
        td(valueCell(i.assets), 'r top'),
        td(link('tx', i.txHash, `${short(i.txHash)}#${i.outputIndex}`), 'top')))) : null),
    card('Outputs', tx.outputList.length ? plural(tx.outputList.length, 'new output') : 'None',
      tx.outputList.length ? table(['#', 'Address', { text: 'Assets', cls: 'r' }, 'Status'], tx.outputList.map((o) => el('tr', {},
        td(String(o.outputIndex), 'muted top'),
        td(addressCell(o.address, o.label), 'top'),
        td(valueCell(o.assets), 'r top'),
        td(o.spentBy ? el('span', {}, 'Spent by ', link('tx', o.spentBy, short(o.spentBy))) : el('span', { className: 'pos', textContent: 'Unspent' }), 'top')))) : null),
    mint.length ? card('Minted and burned', null,
      table(['Asset', { text: 'Change', cls: 'r' }], mint.map(([unit, q]) => el('tr', {},
        td(el('a', { className: 'link', href: href('asset', unit), title: unit, textContent: assetNameAmount(unit, q).name })),
        td(el('span', { className: q < 0n ? 'neg' : 'pos', textContent: tokenText(unit, q, state.assets.get(unit), { signed: true }) }), 'r'))))) : null,
    tx.certificates.length ? card('Certificates', null,
      table(['Certificate', 'Stake account', 'Pool'], tx.certificates.map((c) => el('tr', {},
        td({ registration: 'Stake key registration', delegation: 'Delegation', deregistration: 'Stake key deregistration' }[c.type] ?? c.type),
        td(ownerLink(c.rewardAddress, c.label)),
        td(c.poolId ? link('pool', c.poolId, c.poolTicker ?? shortAddress(c.poolId), 'link') : '—'))))) : null,
  ];
}

async function addressView(address) {
  if (!state.assets.size) await loadAssets();
  const a = await api(`/v1/explorer/address?address=${encodeURIComponent(address)}&limit=100`);
  return [
    crumbs('Address'),
    head(a.kind === 'enterprise' ? 'Enterprise address' : a.kind === 'base' ? 'Base address' : 'Address', state.labels && a.label ? a.label : 'Address', { id: a.address, copied: 'Address copied' }),
    kv(
      ['Kind', addressKindText(a.kind)],
      ['Used', a.used ? 'Yes' : 'Never', a.used ? `${plural(a.txCount, 'transaction')} · ${plural(a.utxos.length, 'unspent output')}` : 'nothing has ever been paid here'],
      [a.paymentIsScript ? 'Payment script hash' : 'Payment key hash', mono(a.paymentCredential ?? '—')],
      ['Stake address', a.stakeAddress ? ownerLink(a.stakeAddress, null) : 'None', a.stakeAddress ? 'its assets count toward this stake account' : 'no stake part: never staked']),
    card('Holdings', 'Every asset at this address now', holdingsTable(a.balance)),
    card('Unspent outputs', 'The coins at this address now',
      a.utxos.length ? table(['Output', { text: 'Assets', cls: 'r' }], a.utxos.map((u) => el('tr', {},
        td(link('tx', u.txHash, `${u.txHash.slice(0, 16)}…#${u.outputIndex}`), 'top'),
        td(valueCell(u.assets), 'r top')))) : empty(a.used ? 'Empty now: everything here has been spent.' : 'Nothing here.')),
    card('Transactions', 'Newest first', refTable(a.txs, a.txCount, 'address')),
  ];
}

async function stakeView(address) {
  if (!state.assets.size) await loadAssets();
  const s = await api(`/v1/explorer/stake?address=${encodeURIComponent(address)}&limit=100`);
  return [
    crumbs('Stake account'),
    head('Stake account', state.labels && s.label ? s.label : 'Stake account', { id: s.rewardAddress, copied: 'Stake address copied' }),
    kv(
      ['Stake key', s.registered ? 'Registered' : 'Not registered', s.registered ? '2 ₳ deposit held' : 'never staked, or stopped'],
      ['Delegated to', s.poolId ? link('pool', s.poolId, s.poolTicker ?? shortAddress(s.poolId), 'link') : 'Nobody', s.delegatedSinceEpoch !== null ? `since epoch ${s.delegatedSinceEpoch}` : ''],
      ['Rewards', adaText(s.rewards), 'available to withdraw'],
      ['Addresses', String(s.addresses.length), 'used with this stake part'],
      ['Transactions', String(s.txCount), 'that touched any of its addresses'],
      ['Stake key hash', mono(s.stakeCredential)]),
    card('Holdings', 'Across all its addresses', holdingsTable(s.total)),
    card('Addresses', 'Every used address with this stake part',
      s.addresses.length ? table(['Address', { text: 'Outputs', cls: 'r' }, { text: 'Assets', cls: 'r' }], s.addresses.map((a) => el('tr', {},
        td(addressCell(a.address, a.label), 'top'),
        td(String(a.utxos), 'r top'),
        td(valueCell(a.balance), 'r top')))) : empty('No address with this stake part has been used.')),
    card('Transactions', 'Newest first, across the whole account', refTable(s.txs, s.txCount, 'account')),
    card('Delegation history', 'Newest first',
      s.certificates.length ? table(['When', 'Certificate', 'Pool', 'Transaction'], s.certificates.map((c) => el('tr', {},
        td(`${timeAgo(c.at)} · epoch ${c.epoch}`),
        td({ registration: 'Registered', delegation: 'Delegated', deregistration: 'Deregistered' }[c.type] ?? c.type),
        td(c.poolId ? link('pool', c.poolId, c.poolTicker ?? shortAddress(c.poolId), 'link') : '—'),
        td(link('tx', c.txHash, short(c.txHash)))))) : empty('Never registered.')),
  ];
}

async function assetView(id) {
  if (!state.assets.size) await loadAssets();
  const a = await api(`/v1/explorer/asset?id=${encodeURIComponent(id)}&limit=100`);
  const pic = a.image && /^data:image\/(svg\+xml|png|jpeg|gif|webp);base64,/.test(a.image) ? el('img', { className: 'nftimg', src: a.image, alt: a.name ?? '' }) : null;
  const q = (n) => formatQuantity(n, a.decimals);
  const kind = a.kind === 'nft' ? 'NFT' : a.kind === 'token' ? 'Token' : 'Native asset';
  return [
    crumbs(a.kind === 'nft' ? 'NFT' : 'Token'),
    head(kind, a.ticker ? `${a.name} · ${a.ticker}` : a.name ?? 'Unnamed asset', { id: a.fingerprint, copied: 'Fingerprint copied', sub: a.description, pic }),
    kv(
      ['Supply', a.kind === 'nft' ? (BigInt(a.supply) === 1n ? '1 — one of a kind' : String(a.supply)) : `${q(a.supply)}${a.ticker ? ` ${a.ticker}` : ''}`],
      ['Holders', String(a.holderCount)],
      ['Decimals', String(a.decimals), a.decimals ? `1 ${a.ticker ?? 'unit'} = ${(10 ** a.decimals).toLocaleString('en-US')} smallest units` : 'whole units only'],
      ['Fingerprint', mono(a.fingerprint), 'CIP-14'],
      ['Policy id', mono(a.policyId), 'the script that may mint it'],
      ['Asset name', a.name ?? '—', mono(a.assetNameHex || '(empty)')],
      ['Transactions', String(a.txCount), plural(a.mints.length, 'mint or burn', 'mints or burns')]),
    card('Holders', 'Largest first',
      a.holders.length ? table(['Address', { text: 'Amount', cls: 'r' }, { text: 'Share', cls: 'r' }], a.holders.map((h) => el('tr', {},
        td(addressCell(h.address, h.label)),
        td(q(h.quantity), 'r'),
        td(BigInt(a.supply) > 0n ? `${(Number((BigInt(h.quantity) * 10000n) / BigInt(a.supply)) / 100).toFixed(2)}%` : '—', 'r')))) : empty('Nobody holds it now: it has all been burned.')),
    el('div', { className: 'cols' },
      card('Minted and burned', null,
        a.mints.length ? table(['Transaction', 'When', { text: 'Change', cls: 'r' }], a.mints.map((m) => {
          const n = BigInt(m.quantity);
          return el('tr', {},
            td(link('tx', m.txHash, short(m.txHash))),
            td(timeAgo(m.at)),
            td(`${n < 0n ? '−' : '+'}${q(n < 0n ? -n : n)}`, `r ${n < 0n ? 'neg' : 'pos'}`));
        })) : empty('No mint seen on this network.')),
      card('Transactions', 'Newest first',
        table(['Transaction', 'When', { text: 'Moved', cls: 'r' }], a.txs.map((t) => el('tr', {},
          td(link('tx', t.hash, short(t.hash))),
          td(`${timeAgo(t.at)} · ${KIND_NAMES[t.kind] ?? t.kind}`),
          BigInt(t.moved) > 0n ? td(q(t.moved), 'r') : el('td', { className: 'r faint', title: 'It only came back to its owner as change', textContent: 'change only' })))),
        a.txCount > a.txs.length ? note(`The newest ${a.txs.length} of ${a.txCount}.`) : null)),
  ];
}

async function poolView(id) {
  const [p, summary] = await Promise.all([api(`/v1/explorer/pool?id=${encodeURIComponent(id)}`), api('/v1/explorer/summary')]);
  const status = p.retiringEpoch === null ? 'Active' : p.retiringEpoch <= summary.epoch ? `Retired in epoch ${p.retiringEpoch}` : `Retiring in epoch ${p.retiringEpoch}`;
  const whole = (n) => `${formatAda(n).replace(/\.\d\d$/, '')} ₳`;
  return [
    crumbs('Stake pool'),
    head(`Stake pool · ${p.ticker}`, p.name, { id: p.poolId, copied: 'Pool id copied' }),
    kv(
      ['Status', status, p.retiringEpoch !== null ? 'delegators should move before it retires' : ''],
      ['Live stake', whole(p.liveStakeLovelace)],
      ['Saturation', `${p.saturationPercent}%`, p.saturationPercent > 100 ? 'over-saturated: rewards are cut' : ''],
      ['Margin', `${p.marginPercent}%`, 'of rewards, after the fixed cost'],
      ['Fixed cost', adaText(p.fixedCostLovelace), 'per epoch'],
      ['Pledge', whole(p.pledgeLovelace), 'the owners’ own stake']),
    card('Delegators', 'Stake accounts on this network delegated to it',
      p.delegators.length ? table(['Stake account', 'Since', { text: 'Stake', cls: 'r' }], p.delegators.map((d) => el('tr', {},
        td(ownerLink(d.rewardAddress, d.label)),
        td(d.since !== null ? `epoch ${d.since}` : '—'),
        td(adaText(d.stakeLovelace), 'r')))) : empty('None yet.')),
  ];
}

async function searchView(q) {
  const { hits } = await api(`/v1/explorer/search?q=${encodeURIComponent(q)}`);
  if (hits.length === 1) {
    location.replace(href(hits[0].kind, hits[0].id));
    return [];
  }
  const names = { tx: 'Transaction', address: 'Address', stake: 'Stake account', asset: 'Asset', pool: 'Pool' };
  return [
    crumbs('Search'),
    head(null, hits.length ? plural(hits.length, 'match', 'matches') : 'Nothing found', { sub: hits.length ? `for “${q}”` : `Nothing here matches “${q}”. Try an id, an address, a ticker or a name.` }),
    hits.length ? el('section', { className: 'card flush' }, table(['Type', 'Match'], hits.map((h) => el('tr', {},
      td(names[h.kind] ?? h.kind, 'muted top'),
      td(el('div', { style: 'min-width:0' },
        h.label && (state.labels || h.kind === 'asset' || h.kind === 'pool') ? el('a', { className: 'link', style: 'font-weight:600', href: href(h.kind, h.id), textContent: h.label }) : null,
        el('a', { className: 'link mono', style: 'display:block;overflow-wrap:anywhere', href: href(h.kind, h.id), textContent: h.id }))))))) : null,
  ];
}

async function render() {
  const params = new URLSearchParams(location.search);
  const view = $('#view');
  const q = params.get('q');
  if (q !== null) $('#q').value = q;
  try {
    let parts;
    if (params.get('tx')) parts = await txView(params.get('tx'));
    else if (params.get('address')) parts = await addressView(params.get('address'));
    else if (params.get('stake')) parts = await stakeView(params.get('stake'));
    else if (params.get('asset')) parts = await assetView(params.get('asset'));
    else if (params.get('pool')) parts = await poolView(params.get('pool'));
    else if (q) parts = await searchView(q);
    else parts = await homeView(Math.max(1, Number(params.get('page')) || 1));
    view.replaceChildren(el('div', { style: 'display:grid;gap:24px' }, ...parts.filter(Boolean)));
    const title = view.querySelector('h1')?.textContent;
    doc.title = title && title !== 'Explorer' ? `${title} · Explorer · cardafin` : 'Explorer · cardafin';
  } catch (error) {
    const notFound = error?.status === 404;
    const notConfigured = error?.status === 503;
    view.replaceChildren(el('div', { style: 'display:grid;gap:16px' },
      crumbs(notFound ? 'Not found' : 'Error'),
      el('div', { className: 'notice warn' },
        el('div', {}, el('b', { textContent: notFound ? 'Not on this network.' : notConfigured ? 'No explorer here.' : 'Could not load this.' }), ' ',
          notFound ? 'It may be on another network, or never have existed.' : notConfigured ? 'This server has no chain indexer; the development console has one.' : messageOf(error)))));
  }
}

if (doc?.querySelector('#view')) {
  const box = $('#labels');
  box.checked = state.labels;
  box.addEventListener('change', () => {
    state.labels = box.checked;
    globalThis.localStorage?.setItem('explorer.labels', state.labels ? 'on' : 'off');
    render();
  });
  $('#search').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('#q').value.trim();
    if (q) location.href = `/explorer?q=${encodeURIComponent(q)}`;
  });
  api('/v1/explorer/summary').then((s) => {
    if (s.kind !== 'test') {
      $('#net-tag').textContent = s.network;
      $('#labels-switch').hidden = true;
      state.labels = false;
    }
  }).catch(() => {});
  render();
}
