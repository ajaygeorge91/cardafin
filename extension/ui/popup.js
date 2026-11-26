// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The toolbar popup: first run, unlock, and home (assets, NFTs, activity),
// with Send, Receive and Stake as screens inside it. Everything goes through
// call() — the message API in extension/ARCHITECTURE.md.

import { call, $, h, formatQuantity, shorten, toast, copy, errorText } from './kit.js';
import { icon, mark, openTab } from './lib/icons.js';
import { parseAmount } from './lib/amount.js';
import {
  NETWORKS, networkLabel, isTestNetwork, recipientKind, addressNetworkMismatch, activityTitle, when,
  explorerTxUrl, assetMark, shortId, notificationText,
} from './lib/present.js';
import { encode, toSvg } from './lib/qr.js';

const app = $('#app');
let state; // state.get()
let data = {}; // portfolio, addresses, activity, notifications for the active account
let tab = 'assets';

const ADA = { unit: 'lovelace', name: 'ADA', ticker: 'ADA', decimals: 6 };
const fmtAda = (q) => `${formatQuantity(q, 6)} ADA`;

function show(...nodes) {
  closeOverlays();
  app.replaceChildren(...nodes);
}

function closeOverlays() {
  document.querySelectorAll('.sheet, .menu').forEach((el) => el.remove());
}

const activeWallet = () => state.wallets.find((w) => w.id === state.active?.walletId) ?? state.wallets[0];
const activeAccount = () => {
  const w = activeWallet();
  return w?.accounts.find((a) => a.index === state.active?.account) ?? w?.accounts[0];
};
const isWatch = () => activeWallet()?.kind === 'watch';

/** Run fn; on LOCKED go back to the unlock screen. Returns undefined on LOCKED. */
async function guarded(fn) {
  try {
    return await fn();
  } catch (e) {
    if (e?.code === 'LOCKED') { await route(); return undefined; }
    throw e;
  }
}

// --- routing ----------------------------------------------------------------------------

async function route() {
  try {
    state = await call('state.get');
  } catch (e) {
    show(h('div', { className: 'center' }, h('p', { className: 'error-text' }, errorText(e))));
    return;
  }
  if (state.status === 'new') return firstRun();
  if (state.status === 'locked') return unlock();
  return home();
}

function firstRun() {
  show(h('div', { className: 'center' },
    h('div', { className: 'center-top' },
      mark(56),
      h('h1', {}, 'Cardafin Wallet'),
      h('p', {}, 'A Cardano wallet, linked to your cardafin profile.')),
    h('div', { className: 'stack' },
      h('button', { type: 'button', className: 'btn btn-primary btn-block', onclick: () => openTab('welcome.html') }, 'Create a wallet'),
      h('button', { type: 'button', className: 'btn btn-ghost btn-block', onclick: () => openTab('welcome.html#import') }, 'Import a recovery phrase'))));
}

function unlock() {
  const pw = h('input', { id: 'pw', type: 'password', className: 'input', autocomplete: 'current-password', required: true });
  const err = h('p', { className: 'form-error', role: 'alert' });
  const go = h('button', { type: 'submit', className: 'btn btn-primary btn-block' }, 'Unlock');
  const form = h('form', {
    className: 'stack',
    onsubmit: async (ev) => {
      ev.preventDefault();
      if (!pw.value) { err.textContent = 'Enter your password.'; return; }
      go.disabled = true;
      err.textContent = '';
      try {
        await call('vault.unlock', { password: pw.value });
        pw.value = '';
        await route();
      } catch (e) {
        err.textContent = e?.code === 'BAD_PASSWORD' ? 'That password is not right.' : errorText(e);
        pw.select();
      } finally {
        go.disabled = false;
      }
    },
  }, h('label', { htmlFor: 'pw' }, 'Password'), pw, err, go);
  const mins = state.settings?.autoLockMinutes ?? 15;
  show(h('div', { className: 'center' },
    h('div', { className: 'center-top' }, mark(56), h('h1', {}, 'Cardafin Wallet'), h('p', {}, `Locked after ${mins} minutes idle.`)),
    form,
    h('button', { type: 'button', className: 'link-btn', onclick: () => openTab('welcome.html#restore') }, 'Forgot it? Restore from recovery phrase')));
  pw.focus();
}

// --- home -------------------------------------------------------------------------------

