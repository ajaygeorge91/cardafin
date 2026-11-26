// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Address book: people you pay, by bech32 address or @username.

import { h, shorten, copy, toast, errorText } from '../kit.js';
import { recipientError, routeHash } from './logic.js';
import { busy, empty, panel, td } from './ui.js';

export async function render(ctx) {
  const { entries } = await ctx.call('addressBook.list');
  const watch = ctx.activeWallet()?.kind === 'watch';

  const name = h('input', { className: 'input', id: 'ab-name', autocomplete: 'off', required: true, maxLength: 60 });
  const address = h('input', { className: 'input mono-input', id: 'ab-address', autocomplete: 'off', spellcheck: false, required: true, placeholder: 'addr… or @username' });
  const err = h('p', { className: 'error-text', role: 'alert' });
  const add = h('button', { className: 'btn btn-primary btn-md', type: 'submit' }, 'Add');
  const form = h('form', { className: 'ab-form' },
    h('div', { className: 'field' }, h('label', { htmlFor: 'ab-name' }, 'Name'), name),
    h('div', { className: 'field grow' }, h('label', { htmlFor: 'ab-address' }, 'Address or @username'), address),
    add);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    const problem = !name.value.trim() ? 'Give it a name.' : recipientError(address.value);
    if (problem) { err.textContent = problem; return; }
    busy(add, true);
    try { await ctx.call('addressBook.add', { name: name.value.trim(), address: address.value.trim() }); toast('Added'); ctx.refresh(); } catch (x) { err.textContent = errorText(x); busy(add, false); }
  });

  const list = entries.length
    ? h('div', { className: 'table-box' }, h('table', { className: 'data cards book' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'Address'), h('th', { className: 'r' }, h('span', { className: 'sr-only' }, 'Actions')))),
      h('tbody', {}, ...entries.map((e) => h('tr', {},
        td('Name', {}, h('b', {}, e.name)),
        td('Address', { className: 'mono small' }, h('button', { className: 'copyable', type: 'button', title: `${e.address} — copy`, onclick: () => copy(e.address, 'Address copied') }, e.address.startsWith('@') ? e.address : shorten(e.address, 16, 8))),
        td('', { className: 'r nowrap' },
          watch ? null : h('a', { className: 'link', href: routeHash('send', null, { to: e.address }) }, 'Send'),
          h('button', {
            className: 'btn-quiet link danger', type: 'button', 'aria-label': `Remove ${e.name}`,
            onclick: async () => {
              if (!confirm(`Remove ${e.name} from the address book?`)) return;
              try { await ctx.call('addressBook.remove', { id: e.id }); ctx.refresh(); } catch (x) { toast(errorText(x), { error: true }); }
            },
          }, 'Remove')))))))
    : h('div', { className: 'pad' }, empty('No one yet. Add the people you pay often.'));

  return h('div', { className: 'stack' },
    h('div', { className: 'page-intro' }, h('h2', {}, 'Address book')),
    panel('Add someone', { flush: false }, form, err),
    panel('Saved', {}, list));
}
