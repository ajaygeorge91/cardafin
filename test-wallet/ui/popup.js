// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The wallet's popup: the wallet and account in use, every wallet with its
// accounts, adding one, and settings — three tabs along the top. Everything
// goes through the background (common.js `wallet`); no key ever reaches this
// page. Anything the background refuses is said, in the red line at the
// bottom, instead of silently doing nothing.

import { addWalletPanel, avatar, copyButton, el, networkName, shorten, sourceLabel, wallet } from './common.js';

const $ = (selector) => document.querySelector(selector);
const VERBS = { sign: 'Signed a message', connect: 'Connected', 'account-key': 'Shared an account key', 'account-keys': 'Shared account keys', 'sign-tx': 'Signed a transaction' };
/** Where each view sits, left to right: moving right slides in from the right. */
const ORDER = { home: 0, wallets: 1, add: 1.5, settings: 2 };
const TAB_OF = { home: 'home', wallets: 'wallets', add: 'wallets', settings: 'settings' };
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
let view = 'home';
let current;
/** Wallets opened in the All wallets list, kept open across redraws. */
const opened = new Set();

// --- saying what went wrong ------------------------------------------------

let toastTimer;
function toast(message) {
  const t = $('#toast');
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 6000);
}
$('#toast').addEventListener('click', () => { $('#toast').hidden = true; });

/** Runs a click's work; a refusal shows in the toast rather than vanishing. */
async function act(fn) {
  try {
    await fn();
  } catch (e) {
    toast(e?.message || String(e));
  }
}

// --- moving between views --------------------------------------------------

function markTabs() {
  const tab = TAB_OF[view];
  const buttons = [...document.querySelectorAll('#tabs button')];
  buttons.forEach((b) => {
    b.classList.toggle('on', b.dataset.view === tab);
    b.setAttribute('aria-selected', String(b.dataset.view === tab));
  });
  $('#tab-ink').style.transform = `translateX(${buttons.findIndex((b) => b.dataset.view === tab) * 100}%)`;
}

/** Show `next`, sliding it in from the side it sits on. Resolves when it has arrived. */
async function go(next) {
  const from = view !== next ? $(`#${view}`) : null;
  const to = $(`#${next}`);
  const dir = ORDER[next] >= ORDER[view] ? 1 : -1;
  view = next;
  markTabs();
  if (!from || from.hidden || still) {
    for (const id of Object.keys(ORDER)) $(`#${id}`).hidden = id !== view;
    return;
  }
  const top = from.offsetTop;
  from.style.cssText = `position:absolute;top:${top}px;left:14px;right:14px;pointer-events:none`;
  to.hidden = false;
  window.scrollTo({ top: 0 });
  const easing = 'cubic-bezier(.22,.8,.24,1)';
  // The old view leaves first and fades quickly; the new one follows it in.
  const out = from.animate([
    { transform: 'translateX(0)', opacity: 1 },
    { transform: `translateX(${-dir * 30}%)`, opacity: 0, offset: 0.55 },
    { transform: `translateX(${-dir * 40}%)`, opacity: 0 },
  ], { duration: 300, easing });
  const into = to.animate([
    { transform: `translateX(${dir * 70}%)`, opacity: 0 },
    { transform: `translateX(${dir * 40}%)`, opacity: 0, offset: 0.2 },
    { transform: 'translateX(0)', opacity: 1 },
  ], { duration: 380, easing: 'ease-out' });
  const gone = out.finished.catch(() => {}).then(() => {
    from.style.cssText = '';
    from.hidden = from.id !== view;
  });
  await Promise.allSettled([gone, into.finished]);
}

/** A ring that draws the eye to what just changed. */
function pulse(node) {
  if (!node) return;
  node.classList.remove('pulse');
  void node.offsetWidth;
  node.classList.add('pulse');
}

/** To All wallets, with the wallet in use (and only it) opened, in view and marked. */
async function toWallets() {
  const active = current?.wallets.find((w) => w.active);
  opened.clear();
  if (active) opened.add(active.id);
  renderWallets(current);
  await go('wallets');
  const card = document.querySelector('.wallet.active');
  card?.scrollIntoView({ block: 'nearest', behavior: still ? 'auto' : 'smooth' });
  pulse(card);
}

/** Back to the Wallet tab after choosing, showing what is now in use. */
async function toHome() {
  await go('home');
  pulse($('#current'));
  pulse($('#account-card'));
}

// --- the Wallet tab --------------------------------------------------------