async function home() {
  const list = h('div', { className: 'list', id: 'list' }, h('div', { className: 'skeleton' }), h('div', { className: 'skeleton' }), h('div', { className: 'skeleton' }));
  const top = h('section', { className: 'home-top' }, addressChip(null), actions());
  const strip = h('div', { id: 'strip' });
  show(h('div', { className: 'screen home' }, homeHead(), strip, top, tabs(), list));

  const [portfolio, addresses, activity, notes] = await Promise.allSettled([
    guarded(() => call('portfolio.get')),
    guarded(() => call('addresses.get')),
    guarded(() => call('activity.list', {})),
    state.cardafin?.linked ? guarded(() => call('cardafin.notifications')) : Promise.resolve(null),
  ]);
  if (state.status !== 'unlocked' || !app.contains(list)) return; // routed elsewhere meanwhile
  data = {
    portfolio: portfolio.value, portfolioError: portfolio.reason,
    addresses: addresses.value,
    activity: activity.value, activityError: activity.reason,
    notifications: notes.value,
  };
  top.firstChild.replaceWith(addressChip(data.addresses?.receive));
  strip.replaceWith(cardafinStrip());
  renderList();
}

function homeHead() {
  const w = activeWallet();
  const a = activeAccount();
  return h('header', { className: 'home-head' },
    h('button', { type: 'button', className: 'acct-btn', 'aria-label': 'Switch wallet or account', 'aria-haspopup': 'dialog', onclick: walletSheet },
      h('span', { className: `acct-mark${w?.kind === 'watch' ? ' watch' : ''}` }, (w?.name ?? '?').charAt(0).toUpperCase()),
      h('span', { className: 'acct-names' }, h('b', {}, w?.name ?? 'Wallet'), h('span', {}, w?.kind === 'watch' ? 'Watch-only' : a?.name ?? '')),
      icon('chevron', { size: 16 })),
    networkTag(),
    h('button', { type: 'button', className: 'icon-btn sm', 'aria-label': 'Open full view', title: 'Open full view', onclick: () => openTab('app.html') }, icon('expand', { size: 18 })));
}

function networkTag() {
  const wrap = h('div', { className: 'net-wrap' });
  const btn = h('button', {
    type: 'button',
    className: `net-tag${isTestNetwork(state.network) ? ' test' : ''}`,
    'aria-haspopup': 'menu',
    'aria-expanded': 'false',
    onclick: (ev) => {
      ev.stopPropagation();
      if (wrap.querySelector('.menu')) { closeOverlays(); btn.setAttribute('aria-expanded', 'false'); return; }
      closeOverlays();
      btn.setAttribute('aria-expanded', 'true');
      wrap.append(networkMenu());
    },
  }, networkLabel(state.network), icon('chevron', { size: 12, width: 2.5 }));
  wrap.append(btn);
  return wrap;
}

function networkMenu() {
  const menu = h('div', { className: 'menu', role: 'menu' });
  for (const n of NETWORKS) {
    const locked = n.id === 'mainnet' && !state.settings?.mainnetEnabled;
    const current = n.id === state.network;
    menu.append(h('button', {
      type: 'button', role: 'menuitemradio', 'aria-checked': String(current), disabled: locked,
      onclick: async () => {
        closeOverlays();
        if (current) return;
        try {
          await call('network.set', { network: n.id });
          await route();
        } catch (e) {
          toast(e?.code === 'MAINNET_DISABLED' ? 'Turn on Mainnet in Settings first.' : errorText(e), { error: true });
        }
      },
    }, h('span', {}, n.label, locked ? h('small', {}, 'Turn on in Settings') : null), current ? icon('check', { size: 16 }) : null));
  }
  setTimeout(() => document.addEventListener('click', function off(ev) {
    if (!menu.contains(ev.target)) { menu.remove(); document.removeEventListener('click', off); }
  }), 0);
  return menu;
}

function cardafinStrip() {
  const c = state.cardafin;
  if (!c?.linked) return h('div', { id: 'strip', hidden: true });
  const items = data.notifications?.items ?? [];
  const href = items[0]?.href ?? c.server;
  return h('button', {
    type: 'button', id: 'strip', className: 'cf-strip',
    onclick: () => { if (/^https?:/.test(href ?? '')) openTab(href); },
  },
  h('span', { className: 'avatar' }, (c.username ?? '?').charAt(0).toUpperCase()),
  h('span', { className: 'grow' }, 'On cardafin as ', h('b', {}, `@${c.username}`)),
  items.length ? h('span', { className: 'count' }, notificationText(items.length)) : null);
}

function addressChip(address) {
  if (!address) return h('span', { className: 'addr-chip', 'aria-hidden': 'true' }, h('span', { className: 'mono' }, '…'));
  return h('button', {
    type: 'button', className: 'addr-chip', title: 'Copy your receive address',
    onclick: () => copy(address, 'Address copied'),
  }, h('span', { className: 'mono' }, shorten(address, 14, 8)), icon('copy'));
}

