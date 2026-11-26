// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Receive: the account's address with a QR code, and the addresses it has used.

import { h, copy, shorten } from '../kit.js';
import { panel, td } from './ui.js';

let qr = null; // ui/lib/qr.js, loaded once; the page works without it
async function qrSvg(text) {
  try {
    qr ??= await import('../lib/qr.js');
    return qr.toSvg(qr.encode(text, { ecl: 'M' }), { label: 'QR code of the address' });
  } catch { return null; }
}

export async function render(ctx) {
  const addrs = await ctx.call('addresses.get');
  const svg = await qrSvg(addrs.receive);
  const code = h('div', { className: 'qr' });
  // The markup comes from our own encoder: one rect and one path of digits.
  if (svg) code.innerHTML = svg; else code.hidden = true;

  const linked = ctx.state.cardafin?.linked ? ctx.state.cardafin.username : null;
  return h('div', { className: 'stack' },
    h('div', { className: 'page-intro' }, h('h2', {}, 'Receive'), h('p', { className: 'muted' }, ctx.accountLabel())),
    h('section', { className: 'card receive' },
      code,
      h('div', { className: 'receive-main' },
        h('span', { className: 'label' }, 'Your address'),
        h('p', { className: 'addr mono' }, addrs.receive),
        h('div', { className: 'actions' },
          h('button', { className: 'btn btn-primary btn-md', type: 'button', onclick: () => copy(addrs.receive, 'Address copied') }, 'Copy address')),
        linked ? h('p', { className: 'muted small' }, `People on cardafin can also pay @${linked}.`) : null,
        h('p', { className: 'muted small' }, 'Any Cardano asset can be sent to this address. Only send on ', h('b', {}, netName(ctx.state.network)), '.'))),
    panel('Addresses', {},
      h('div', { className: 'table-box' }, h('table', { className: 'data cards addrs' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Address'), h('th', {}, 'Path'), h('th', { className: 'r' }, h('span', { className: 'sr-only' }, 'Copy')))),
        h('tbody', {},
          ...(addrs.used ?? []).map((u) => addrRow(u.address, u.path)),
          addrs.change && !addrs.used?.some((u) => u.address === addrs.change) ? addrRow(addrs.change, 'Change') : null,
          addrs.stake ? addrRow(addrs.stake, 'Stake') : null)))));
}

const netName = (n) => ({ preview: 'Preview', preprod: 'Preprod', dev: 'the dev console', mainnet: 'Mainnet' }[n] ?? n);

const addrRow = (address, path) => h('tr', {},
  td('Address', { className: 'mono small' }, h('span', { title: address }, shorten(address, 20, 10))),
  td('Path', { className: 'mono small muted' }, path),
  td('', { className: 'r' }, h('button', { className: 'btn-quiet link', type: 'button', onclick: () => copy(address, 'Address copied') }, 'Copy')));
