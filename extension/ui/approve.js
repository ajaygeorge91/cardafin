// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The window a site's request opens: approve.html?id=…. It shows who is asking
// (the origin, plainly), what they ask, and answers with approvals.resolve.
// Closing the window is a reject — the background sees the window go.
// Anything the site supplied (a message, raw bytes) goes in a dashed monospace
// box so it can never pass for the wallet's own words.

import { call, $, h, formatQuantity, shorten, errorText } from './kit.js';
import { icon, mark } from './lib/icons.js';
import { networkLabel, isTestNetwork, originLabel, hexToText } from './lib/present.js';

const app = $('#app');
const id = new URLSearchParams(location.search).get('id') ?? '';

// Pending approvals live in the service worker's memory; this open port keeps it
// alive while the person decides. Held until approvals.resolve returns.
let port = null;
if (typeof chrome !== 'undefined' && chrome.runtime?.id) {
  try { port = chrome.runtime.connect({ name: `approval:${id}` }); } catch { port = null; }
}

const fill = (...items) => items.flat().filter((x) => x !== null && x !== undefined && x !== false);
const accountName = (a) => (typeof a === 'string' ? a : a?.name ?? '');
const fmtAda = (q) => `${formatQuantity(q, 6)} ADA`;

const ASKS = {
  connect: 'wants to connect',
  signTx: 'wants you to sign a transaction',
  signData: 'wants you to sign a message',
  cardafinLogin: 'wants you to sign in',
};

function siteHead(req) {
  return h('header', { className: 'site-head' },
    h('span', { className: 'globe' }, icon('globe')),
    h('div', { className: 'grow' },
      h('div', { className: 'origin', title: req.origin }, originLabel(req.origin)),
      h('div', { className: 'asks' }, ASKS[req.kind] ?? 'is asking')),
    h('span', { className: `net-tag${isTestNetwork(req.network) ? ' test' : ''}` }, networkLabel(req.network)));
}

function finished(text) {
  // Only now, after approvals.resolve has returned, let the service worker go.
  try { port?.disconnect(); } catch { /* already gone */ }
  port = null;
  // Inside the extension the window closes; in a plain tab (the mock) say what happened.
  try { window.close(); } catch { /* not closable */ }
  app.replaceChildren(h('div', { className: 'center' },
    h('div', { className: 'center-top' }, mark(48), h('h1', {}, text), h('p', {}, 'You can close this window.'))));
}

/**
 * The common frame: head, body, and the foot with (optionally) the password,
 * any error, and the two buttons.
 */
function frame(req, { head, body, password, reject = 'Reject', approve, busyLabel }) {
  const pw = password ? h('input', { id: 'pw', type: 'password', className: 'input sm', autocomplete: 'current-password', placeholder: 'Password', 'aria-label': 'Password' }) : null;
  const err = h('p', { className: 'form-error', role: 'alert' });
  const no = h('button', { type: 'button', className: 'btn btn-ghost' }, reject);
  const yes = h('button', { type: 'submit', className: 'btn btn-primary' }, approve);

  no.addEventListener('click', async () => {
    no.disabled = true;
    yes.disabled = true;
    try { await call('approvals.resolve', { id, approve: false }); } catch { /* the window closing rejects too */ }
    finished('Rejected');
  });

  const form = h('form', {
    className: 'screen',
    onsubmit: async (ev) => {
      ev.preventDefault();
      if (pw && !pw.value) { err.textContent = 'Enter your password.'; pw.focus(); return; }
      yes.disabled = true;
      no.disabled = true;
      yes.replaceChildren(h('span', { className: 'spinner', 'aria-hidden': 'true' }), busyLabel ?? approve);
      err.textContent = '';
      try {
        await call('approvals.resolve', pw ? { id, approve: true, password: pw.value } : { id, approve: true });
        if (pw) pw.value = '';
        finished(req.kind === 'connect' ? 'Connected' : 'Signed');
      } catch (e) {
        yes.disabled = false;
        no.disabled = false;
        yes.textContent = approve;
        err.textContent = e?.code === 'BAD_PASSWORD' ? 'That password is not right.' : errorText(e);
        pw?.select();
      }
    },
  },
  head ?? siteHead(req),
  h('div', { className: 'screen-body' }, body),
  h('div', { className: 'screen-foot' }, ...fill(pw, err, h('div', { className: 'two', style: 'display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px' }, no, yes))));
  app.replaceChildren(form);
  (pw ?? yes).focus();
}