function renderHome(s) {
  const active = s.wallets.find((w) => w.active);
  $('#current-avatar').replaceChildren(avatar(active ?? { name: s.walletName }));
  $('#current-name').textContent = s.walletName;
  $('#current-kind').textContent = active ? sourceLabel(active) : '';
  const accounts = $('#accounts');
  accounts.hidden = s.walletKind !== 'hd';
  if (s.walletKind === 'hd') {
    const chips = active.accounts.map((a) => {
      const b = el('button', { type: 'button', className: `acct${a.index === s.accountIndex ? ' on' : ''}`, textContent: `Account ${a.index}`, title: a.rewardAddress });
      b.addEventListener('click', () => act(async () => { render(await wallet('selectAccount', a.index)); pulse($('#account-card')); }));
      return b;
    });
    if (active.source !== 'account') {
      const add = el('button', { type: 'button', className: 'acct add', textContent: '+ Account', title: 'The next account of this wallet' });
      add.addEventListener('click', () => act(async () => { render(await wallet('addAccount')); pulse($('#account-card')); }));
      chips.push(add);
    }
    accounts.replaceChildren(...chips);
  }
  $('#account-title').textContent = s.walletKind === 'hd' ? `Account ${s.accountIndex}` : 'Key';
  $('#account-path').textContent = s.accountPath ?? '';
  $('#payment-address').textContent = s.paymentAddress;
  $('#reward-address').textContent = s.rewardAddress;
  $('#copy-payment').replaceChildren(copyButton(s.paymentAddress));
  $('#copy-reward').replaceChildren(copyButton(s.rewardAddress));
  $('#key-details').hidden = s.walletKind !== 'hd';
  if (s.walletKind === 'hd') {
    wallet('exportAccountKey').then((k) => {
      $('#account-xvk').textContent = k.acctXvk;
      $('#copy-xvk').replaceChildren(copyButton(k.acctXvk, 'Copy account key'));
    }).catch(() => {});
  }
  const sites = $('#sites');
  sites.replaceChildren(...s.approvedOrigins.map((origin) => {
    const off = el('button', { className: 'link', type: 'button', textContent: 'Disconnect' });
    off.addEventListener('click', () => act(async () => render(await wallet('disconnect', origin))));
    const keys = s.keyOrigins?.includes(origin) ? el('small', { className: 'muted', textContent: ' · sees account keys' }) : null;
    return el('li', {}, el('span', {}, el('span', { className: 'mono', textContent: origin }), keys), off);
  }));
  $('#no-sites').hidden = s.approvedOrigins.length > 0;
  $('#sites-count').textContent = s.approvedOrigins.length ? String(s.approvedOrigins.length) : '';
}

// --- the All wallets tab ---------------------------------------------------

/** The name, edited where it stands: Enter or leaving the field saves, Esc puts it back. */
function renameInPlace(w, line) {
  const before = [...line.childNodes];
  const input = el('input', { className: 'input rename', value: w.name, maxLength: 40, ariaLabel: `New name for ${w.name}` });
  let done = false;
  const finish = (save) => act(async () => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    if (!save || !name || name === w.name) {
      line.replaceChildren(...before);
      return;
    }
    try {
      render(await wallet('renameWallet', w.id, name));
    } catch (e) {
      line.replaceChildren(...before);
      throw e;
    }
    pulse(document.querySelector(`.wallet[data-id="${CSS.escape(w.id)}"]`));
  });
  // Typing and clicking here are for the field, not for opening or closing the wallet.
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
  line.replaceChildren(input);
  input.focus();
  input.select();
}

function removeConfirm(w, actions) {
  const before = [...actions.childNodes];
  const cancel = el('button', { type: 'button', className: 'mini', textContent: 'Cancel' });
  const sure = el('button', { type: 'button', className: 'mini danger solid', textContent: `Remove “${w.name}”` });
  cancel.addEventListener('click', () => actions.replaceChildren(...before));
  sure.addEventListener('click', () => act(async () => {
    opened.delete(w.id);
    render(await wallet('removeWallet', w.id));
  }));
  const how = w.builtin
    ? 'A test wallet: Add a wallet › Test wallets brings it back.'
    : w.source === 'key' ? 'Only the key itself brings it back.' : `Only its ${w.source === 'phrase' ? 'recovery phrase' : w.source === 'root' ? 'root key' : 'account key'} brings it back.`;
  actions.replaceChildren(el('div', { className: 'confirm' },
    el('p', {}, el('b', { textContent: `Remove “${w.name}” from this browser?` }), ' ', el('span', { className: 'muted', textContent: how })),
    el('div', { className: 'row end' }, cancel, sure)));
  sure.focus();
}