function actions() {
  const watch = isWatch();
  return h('div', { className: 'actions3' },
    h('button', { type: 'button', className: 'act', disabled: watch, title: watch ? 'A watch-only wallet cannot send' : null, onclick: () => send() }, icon('send'), 'Send'),
    h('button', { type: 'button', className: 'act', onclick: receive }, icon('receive'), 'Receive'),
    h('button', { type: 'button', className: 'act', onclick: stake }, icon('stake'), 'Stake'));
}

function tabs() {
  const nav = h('nav', { className: 'tabs', role: 'tablist', 'aria-label': 'Wallet' });
  for (const [id, label] of [['assets', 'Assets'], ['nfts', 'NFTs'], ['activity', 'Activity']]) {
    nav.append(h('button', {
      type: 'button', className: 'tab', role: 'tab', 'aria-selected': String(tab === id), 'aria-controls': 'list', dataset: { tab: id },
      onclick: () => {
        tab = id;
        nav.querySelectorAll('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === id)));
        renderList();
      },
    }, label));
  }
  return nav;
}

function renderList() {
  const list = document.getElementById('list');
  if (!list) return;
  list.scrollTop = 0;
  if (tab === 'assets') list.replaceChildren(...assetRows());
  else if (tab === 'nfts') list.replaceChildren(nftGrid());
  else list.replaceChildren(...activityRows());
}

function assetRows() {
  if (data.portfolioError) return [h('p', { className: 'empty' }, errorText(data.portfolioError))];
  const assets = (data.portfolio?.assets ?? []).filter((a) => !a.isNft);
  if (!assets.length) return [h('p', { className: 'empty' }, 'Nothing here yet. Receive to get started.')];
  return assets.map((a) => h('div', { className: 'item' },
    h('span', { className: 'asset-mark' }, assetMark(a)),
    h('span', { className: 'grow' }, h('b', {}, a.unit === 'lovelace' ? 'ADA' : a.name || a.ticker), h('span', {}, assetSub(a))),
    h('span', { className: 'amt' }, formatQuantity(a.quantity, a.decimals ?? 0))));
}

function assetSub(a) {
  if (a.unit === 'lovelace') {
    const spendable = data.portfolio?.lovelace?.spendable;
    return spendable ? `${formatQuantity(spendable, 6)} spendable` : 'Cardano';
  }
  const label = a.ticker && a.ticker !== a.name ? a.ticker : 'Token';
  return `${label} · ${shortId(a.policyId)}`;
}

function nftTile(a) {
  const tile = h('div', { className: 'nft-tile' }, (a.name || '?').charAt(0).toUpperCase());
  if (a.image && /^(https?:|data:image\/)/.test(a.image)) {
    const img = h('img', { src: a.image, alt: '', loading: 'lazy', referrerPolicy: 'no-referrer' });
    img.addEventListener('error', () => img.remove());
    img.addEventListener('load', () => { tile.textContent = ''; tile.append(img); });
  }
  return tile;
}

function nftGrid() {
  if (data.portfolioError) return h('p', { className: 'empty' }, errorText(data.portfolioError));
  const nfts = (data.portfolio?.assets ?? []).filter((a) => a.isNft);
  if (!nfts.length) return h('p', { className: 'empty' }, 'No NFTs on this account.');
  return h('div', { className: 'nft-grid' }, nfts.map((a) => h('div', { className: 'nft', title: a.name }, nftTile(a), h('span', {}, a.name))));
}

function deltaText(d) {
  return `${formatQuantity(d.quantity, d.decimals ?? 0, { signed: true })} ${d.name}`;
}

function activityRows() {
  if (data.activityError) return [h('p', { className: 'empty' }, errorText(data.activityError))];
  const items = data.activity?.items ?? [];
  if (!items.length) return [h('p', { className: 'empty' }, 'No activity yet.')];
  const rows = items.map((x) => {
    const deltas = x.deltas ?? [];
    const shown = deltas.slice(0, 2);
    const url = explorerTxUrl(state.network, x.hash, state.settings?.devServer);
    return h('button', { type: 'button', className: 'item act-item', title: 'View in explorer', onclick: () => url && openTab(url) },
      h('span', { className: 'grow' }, h('b', {}, activityTitle(x)), h('span', {}, when(x.at))),
      h('span', { className: 'deltas' }, shown.map((d) => h('span', {}, deltaText(d))), deltas.length > 2 ? h('small', {}, `+${deltas.length - 2} more`) : null));
  });
  if (data.activity?.next) {
    const more = h('button', {
      type: 'button', className: 'more',
      onclick: async () => {
        more.disabled = true;
        try {
          const page = await guarded(() => call('activity.list', { before: data.activity.next }));
          if (!page) return;
          data.activity = { items: [...data.activity.items, ...page.items], next: page.next };
          renderList();
        } catch (e) { toast(errorText(e), { error: true }); more.disabled = false; }
      },
    }, 'Show more');
    rows.push(more);
  }
  return rows;
}

// --- the wallet / account sheet ---------------------------------------------------------------

function sheet(title, body, foot) {
  const panel = h('div', { className: 'sheet-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { className: 'sheet-head' }, h('h2', {}, title),
      h('button', { type: 'button', className: 'icon-btn sm', 'aria-label': 'Close', onclick: () => el.remove() }, icon('close', { size: 18 }))),
    h('div', { className: 'sheet-body' }, body),
    foot ? h('div', { className: 'sheet-foot' }, foot) : null);
  const el = h('div', { className: 'sheet', onclick: (ev) => { if (ev.target === el) el.remove(); } }, panel);
  el.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') el.remove(); });
  closeOverlays();
  app.append(el);
  panel.querySelector('button')?.focus();
  return el;
}

function walletSheet() {
  const groups = state.wallets.map((w) => h('div', { className: 'wallet-group' },
    h('h3', {}, w.name, w.kind === 'watch' ? h('span', { className: 'tag' }, 'Watch-only') : null),
    w.accounts.map((a) => {
      const current = w.id === state.active?.walletId && a.index === state.active?.account;
      return h('button', {
        type: 'button', className: 'acct-row', 'aria-current': String(current),
        onclick: async () => {
          if (current) { closeOverlays(); return; }
          try {
            await call('active.set', { walletId: w.id, account: a.index });
            await route();
          } catch (e) { toast(errorText(e), { error: true }); }
        },
      }, h('span', { className: 'grow' }, w.kind === 'watch' ? 'Watch-only' : a.name), current ? icon('check', { size: 16 }) : null);
    })));
  sheet('Wallets', groups, [
    h('button', { type: 'button', className: 'btn btn-ghost btn-sm', onclick: () => openTab('welcome.html') }, 'Add a wallet'),
    h('button', {
      type: 'button', className: 'btn btn-ghost btn-sm',
      onclick: async () => { await call('vault.lock').catch(() => {}); await route(); },
    }, icon('lock', { size: 16 }), 'Lock'),
  ]);
}

// --- shared screen parts -----------------------------------------------------------------------

function screenHead(title, { back = home, sub } = {}) {
  return h('header', { className: 'screen-head' },
    h('button', { type: 'button', className: 'icon-btn', 'aria-label': 'Back', onclick: back }, icon('back')),
    h('h1', {}, title),
    sub ? h('span', { className: 'sub' }, sub) : null);
}

const fromLine = () => `from ${activeWallet()?.name} · ${activeAccount()?.name}`;

/** Children that may be null or false, for DOM methods that would print "null". */
const fill = (...items) => items.flat().filter((x) => x !== null && x !== undefined && x !== false);

/**
 * A screen that ends in a signature: what happens above, and the password, any
 * error and the button pinned in the foot so they are always in view.
 * onSign(password) resolves to a tx hash or throws { code, message }.
 */
function signScreen({ title, back, sub, body, action, busyLabel, doneTitle, doneBack = home, onSign }) {
  const pw = h('input', { id: 'pw', type: 'password', className: 'input sm', autocomplete: 'current-password', placeholder: 'Password', 'aria-label': 'Password' });
  const err = h('p', { className: 'form-error', role: 'alert' });
  const go = h('button', { type: 'submit', className: 'btn btn-primary' }, action);
  const form = h('form', {
    className: 'screen',
    onsubmit: async (ev) => {
      ev.preventDefault();
      if (!pw.value) { err.textContent = 'Enter your password to sign.'; pw.focus(); return; }
      busy(go, true, busyLabel);
      err.textContent = '';
      try {
        const hash = await onSign(pw.value);
        pw.value = '';
        doneScreen(doneTitle, hash, doneBack);
      } catch (e) {
        busy(go, false);
        err.textContent = errorFor(e);
        pw.select();
      }
    },
  },
  screenHead(title, { back, sub }),
  h('div', { className: 'screen-body' }, body),
  h('div', { className: 'screen-foot' }, pw, err, go));
  show(form);
  pw.focus();
}

function busy(btn, on, label) {
  btn.disabled = on;
  if (on) { btn.dataset.label = btn.textContent; btn.replaceChildren(h('span', { className: 'spinner', 'aria-hidden': 'true' }), label ?? btn.textContent); }
  else if (btn.dataset.label) btn.textContent = btn.dataset.label;
}

function doneScreen(title, hash, back = home) {
  const url = explorerTxUrl(state.network, hash, state.settings?.devServer);
  show(h('div', { className: 'screen' },
    h('div', { className: 'screen-body', style: 'justify-content:center;align-items:stretch' },
      h('div', { className: 'center-top' }, h('span', { className: 'done-mark' }, icon('check', { size: 28 })), h('h1', {}, title),
        h('p', {}, 'Submitted. It settles in about 20 seconds.')),
      h('div', { className: 'group' }, h('h2', {}, 'Transaction'),
        h('div', { className: 'hash-box' }, h('span', { className: 'mono' }, hash),
          h('button', { type: 'button', className: 'icon-btn sm', 'aria-label': 'Copy transaction hash', onclick: () => copy(hash, 'Hash copied') }, icon('copy', { size: 16 })))),
      url ? h('button', { type: 'button', className: 'btn btn-ghost', onclick: () => openTab(url) }, icon('external', { size: 16 }), 'View in explorer') : null),
    h('div', { className: 'screen-foot' }, h('button', { type: 'button', className: 'btn btn-primary', onclick: back }, 'Done'))));
}

const errorFor = (e) => (e?.code === 'BAD_PASSWORD' ? 'That password is not right.' : errorText(e));

// --- send -----------------------------------------------------------------------------------------

const sendState = { to: '', rows: [], quote: null };

async function send(startUnit) {
  if (isWatch()) return;
  sendState.to = '';
  sendState.rows = [{ unit: startUnit ?? 'lovelace', text: '' }];
  sendState.quote = null;
  if (!data.portfolio) data.portfolio = await guarded(() => call('portfolio.get'));
  sendState.book = (await guarded(() => call('addressBook.list')).catch(() => null))?.entries ?? [];
  sendForm();
}

const assetByUnit = (unit) => (data.portfolio?.assets ?? []).find((a) => a.unit === unit) ?? (unit === 'lovelace' ? ADA : null);
const available = (unit) => (unit === 'lovelace' ? data.portfolio?.lovelace?.spendable ?? assetByUnit(unit)?.quantity : assetByUnit(unit)?.quantity) ?? '0';
const assetLabel = (a) => (a.unit === 'lovelace' ? 'ADA' : a.ticker || a.name);

function sendForm() {
  const to = h('input', { id: 'to', className: 'input sm', value: sendState.to, autocomplete: 'off', spellcheck: false, placeholder: 'Address, @username or email' });
  const toHint = h('div', { className: 'field-hint', id: 'to-hint' });
  const suggest = h('div', { className: 'suggest' });
  const rowsBox = h('div', { className: 'group' });
  const facts = h('dl', { className: 'facts', hidden: true });
  const err = h('p', { className: 'form-error', role: 'alert' });
  const review = h('button', { type: 'button', className: 'btn btn-primary', disabled: true }, 'Review');

  let timer;
  let seq = 0;

  function toState() {
    const t = to.value.trim();
    const kind = recipientKind(t);
    if (kind === 'empty') return { ok: false, hint: '' };
    if (kind === 'address') {
      const mismatch = addressNetworkMismatch(t, state.network);
      return mismatch ? { ok: false, hint: mismatch, cls: 'bad' } : { ok: true, hint: '' };
    }
    if (kind === 'username' || kind === 'email') {
      if (!state.cardafin?.linked) return { ok: false, hint: 'Link cardafin in Settings to pay a username or email.', cls: 'warn' };
      return { ok: true, hint: 'via cardafin · a one-time address made for this payment', avatar: t.replace(/^@/, '').charAt(0).toUpperCase() };
    }
    if (kind === 'handle') return { ok: false, hint: '$handles are not supported yet.', cls: 'warn' };
    return { ok: false, hint: 'Not an address, @username or email.', cls: 'bad' };
  }

  function renderHint(s) {
    toHint.className = `field-hint${s.cls ? ` ${s.cls}` : ''}`;
    toHint.replaceChildren(...(s.avatar ? [h('span', { className: 'avatar' }, s.avatar)] : []), s.hint ?? '');
    toHint.hidden = !s.hint;
    const q = sendState.quote;
    if (s.ok && q && q.to?.via === 'cardafin') {
      toHint.replaceChildren(h('span', { className: 'avatar' }, (q.to.display ?? '?').replace(/^@/, '').charAt(0).toUpperCase()),
        `${q.to.display} via cardafin · a one-time address made for this payment`);
    }
  }

  function renderSuggest() {
    const t = to.value.trim().toLowerCase();
    const matches = sendState.book.filter((b) => !t || (b.name.toLowerCase().includes(t) || b.address.toLowerCase().includes(t)) && b.address.toLowerCase() !== t);
    suggest.replaceChildren(...matches.slice(0, 6).map((b) => h('button', {
      type: 'button', title: b.address,
      onclick: () => { to.value = b.address; sendState.to = b.address; changed(); },
    }, b.name)));
    suggest.hidden = !matches.length || recipientKind(t) === 'address';
  }

  function rowEl(row, i) {
    const a = assetByUnit(row.unit) ?? { unit: row.unit, name: '?', decimals: 0 };
    const avail = available(row.unit);
    const single = a.isNft && avail === '1'; // a one-of-one NFT: the amount is 1, nothing to type
    const sub = h('span');
    const box = h('div', { className: 'send-asset' });
    const judge = () => {
      row.parsed = single ? { quantity: '1' } : parseAmount(row.text, a.decimals ?? 0, avail);
      const bad = !!row.parsed.error;
      sub.className = bad ? 'err' : '';
      sub.textContent = bad ? row.parsed.error : single ? 'NFT' : `${formatQuantity(avail, a.decimals ?? 0)} available`;
      box.classList.toggle('bad', bad);
    };
    const input = single
      ? h('span', { className: 'amt-fixed' }, '1')
      : h('input', {
        className: 'amt-input', inputMode: a.decimals ? 'decimal' : 'numeric', value: row.text, placeholder: '0', 'aria-label': `${assetLabel(a)} amount`,
        oninput: (ev) => { row.text = ev.target.value; judge(); changed({ keepRows: true }); },
      });
    box.append(...fill(
      h('span', { className: `asset-mark${a.isNft ? ' nft' : ''}` }, assetMark(a)),
      h('span', { className: 'grow' }, h('b', {}, assetLabel(a)), sub),
      input,
      sendState.rows.length > 1 ? h('button', {
        type: 'button', className: 'icon-btn sm', 'aria-label': `Remove ${assetLabel(a)}`,
        onclick: () => { sendState.rows.splice(i, 1); changed(); },
      }, icon('close', { size: 14 })) : null));
    judge();
    return box;
  }

  function renderRows() {
    const left = (data.portfolio?.assets ?? []).filter((a) => !sendState.rows.some((r) => r.unit === a.unit));
    rowsBox.replaceChildren(...fill(h('span', { className: 'field-label' }, 'Assets'), sendState.rows.map(rowEl),
      left.length ? h('button', { type: 'button', className: 'add-asset', onclick: () => assetPicker(left) }, '+ Add an asset') : null));
  }

  function assetPicker(left) {
    const el = sheet('Add an asset', left.map((a) => h('button', {
      type: 'button', className: 'item',
      onclick: () => { el.remove(); sendState.rows.push({ unit: a.unit, text: '' }); changed(); },
    },
    h('span', { className: `asset-mark${a.isNft ? ' nft' : ''}` }, assetMark(a)),
    h('span', { className: 'grow' }, h('b', {}, assetLabel(a)), h('span', {}, a.isNft ? 'NFT' : assetSub(a))),
    h('span', { className: 'amt' }, a.isNft ? '' : formatQuantity(a.quantity, a.decimals ?? 0)))));
  }

  function renderFacts(q) {
    if (!q) { facts.hidden = true; return; }
    facts.hidden = false;
    facts.replaceChildren(...fill(
      h('div', {}, h('dt', {}, 'Network fee'), h('dd', {}, fmtAda(q.fee))),
      q.minAdaAdded && q.minAdaAdded !== '0' ? h('div', {}, h('dt', {}, 'Held with the tokens'), h('dd', {}, fmtAda(q.minAdaAdded))) : null,
      q.deposit && q.deposit !== '0' ? h('div', {}, h('dt', {}, 'Deposit'), h('dd', {}, fmtAda(q.deposit))) : null));
  }

  function changed({ keepRows = false } = {}) {
    sendState.to = to.value;
    sendState.quote = null;
    review.disabled = true;
    err.textContent = '';
    renderFacts(null);
    if (!keepRows) renderRows();
    const s = toState();
    renderHint(s);
    renderSuggest();
    clearTimeout(timer);
    const rows = sendState.rows;
    const amountsOk = rows.length > 0 && rows.every((r) => r.parsed?.quantity);
    if (!s.ok || !amountsOk) return;
    const mine = ++seq;
    timer = setTimeout(async () => {
      try {
        const q = await guarded(() => call('send.quote', { to: to.value.trim(), assets: rows.map((r) => ({ unit: r.unit, quantity: r.parsed.quantity })) }));
        if (mine !== seq || !q) return;
        sendState.quote = q;
        renderFacts(q);
        renderHint(toState());
        review.disabled = false;
      } catch (e) {
        if (mine !== seq) return;
        err.textContent = e?.code === 'INSUFFICIENT_FUNDS' ? `Not enough to cover this and the fee. ${e.message ?? ''}`.trim() : errorText(e);
      }
    }, 450);
  }

  to.addEventListener('input', () => changed({ keepRows: true }));
  review.addEventListener('click', () => sendReview());

  show(h('div', { className: 'screen' },
    screenHead('Send', { sub: fromLine() }),
    h('div', { className: 'screen-body' },
      h('div', { className: 'group' }, h('label', { className: 'field-label', htmlFor: 'to' }, 'To'), to, toHint, suggest),
      rowsBox, facts, err),
    h('div', { className: 'screen-foot' }, review)));
  changed();
  if (!sendState.to) to.focus();
}

function sendReview() {
  const q = sendState.quote;
  if (!q) return;
  const viaCardafin = q.to?.via === 'cardafin';
  const body = [
  h('div', { className: 'group' }, h('h2', {}, 'To'),
    h('div', { className: 'who' },
      h('span', { className: 'avatar' }, viaCardafin ? (q.to.display ?? '?').replace(/^@/, '').charAt(0).toUpperCase() : icon('send', { size: 18 })),
      h('span', { className: 'grow' },
        h('b', {}, viaCardafin ? q.to.display : shorten(q.to.address, 16, 10)),
        h('span', {}, viaCardafin ? `via cardafin · ${shorten(q.to.address, 14, 8)}` : 'Cardano address')))),
  h('div', { className: 'group' }, h('h2', {}, 'Leaves your wallet'),
    q.leaving.map((l) => h('div', { className: 'line-row' }, h('span', {}, l.name), h('span', { className: 'num' }, formatQuantity(`-${l.quantity}`, l.decimals ?? 0))))),
  h('dl', { className: 'facts' },
    h('div', {}, h('dt', {}, 'Network fee'), h('dd', {}, fmtAda(q.fee))),
    q.minAdaAdded && q.minAdaAdded !== '0' ? h('div', { title: 'Cardano needs some ADA to travel with tokens; the receiver gets it.' }, h('dt', {}, 'Held with the tokens'), h('dd', {}, fmtAda(q.minAdaAdded))) : null,
    q.deposit && q.deposit !== '0' ? h('div', {}, h('dt', {}, 'Deposit'), h('dd', {}, fmtAda(q.deposit))) : null,
    h('div', {}, h('dt', {}, 'Network'), h('dd', {}, networkLabel(state.network)))),
  ];
  signScreen({
    title: 'Review',
    back: sendForm,
    sub: fromLine(),
    body,
    action: 'Send',
    busyLabel: 'Sending',
    doneTitle: 'Sent',
    onSign: async (password) => {
      let quote = sendState.quote;
      if (quote.expiresAt && Date.now() > quote.expiresAt - 5000) {
        quote = await call('send.quote', { to: sendState.to.trim(), assets: sendState.rows.map((r) => ({ unit: r.unit, quantity: r.parsed.quantity })) });
        sendState.quote = quote;
      }
      return (await call('send.submit', { quoteId: quote.quoteId, password })).hash;
    },
  });
}

// --- receive -------------------------------------------------------------------------------------

async function receive() {
  const addresses = data.addresses ?? (await guarded(() => call('addresses.get')));
  if (!addresses) return;
  const address = addresses.receive;
  const box = h('div', { className: 'qr-box' });
  try {
    box.innerHTML = toSvg(encode(address, { ecl: 'M' }), { label: 'QR code of your receive address' });
  } catch { box.hidden = true; }
  const c = state.cardafin;
  show(h('div', { className: 'screen' },
    screenHead('Receive', { sub: `${activeWallet()?.name} · ${activeAccount()?.name}` }),
    h('div', { className: 'screen-body' },
      box,
      h('p', { className: 'addr-full', id: 'receive-address' }, address),
      h('button', { type: 'button', className: 'btn btn-primary', onclick: () => copy(address, 'Address copied') }, icon('copy', { size: 16 }), 'Copy address'),
      isTestNetwork(state.network) ? h('p', { className: 'center-note' }, `A ${networkLabel(state.network)} address. Test ADA only.`) : null,
      c?.linked ? h('div', { className: 'share' },
        h('span', { className: 'avatar sm' }, (c.username ?? '?').charAt(0).toUpperCase()),
        h('span', { className: 'grow' }, h('b', {}, `@${c.username}`), h('span', {}, 'Share your username: payers get a fresh address each time.')),
        h('button', { type: 'button', className: 'btn btn-ghost btn-sm', onclick: () => copy(`@${c.username}`, 'Username copied') }, 'Copy')) : null)));
}

// --- stake --------------------------------------------------------------------------------------

async function stake() {
  show(h('div', { className: 'screen' }, screenHead('Stake'), h('div', { className: 'screen-body' }, h('div', { className: 'skeleton' }))));
  let s;
  try {
    s = await guarded(() => call('staking.get'));
    if (!s) return;
  } catch (e) {
    show(h('div', { className: 'screen' }, screenHead('Stake'), h('div', { className: 'screen-body' }, h('p', { className: 'form-error' }, errorText(e)))));
    return;
  }
  const changePool = () => openTab('app.html#staking');
  const hasRewards = s.rewards && BigInt(s.rewards) > 0n;
  const watch = isWatch();
  const body = s.pool
    ? [
      h('div', { className: 'pool-card' },
        h('div', { className: 'top' },
          h('span', { className: 'asset-mark' }, (s.pool.ticker || s.pool.name || '?').charAt(0)),
          h('span', { className: 'grow' }, h('b', {}, s.pool.ticker || shortId(s.pool.id, 10, 6)), h('span', {}, s.pool.name ?? '')),
          ),
        h('dl', { className: 'facts flush' },
          s.pool.margin !== undefined ? h('div', {}, h('dt', {}, 'Margin'), h('dd', {}, `${(s.pool.margin * 100).toFixed(1)}%`)) : null,
          s.pool.saturation !== undefined ? h('div', {}, h('dt', {}, 'Saturation'), h('dd', {}, `${Math.round(s.pool.saturation * 100)}%`)) : null)),
      h('div', { className: 'group' }, h('h2', {}, 'Rewards'), h('div', { className: 'big-amt' }, fmtAda(s.rewards ?? '0')),
        h('span', { className: 'hint' }, hasRewards ? 'Ready to withdraw to this account.' : 'Rewards arrive each epoch (5 days).')),
    ]
    : [
      h('div', { className: 'pool-card' }, h('b', {}, 'Not staking yet'),
        h('p', { className: 'hint' }, 'Delegate to a pool to earn rewards. Your ADA stays in your wallet.')),
    ];
  show(h('div', { className: 'screen' },
    screenHead('Stake', { sub: `${activeWallet()?.name} · ${activeAccount()?.name}` }),
    h('div', { className: 'screen-body' }, ...body),
    h('div', { className: `screen-foot${s.pool ? ' two' : ''}` },
      h('button', { type: 'button', className: 'btn btn-ghost', onclick: changePool }, s.pool ? 'Change pool' : 'Choose a pool'),
      s.pool ? h('button', { type: 'button', className: 'btn btn-primary', disabled: !hasRewards || watch, title: watch ? 'A watch-only wallet cannot sign' : null, onclick: () => withdraw(s) }, 'Withdraw') : null)));
}

async function withdraw(s) {
  let q;
  try {
    q = await guarded(() => call('staking.quote', { action: 'withdraw' }));
    if (!q) return;
  } catch (e) { toast(errorText(e), { error: true }); return; }
  signScreen({
    title: 'Withdraw rewards',
    back: stake,
    sub: `${activeWallet()?.name} · ${activeAccount()?.name}`,
    action: 'Withdraw',
    busyLabel: 'Withdrawing',
    doneTitle: 'Rewards withdrawn',
    doneBack: stake,
    body: [
      h('div', { className: 'group' }, h('h2', {}, 'Comes to this account'),
        h('div', { className: 'line-row in' }, h('span', {}, 'ADA'), h('span', { className: 'num' }, formatQuantity(s.rewards, 6, { signed: true })))),
      h('dl', { className: 'facts' }, h('div', {}, h('dt', {}, 'Network fee'), h('dd', {}, fmtAda(q.fee)))),
    ],
    onSign: async (password) => (await call('staking.submit', { quoteId: q.quoteId, password })).hash,
  });
}

// close menus on Escape
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeOverlays(); });

route();