// --- kinds ------------------------------------------------------------------------------

function connect(req, { locked = false } = {}) {
  frame(req, {
    approve: locked ? 'Unlock and connect' : 'Connect',
    reject: 'Cancel',
    password: locked, // a locked wallet: the password both unlocks it and approves
    body: [
      locked ? h('p', { className: 'hint' }, 'The wallet is locked. Your password unlocks it.') : null,
      h('div', { className: 'group' }, h('h2', {}, 'It will see'),
        h('div', { className: 'who' },
          h('span', { className: 'acct-mark' }, accountName(req.account).charAt(0).toUpperCase() || '?'),
          h('span', { className: 'grow' }, h('b', {}, accountName(req.account)), h('span', {}, `on ${networkLabel(req.network)}`)))),
      h('ul', { className: 'bullets' },
        h('li', {}, `Its addresses and balances on ${networkLabel(req.network)}.`),
        h('li', {}, 'It can ask you to sign. You approve each one here.'),
        h('li', {}, 'It cannot move anything on its own.')),
    ],
  });
}

function assetLine(a, sign, cls = '') {
  const amount = formatQuantity(String(a.quantity).replace(/^-/, ''), a.decimals ?? 0);
  return h('div', { className: `line-row${cls}` }, h('span', { title: a.unit ?? '' }, a.name ?? shorten(a.unit, 10, 6)),
    h('span', { className: 'num' }, `${sign}${amount}`));
}

function describe(item) {
  if (item === null || item === undefined) return '';
  if (typeof item !== 'object') return String(item);
  const parts = [item.kind ?? item.type, item.pool ?? item.poolId, item.drep, item.stakeAddress && shorten(item.stakeAddress, 12, 6)].filter(Boolean);
  if (item.quantity !== undefined || item.amount !== undefined) parts.push(fmtAda(item.quantity ?? item.amount));
  return parts.join(' · ') || JSON.stringify(item);
}

function signTx(req) {
  const s = req.summary ?? {};
  const to = Array.isArray(s.to) ? s.to : s.to ? [s.to] : [];
  const certs = s.certs ?? s.certificates ?? [];
  const withdrawals = s.withdrawals ?? [];
  const mint = s.mint ?? [];
  if (s.undecoded) {
    // The wallet could not read it: say so plainly, show the bytes, let the person decide.
    frame(req, {
      password: true,
      approve: 'Sign',
      busyLabel: 'Signing',
      body: [
        h('div', { className: 'notice warn', role: 'alert' }, h('span', {}, 'The wallet couldn’t read this transaction. Only sign it if you trust this site.')),
        h('section', { className: 'group' },
          h('div', { className: 'site-text-label' }, h('span', {}, `Raw transaction from ${originLabel(req.origin)}`), h('span', {}, 'hex')),
          h('pre', { className: 'site-text' }, s.raw ?? '')),
        h('dl', { className: 'facts flush' }, h('div', {}, h('dt', {}, 'Signs with'), h('dd', {}, accountName(req.account)))),
      ],
    });
    return;
  }
  frame(req, {
    password: true,
    approve: 'Sign',
    busyLabel: 'Signing',
    body: fill(
      h('section', { className: 'group' }, h('h2', {}, 'Leaves your wallet'),
        (s.leaving ?? []).length ? s.leaving.map((a) => assetLine(a, '−')) : h('div', { className: 'line-row' }, h('span', {}, 'Nothing but the fee'))),
      (s.receiving ?? []).length ? h('section', { className: 'group' }, h('h2', {}, 'You get'), s.receiving.map((a) => assetLine(a, '+', ' in'))) : null,
      mint.length ? h('section', { className: 'group' }, h('h2', {}, 'Mints or burns'),
        mint.map((m) => h('div', { className: 'line-row' }, h('span', {}, m.name ?? shorten(m.unit, 10, 6)), h('span', { className: 'num' }, formatQuantity(m.quantity, m.decimals ?? 0, { signed: true }))))) : null,
      h('dl', { className: 'facts flush' },
        to.length ? h('div', {}, h('dt', {}, 'To'), h('dd', { className: 'mono' }, to.flatMap((a, i) => fill(i ? h('br') : null, h('span', { title: a }, shorten(a, 14, 6)))))) : null,
        h('div', {}, h('dt', {}, 'Network fee'), h('dd', {}, fmtAda(s.fee ?? '0'))),
        s.deposit && s.deposit !== '0' ? h('div', {}, h('dt', {}, 'Deposit'), h('dd', {}, fmtAda(s.deposit))) : null,
        h('div', {}, h('dt', {}, 'Signs with'), h('dd', {}, accountName(req.account)))),
      certs.length ? h('section', { className: 'group' }, h('h2', {}, 'Certificates'), certs.map((c) => h('div', { className: 'line-row' }, h('span', {}, describe(c))))) : null,
      withdrawals.length ? h('section', { className: 'group' }, h('h2', {}, 'Withdraws rewards'), withdrawals.map((w) => h('div', { className: 'line-row in' }, h('span', {}, describe(w))))) : null,
      s.raw ? h('details', { className: 'raw' }, h('summary', {}, 'Raw transaction'), h('pre', { className: 'site-text' }, s.raw)) : null),
  });
}

