// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Pieces the full view's pages share: dialogs, the password step, asset marks,
// amounts, the search box, empty and error states.

import { h, formatQuantity, errorText } from '../kit.js';
import { explorerTxUrl } from './logic.js';

/** Open a <dialog class="modal">; build(dialog, close) fills it. Resolves to the value given to close(). */
export function openDialog(build, { wide = false, label } = {}) {
  return new Promise((resolve) => {
    const dialog = h('dialog', { className: `modal${wide ? ' modal-wide' : ''}`, 'aria-label': label });
    let value = null;
    const close = (v = null) => { value = v; dialog.close(); };
    const onHash = () => close();
    addEventListener('hashchange', onHash);
    dialog.addEventListener('close', () => { removeEventListener('hashchange', onHash); dialog.remove(); resolve(value); });
    dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });
    build(dialog, close);
    document.body.append(dialog);
    dialog.showModal();
  });
}

/** A password field with its label. */
export function passwordField(id = 'pw', label = 'Password') {
  const input = h('input', { className: 'input', id, type: 'password', autocomplete: 'current-password', required: true });
  return { input, el: h('div', { className: 'field' }, h('label', { htmlFor: id }, label), input) };
}

/**
 * Ask for the password and run action(password). Wrong passwords keep the dialog open.
 * Resolves to action's result, or null when the person cancels.
 */
export function askPassword({ title, text, confirm = 'Confirm', action, danger = false }) {
  return openDialog((dialog, close) => {
    const pw = passwordField('ask-pw');
    const err = h('p', { className: 'error-text', role: 'alert' });
    const go = h('button', { className: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, type: 'submit' }, confirm);
    const form = h('form', { method: 'dialog' },
      h('h2', {}, title),
      text ? h('p', { className: 'muted' }, text) : null,
      pw.el, err,
      h('div', { className: 'modal-actions' },
        h('button', { className: 'btn btn-ghost', type: 'button', onclick: () => close() }, 'Cancel'), go));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      busy(go, true);
      try { close(await action(pw.input.value)); } catch (x) { err.textContent = errorText(x); pw.input.select(); } finally { busy(go, false); }
    });
    dialog.append(form);
    queueMicrotask(() => pw.input.focus());
  }, { label: title });
}

/** Show a spinner in a button while work runs. */
export function busy(button, on) {
  if (on) {
    button.disabled = true;
    button.dataset.label ??= button.textContent;
    button.replaceChildren(h('span', { className: 'spinner', 'aria-hidden': 'true' }), button.dataset.label);
  } else {
    button.disabled = false;
    if (button.dataset.label) button.textContent = button.dataset.label;
  }
}

/** The round mark of an asset: its image, ₳, or its first letter. */
export function assetMark(asset, { big = false } = {}) {
  const cls = `asset-mark${asset.isNft ? ' nft' : ''}${big ? ' big' : ''}`;
  if (asset.image && /^(https?:|data:image\/)/.test(asset.image)) return h('span', { className: cls }, h('img', { src: asset.image, alt: '', loading: 'lazy' }));
  const letter = asset.unit === 'lovelace' ? '₳' : (asset.ticker || asset.name || '?').trim().charAt(0).toUpperCase();
  return h('span', { className: cls, 'aria-hidden': 'true' }, letter);
}

/** '4,581.09 ADA' — an amount with its asset's name. */
export const amount = (quantity, decimals, name, opts) => `${formatQuantity(quantity, decimals, opts)}${name ? ` ${name}` : ''}`;
export const ada = (lovelace, opts) => amount(lovelace, 6, 'ADA', opts);

/** A filter / search box like the design's. */
export function searchBox({ placeholder = 'Filter', label = placeholder, oninput, value = '' }) {
  const input = h('input', { type: 'search', placeholder, 'aria-label': label, value, oninput: (e) => oninput(e.target.value) });
  const icon = h('span', { className: 'search-icon', 'aria-hidden': 'true' });
  icon.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
  return { input, el: h('label', { className: 'search' }, icon, input) };
}

/** A section with a title row (and optional tools on the right). */
export function panel(title, { tools, flush = true, id } = {}, ...body) {
  return h('section', { className: `panel${flush ? ' flush' : ''}`, id },
    h('div', { className: 'panel-head' }, h('h2', {}, title), tools ?? null),
    ...body);
}

export const empty = (text, ...more) => h('div', { className: 'empty' }, h('p', {}, text), ...more);
export const failed = (e) => h('div', { className: 'notice warn', role: 'alert' }, h('span', {}, errorText(e)));
export const loading = () => h('div', { className: 'loading', 'aria-busy': 'true' }, h('span', { className: 'spinner', 'aria-hidden': 'true' }), 'Loading');

/** A description list of label / value pairs. */
export function facts(pairs, className = 'facts') {
  return h('dl', { className }, ...pairs.filter(Boolean).map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v))));
}

/** A labelled cell for tables that stack into cards on narrow screens. */
export const td = (label, props, ...children) => h('td', { ...props, dataset: { label } }, ...children);

/** The last step of a signed change: what happened, the hash, a link to an explorer. */
export function doneBody(ctx, title, hash, close) {
  const url = explorerTxUrl(ctx.state.network, hash, ctx.state.settings?.devServer);
  return h('div', { className: 'modal-body done' },
    h('h2', {}, title),
    h('p', { className: 'muted' }, 'Submitted. It shows in Activity once the network includes it.'),
    h('p', { className: 'mono small wrap-any' }, hash),
    h('div', { className: 'modal-actions' },
      url ? h('a', { className: 'btn btn-ghost', href: url, target: '_blank', rel: 'noopener' }, 'View on explorer') : null,
      h('button', { className: 'btn btn-primary', type: 'button', onclick: () => close(true) }, 'Done')));
}
