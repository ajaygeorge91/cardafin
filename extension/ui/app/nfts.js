// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// NFTs: a gallery; #/nfts/<unit> opens one in a dialog.

import { h, copy } from '../kit.js';
import { routeHash, shortPolicy } from './logic.js';
import { empty, facts, openDialog, panel } from './ui.js';

export async function render(ctx, route) {
  const { assets } = await ctx.call('portfolio.get');
  const nfts = assets.filter((a) => a.isNft);
  const intro = h('div', { className: 'page-intro' }, h('h2', {}, 'NFTs'), h('p', { className: 'muted' }, `${nfts.length} ${nfts.length === 1 ? 'item' : 'items'} · ${ctx.accountLabel()}`));
  if (!nfts.length) return h('div', { className: 'stack' }, intro, panel('Gallery', { flush: false }, empty('No NFTs in this account.')));

  const grid = h('ul', { className: 'gallery' }, ...nfts.map((n) => h('li', {},
    h('a', { className: 'nft', href: routeHash('nfts', n.unit) },
      tile(n),
      h('span', { className: 'nft-name' }, n.name),
      h('span', { className: 'nft-policy mono' }, shortPolicy(n.policyId))))));

  const open = route.arg && nfts.find((n) => n.unit === route.arg);
  if (open) queueMicrotask(() => detail(ctx, open));
  return h('div', { className: 'stack' }, intro, grid);
}

function tile(n) {
  if (n.image && /^(https?:|data:image\/)/.test(n.image)) return h('span', { className: 'nft-tile' }, h('img', { src: n.image, alt: '', loading: 'lazy' }));
  return h('span', { className: 'nft-tile', 'aria-hidden': 'true' }, (n.name || '?').charAt(0).toUpperCase());
}

async function detail(ctx, n) {
  const watch = ctx.activeWallet()?.kind === 'watch';
  await openDialog((dialog, close) => {
    dialog.append(h('div', { className: 'modal-body nft-detail' },
      tile(n),
      h('h2', {}, n.name),
      facts([
        ['Policy', h('button', { className: 'copyable mono', type: 'button', title: 'Copy', onclick: () => copy(n.policyId, 'Policy id copied') }, n.policyId)],
        n.fingerprint ? ['Fingerprint', h('span', { className: 'mono' }, n.fingerprint)] : null,
        n.quantity !== '1' ? ['Quantity', n.quantity] : null,
      ], 'facts stacked'),
      h('div', { className: 'modal-actions' },
        h('button', { className: 'btn btn-ghost', type: 'button', onclick: () => close() }, 'Close'),
        watch ? null : h('a', { className: 'btn btn-primary', href: routeHash('send', null, { unit: n.unit }) }, 'Send'))));
  }, { label: n.name });
  if (location.hash.startsWith('#/nfts/')) history.replaceState(null, '', routeHash('nfts'));
}