function walletRow(w, s) {
  const card = el('div', { className: `wallet${w.active ? ' active' : ''}${opened.has(w.id) ? ' open' : ''}` });
  card.dataset.id = w.id;
  const name = el('b', { className: 'wname', textContent: w.name });
  const edit = el('button', { type: 'button', className: 'icon', title: 'Rename', ariaLabel: `Rename ${w.name}`, textContent: '✎' });
  const line = el('span', { className: 'name-line' }, name, edit);
  const head = el('div', { className: 'whead', role: 'button', tabIndex: 0, ariaExpanded: String(opened.has(w.id)), ariaLabel: `${w.name}, ${sourceLabel(w)}${w.active ? ', in use' : ''}` },
    avatar(w),
    el('span', { className: 'grow' }, line, el('small', { textContent: sourceLabel(w) })),
    w.active ? el('span', { className: 'in-use', textContent: 'In use' }) : null,
    el('span', { className: 'caret', textContent: '›' }));
  const toggle = () => {
    const open = card.classList.toggle('open');
    head.ariaExpanded = String(open);
    if (open) opened.add(w.id); else opened.delete(w.id);
  };
  head.addEventListener('click', toggle);
  head.addEventListener('keydown', (e) => { if (e.target === head && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggle(); } });
  edit.addEventListener('click', (e) => { e.stopPropagation(); renameInPlace(w, line); });

  // Its accounts: choose one to use.
  const use = (index) => act(async () => {
    render(await wallet('selectWalletAccount', w.id, index));
    await toHome();
  });
  const rows = w.kind === 'hd'
    ? w.accounts.map((a) => {
      const on = w.active && a.index === s.accountIndex;
      const b = el('button', { type: 'button', className: `acct-row${on ? ' on' : ''}` },
        el('span', { textContent: `Account ${a.index}` }), el('code', { textContent: shorten(a.rewardAddress, 14, 6) }), el('span', { className: 'use', textContent: on ? '✓ in use' : 'Use' }));
      b.addEventListener('click', () => use(a.index));
      return b;
    })
    : [(() => {
      const b = el('button', { type: 'button', className: `acct-row${w.active ? ' on' : ''}` }, el('span', { textContent: 'Key' }), el('code', { textContent: shorten(w.accounts[0]?.rewardAddress ?? '', 14, 6) }), el('span', { className: 'use', textContent: w.active ? '✓ in use' : 'Use' }));
      b.addEventListener('click', () => use(undefined));
      return b;
    })()];
  const actions = el('div', { className: 'row wallet-actions' });
  if (w.source === 'phrase' || w.source === 'root') {
    const more = el('button', { type: 'button', className: 'mini', textContent: '+ Account' });
    more.addEventListener('click', () => act(async () => {
      if (!w.active) await wallet('selectWallet', w.id);
      render(await wallet('addAccount'));
    }));
    actions.append(more);
  }
  const remove = el('button', { type: 'button', className: 'mini danger', textContent: 'Remove…' });
  remove.addEventListener('click', () => removeConfirm(w, actions));
  actions.append(el('span', { className: 'grow' }), remove);
  card.append(head, el('div', { className: 'wbody' }, el('div', {}, el('div', { className: 'acct-list' }, ...rows), actions)));
  return card;
}

function renderWallets(s) {
  $('#wallet-list').replaceChildren(...s.wallets.map((w) => walletRow(w, s)));
}

// --- Settings --------------------------------------------------------------

function renderSettings(s) {
  $('#network').value = String(s.networkId);
  $('#activity').replaceChildren(...s.activity.slice(0, 10).map((entry) => el('li', {},
    el('span', {}, el('span', { className: entry.outcome === 'approved' ? 'approved' : 'declined', textContent: entry.outcome === 'approved' ? '✓ ' : '✗ ' }), `${VERBS[entry.kind] ?? entry.kind} · ${shorten(entry.origin, 24, 0)}`),
    el('span', { className: 'when', textContent: new Date(entry.at).toLocaleTimeString() }))));
  $('#no-activity').hidden = s.activity.length > 0;
}

// --- drawing it all --------------------------------------------------------

function render(s) {
  const had = current?.hasKey;
  current = s;
  const badge = $('#network-badge');
  badge.textContent = networkName(s.networkId).toUpperCase();
  badge.classList.toggle('mainnet', s.networkId === 1);
  $('#tabs').hidden = !s.hasKey;
  $('#empty').hidden = s.hasKey;
  if (!s.hasKey) {
    for (const id of Object.keys(ORDER)) $(`#${id}`).hidden = true;
    addWalletPanel($('#empty'), (next) => { render(next); go('home'); });
    return;
  }
  renderHome(s);
  renderWallets(s);
  renderSettings(s);
  if (!had) {
    view = 'home';
    for (const id of Object.keys(ORDER)) $(`#${id}`).hidden = id !== view;
    markTabs();
  }
}

for (const b of document.querySelectorAll('#tabs button')) {
  b.addEventListener('click', () => (b.dataset.view === 'wallets' ? toWallets() : go(b.dataset.view)));
}
$('#current').addEventListener('click', () => toWallets());
$('#to-add').addEventListener('click', () => {
  addWalletPanel($('#add-panel'), (next) => { render(next); toHome(); });
  go('add');
});
$('#add-back').addEventListener('click', () => go('wallets'));
$('#network').addEventListener('change', (event) => act(async () => render(await wallet('setNetwork', Number(event.target.value)))));
$('#version').textContent = `Version ${chrome.runtime.getManifest().version}`;

await act(async () => render(await wallet('status')));
