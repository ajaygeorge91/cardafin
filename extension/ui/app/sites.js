// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Connected sites: who may call the CIP-30 API, and a way to take it back.

import { h, toast, errorText } from '../kit.js';
import { NETWORK_NAMES, whenText } from './logic.js';
import { busy, empty, panel, td } from './ui.js';

export async function render(ctx) {
  const { sites } = await ctx.call('sites.list');
  const body = sites.length
    ? h('div', { className: 'table-box' }, h('table', { className: 'data cards sites' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Site'), h('th', {}, 'Networks'), h('th', {}, 'Account'), h('th', {}, 'Connected'), h('th', { className: 'r' }, h('span', { className: 'sr-only' }, 'Actions')))),
      h('tbody', {}, ...sites.map((s) => h('tr', {},
        td('Site', {}, h('b', { className: 'wrap-any' }, s.origin)),
        td('Networks', {}, h('span', { className: 'tags' }, ...(s.networks ?? []).map((n) => h('span', { className: 'tag' }, NETWORK_NAMES[n] ?? n)))),
        td('Account', {}, typeof s.account === 'string' ? s.account : s.account?.name ?? `Account ${s.account}`),
        td('Connected', { className: 'muted nowrap' }, s.connectedAt ? whenText(s.connectedAt) : '—'),
        td('', { className: 'r' }, h('button', {
          className: 'btn btn-danger btn-sm', type: 'button',
          onclick: async (e) => {
            busy(e.currentTarget, true);
            try { await ctx.call('sites.revoke', { origin: s.origin }); toast(`Disconnected ${new URL(s.origin).host}`); ctx.refresh(); } catch (x) { toast(errorText(x), { error: true }); ctx.refresh(); }
          },
        }, 'Disconnect')))))))
    : h('div', { className: 'pad' }, empty('No site is connected. A site asks when it wants to use this wallet.'));
  return h('div', { className: 'stack' },
    h('div', { className: 'page-intro' }, h('h2', {}, 'Connected sites'), h('p', { className: 'muted' }, 'These sites can see your addresses and ask you to sign. Every signature still needs your password.')),
    panel('Sites', {}, body));
}
