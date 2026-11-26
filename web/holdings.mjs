// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Showing a portfolio as equal rows: ADA, each token, the NFTs — each in its
// own unit, none of them a headline. Shared by the wallets page and the
// one-wallet page.

import { formatAda, formatQuantity } from './auth.mjs';

export function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== undefined && c !== null && c !== false));
  return node;
}

const safeImage = (src) => typeof src === 'string' && /^data:image\/(svg\+xml|png|jpeg|gif|webp);base64,/.test(src);
const short = (hex) => `${hex.slice(0, 6)}…${hex.slice(-4)}`;

/** How many distinct assets a portfolio holds: ADA (if any), each token, each NFT. */
export function assetCount(portfolio) {
  return (BigInt(portfolio?.lovelace ?? 0) > 0n ? 1 : 0) + (portfolio?.tokens?.length ?? 0) + (portfolio?.nfts?.length ?? 0);
}

/** The round mark for an asset: ₳, a token's first letter, or an NFT's picture. */
export function assetMark(asset) {
  if (asset.unit === 'lovelace') return el('span', { className: 'asset-mark', textContent: '₳' });
  const nft = asset.kind === 'nft';
  const mark = el('span', { className: `asset-mark${nft ? ' nft' : ''}` });
  if (safeImage(asset.image)) mark.append(el('img', { src: asset.image, alt: '' }));
  else mark.textContent = String(asset.ticker ?? asset.name ?? '?').charAt(0).toUpperCase();
  return mark;
}

/**
 * The assets table. `heldIn(unit)` → names of what holds it (a column when
 * given); `action(unit, kind)` → an element for the last cell. NFTs are one
 * row; View opens their pictures under it.
 */
export function assetTable(portfolio, { heldIn = null, action = null, empty = 'Nothing here yet.' } = {}) {
  const head = el('tr', {}, el('th', { textContent: 'Asset' }), el('th', { className: 'r', textContent: 'Amount' }),
    heldIn ? el('th', { className: 'held', textContent: 'Held in' }) : undefined,
    el('th', { className: 'r' }, el('span', { className: 'sr-only', textContent: 'Action' })));
  const cols = heldIn ? 4 : 3;
  const rows = [];
  const row = (unit, kind, mark, name, sub, amount, title) => {
    const names = heldIn ? heldIn(unit) : [];
    const tr = el('tr', {},
      el('td', {}, el('div', { className: 'asset' }, mark, el('div', { className: 'asset-name', title: title ?? '' }, el('b', { textContent: name }), el('small', { textContent: sub })))),
      el('td', { className: 'r amount', textContent: amount }),
      heldIn ? el('td', { className: 'held muted', textContent: names.join(', ') || '—' }) : undefined,
      el('td', { className: 'r act' }, action?.(unit, kind) ?? ''));
    tr.dataset.unit = unit;
    rows.push(tr);
    return tr;
  };

  const lovelace = BigInt(portfolio.lovelace ?? 0);
  const locked = BigInt(portfolio.lockedLovelace ?? 0);
  if (lovelace > 0n) {
    row('lovelace', 'ada', assetMark({ unit: 'lovelace' }), 'ADA', locked > 0n ? `${formatAda(lovelace - locked)} spendable` : 'Cardano', formatAda(lovelace));
  }
  for (const t of portfolio.tokens ?? []) {
    row(t.unit, 'token', assetMark(t), t.ticker ?? t.name, `${t.ticker && t.ticker !== t.name ? `${t.name} · ` : 'Token · '}${short(t.policyId ?? t.unit)}`, formatQuantity(t.quantity, t.decimals), t.unit);
  }
  const nfts = portfolio.nfts ?? [];
  if (nfts.length) {
    const tr = row('nfts', 'nft', assetMark({ kind: 'nft', name: 'N', image: nfts[0].image }), 'NFTs', `${nfts.length} item${nfts.length === 1 ? '' : 's'}`, String(nfts.length));
    const grid = el('tr', { className: 'nft-row', hidden: true }, el('td', { colSpan: cols }, nftGrid(nfts)));
    const view = el('button', { type: 'button', className: 'act-link', textContent: 'View' });
    view.setAttribute('aria-expanded', 'false');
    view.addEventListener('click', () => {
      grid.hidden = !grid.hidden;
      view.textContent = grid.hidden ? 'View' : 'Hide';
      view.setAttribute('aria-expanded', String(!grid.hidden));
    });
    tr.lastChild.replaceChildren(view);
    rows.push(grid);
  }
  if (!rows.length) rows.push(el('tr', {}, el('td', { colSpan: cols, className: 'muted', textContent: empty })));
  return el('div', { className: 'table-box' }, el('table', { className: 'data assets' }, el('thead', {}, head), el('tbody', {}, ...rows)));
}

/** NFT pictures, each with its name. */
export function nftGrid(nfts) {
  return el('div', { className: 'nfts' }, ...nfts.map((n) =>
    el('div', { className: 'nft', title: `${n.name}\n${n.unit}` },
      safeImage(n.image) ? el('img', { src: n.image, alt: '' }) : el('div', { className: 'nft-blank', textContent: String(n.name ?? '?').charAt(0).toUpperCase() }),
      el('span', { textContent: n.name }))));
}

/** A stable colour for a wallet, from its name. */
export function colorFor(text) {
  const palette = ['#72bbec', '#6fd3a2', '#efb38c', '#c6a4f2', '#f08a9c', '#e6d27a'];
  let h = 0;
  for (const c of String(text)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return palette[h % palette.length];
}