function signData(req) {
  const s = req.summary ?? {};
  const text = s.text ?? (s.hex ? hexToText(s.hex) : null);
  frame(req, {
    password: true,
    approve: 'Sign',
    busyLabel: 'Signing',
    body: [
      h('section', { className: 'group' },
        h('div', { className: 'site-text-label' }, h('span', {}, `Message from ${originLabel(req.origin)}`), h('span', {}, text !== null ? 'text' : 'hex')),
        h('pre', { className: 'site-text' }, text ?? s.hex ?? '')),
      h('dl', { className: 'facts flush' },
        h('div', {}, h('dt', {}, 'Signs with'), h('dd', {}, accountName(req.account))),
        s.address ? h('div', {}, h('dt', {}, 'Address'), h('dd', { className: 'mono', title: s.address }, shorten(s.address, 14, 8))) : null),
      h('p', { className: 'hint' }, 'Signing a message moves nothing and costs no fee.'),
    ],
  });
}

function cardafinLogin(req) {
  const username = req.summary?.username ?? '';
  const head = h('header', { className: 'center-top', style: 'padding:28px 24px 4px' },
    mark(48),
    h('h1', { style: 'font-size:20px' }, 'Sign in to cardafin'),
    h('div', { className: 'verified' }, icon('lock', { size: 14 }), `${originLabel(req.origin)}, verified by the wallet`));
  frame(req, {
    head,
    password: true,
    reject: 'Not now',
    approve: 'Sign in',
    busyLabel: 'Signing in',
    body: [
      h('div', { className: 'who' },
        h('span', { className: 'avatar', style: 'background:var(--blue);color:#fff;width:44px;height:44px;font-size:18px' }, username.charAt(0).toUpperCase() || '?'),
        h('span', { className: 'grow' }, h('b', {}, `@${username}`), h('span', {}, `with ${accountName(req.account)}`))),
      h('ul', { className: 'bullets' },
        h('li', {}, "Shares your username and this wallet's stake address."),
        h('li', {}, 'Signs a one-time message. Nothing moves, no fee.')),
    ],
  });
}

// --- start ---------------------------------------------------------------------------------

async function start() {
  let req;
  try {
    req = await call('approvals.current', { id });
  } catch (e) {
    app.replaceChildren(h('div', { className: 'center' },
      h('div', { className: 'center-top' }, mark(48), h('h1', {}, 'Nothing to approve'),
        h('p', {}, e?.code === 'NOT_FOUND' ? 'This request was answered or has expired.' : errorText(e))),
      h('button', { type: 'button', className: 'btn btn-ghost btn-block', onclick: () => window.close() }, 'Close')));
    return;
  }
  document.title = `${originLabel(req.origin)} — Cardafin Wallet`;
  const render = { connect, signTx, signData, cardafinLogin }[req.kind];
  if (req.kind === 'connect') {
    const status = await call('state.get').then((s) => s.status, () => 'unlocked');
    connect(req, { locked: status === 'locked' });
  } else if (render) render(req);
  else frame(req, { approve: 'Approve', body: h('p', { className: 'form-error' }, 'The wallet does not know this kind of request. Reject it.') });
  if (!render) app.querySelector('button[type=submit]').disabled = true;
}

start();
