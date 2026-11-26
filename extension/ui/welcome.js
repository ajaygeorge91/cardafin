// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Onboarding, in a full tab: create a wallet (name, password, 24 words, confirm
// three of them), import one from its words, or watch a stake address.
// welcome.html#import, #restore (from the unlock screen) and #watch open those
// directly. The words live in this page only until vault.create / vault.import
// takes them; nothing here derives keys.

import { call, $, h, errorText } from './kit.js';
import { icon, openTab } from './lib/icons.js';
import {
  normalizePhrase, phraseStatus, confirmChallenge, challengePassed, passwordStrength, stakeAddressError,
} from './lib/words.js';

const card = $('#card');
let state;
let known = null; // Set of BIP-39 words, when the list loads

const fill = (...items) => items.flat().filter((x) => x !== null && x !== undefined && x !== false);
const firstWallet = () => state.status === 'new';

function screen(nodes, { wide = false } = {}) {
  card.classList.toggle('wide', wide);
  card.replaceChildren(...fill(nodes));
  card.querySelector('input:not([type=checkbox]):not([type=radio]), textarea')?.focus();
  window.scrollTo(0, 0);
}

const head = (title, lead, step) => h('div', {}, step ? h('p', { className: 'wel-step' }, step) : null, h('h1', {}, title), lead ? h('p', { className: 'lead' }, lead) : null);

function field(label, input, hint) {
  if (!input.id) input.id = `f-${Math.random().toString(36).slice(2, 8)}`;
  return h('div', { className: 'field' }, h('label', { htmlFor: input.id }, label), input, hint ?? null);
}

const backBtn = (to) => h('button', { type: 'button', className: 'wel-back', onclick: to }, 'Back');

/**
 * Password inputs: a new password twice with a strength hint for the first
 * wallet, otherwise the wallet's current password once.
 * value() returns the password or null after showing what is wrong.
 */
function passwordFields({ fresh = firstWallet() } = {}) {
  const err = h('p', { className: 'error-text', role: 'alert' });
  if (!fresh) {
    const pw = h('input', { type: 'password', className: 'input', autocomplete: 'current-password' });
    return {
      nodes: [field('Wallet password', pw, h('p', { className: 'hint' }, 'The password you unlock this wallet with.')), err],
      value() {
        if (!pw.value) { err.textContent = 'Enter your wallet password.'; pw.focus(); return null; }
        err.textContent = '';
        return pw.value;
      },
      clear() { pw.value = ''; },
      error(text) { err.textContent = text; pw.select(); },
    };
  }
  const pw = h('input', { type: 'password', className: 'input', autocomplete: 'new-password' });
  const pw2 = h('input', { type: 'password', className: 'input', autocomplete: 'new-password' });
  const meter = h('div', { className: 'strength', 'data-score': '0' }, h('span', { className: 'strength-bar', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), h('span', {}, ''));
  pw.addEventListener('input', () => {
    const s = passwordStrength(pw.value);
    meter.dataset.score = String(s.score);
    meter.lastChild.textContent = s.label;
  });
  return {
    nodes: [
      field('Password', pw, meter),
      field('Password again', pw2, h('p', { className: 'hint' }, 'It unlocks the wallet on this device and signs every payment. It cannot be recovered; the recovery phrase can.')),
      err,
    ],
    value() {
      const s = passwordStrength(pw.value);
      if (!s.ok) { err.textContent = s.label || 'Choose a password.'; pw.focus(); return null; }
      if (pw.value !== pw2.value) { err.textContent = 'The two passwords differ.'; pw2.focus(); return null; }
      err.textContent = '';
      return pw.value;
    },
    clear() { pw.value = ''; pw2.value = ''; },
    error(text) { err.textContent = text; },
  };
}

function nameField(value = '') {
  const input = h('input', { className: 'input', value, maxLength: 40, autocomplete: 'off', placeholder: 'e.g. Main' });
  return { input, node: field('Wallet name', input) };
}

function busy(btn, on, label) {
  btn.disabled = on;
  if (on) { btn.dataset.label = btn.textContent; btn.replaceChildren(h('span', { className: 'spinner', 'aria-hidden': 'true' }), label); }
  else if (btn.dataset.label) btn.textContent = btn.dataset.label;
}

const failText = (e) => (e?.code === 'BAD_PASSWORD' ? 'That password is not right.' : errorText(e));

// --- start: the three ways in -----------------------------------------------------------------

function choose() {
  const way = (title, sub, onclick) => h('button', { type: 'button', className: 'way-btn', onclick },
    h('span', { className: 'grow' }, h('b', {}, title), h('small', {}, sub)), icon('chevron', { size: 18 }));
  screen([
    head(firstWallet() ? 'Set up Cardafin Wallet' : 'Add a wallet', firstWallet() ? 'A Cardano wallet that lives in this browser.' : null),
    h('div', { className: 'ways' },
      way('Create a new wallet', 'A fresh recovery phrase, 24 words', () => go('create')),
      way('Import a wallet', 'From a 12, 15 or 24-word recovery phrase', () => go('import')),
      firstWallet() ? null : way('Watch an address', 'See balances and activity; cannot sign', () => go('watch'))),
  ]);
}

// --- create ---------------------------------------------------------------------------------------

const draft = { name: '', password: null, words: null };

function forget() {
  draft.password = null;
  draft.words = null;
}

function createDetails() {
  forget();
  const name = nameField(draft.name || (firstWallet() ? 'Main' : ''));
  const pw = passwordFields();
  const next = h('button', { type: 'submit', className: 'btn btn-primary' }, 'Continue');
  screen(h('form', {
    style: 'display:grid;gap:18px',
    onsubmit: async (ev) => {
      ev.preventDefault();
      const n = name.input.value.trim();
      if (!n) { pw.error('Give the wallet a name.'); name.input.focus(); return; }
      const password = pw.value();
      if (!password) return;
      busy(next, true, 'Making your phrase');
      try {
        const { words } = await call('vault.generateMnemonic');
        Object.assign(draft, { name: n, password, words });
        pw.clear();
        createWords();
      } catch (e) {
        busy(next, false);
        pw.error(failText(e));
      }
    },
  },
  head('Create a wallet', null, 'Step 1 of 3'),
  name.node, ...pw.nodes,
  h('div', { className: 'wel-actions' }, backBtn(() => go('')), next)));
}

function createWords() {
  const ok = h('input', { type: 'checkbox' });
  const next = h('button', { type: 'button', className: 'btn btn-primary', disabled: true, onclick: createConfirm }, 'Continue');
  ok.addEventListener('change', () => { next.disabled = !ok.checked; });
  screen([
    head('Your recovery phrase', 'Write these 24 words on paper, in order. They are the only way back into this wallet.', 'Step 2 of 3'),
    h('ol', { className: 'words', 'aria-label': 'Recovery phrase' }, draft.words.map((w, i) => h('li', {}, h('span', {}, String(i + 1)), w))),
    h('div', { className: 'notice warn' }, h('span', {}, h('b', {}, 'Anyone with these words can take everything in this wallet. '), 'Never type them into a website or share a photo of them.')),
    h('label', { className: 'check' }, ok, h('span', {}, 'I’ve written it down')),
    h('div', { className: 'wel-actions' }, backBtn(() => { forget(); createDetails(); }), next),
  ], { wide: true });
}

function createConfirm() {
  const challenge = confirmChallenge(draft.words);
  const err = h('p', { className: 'error-text', role: 'alert' });
  const done = h('button', { type: 'submit', className: 'btn btn-primary' }, 'Create wallet');
  const sets = challenge.map(({ index, options }) => h('fieldset', { className: 'ask' },
    h('legend', {}, `Word #${index + 1}`),
    h('div', { className: 'ask-options' }, options.map((w) => h('label', {}, h('input', { type: 'radio', name: `w${index}`, value: w }), h('span', {}, w))))));
  screen(h('form', {
    style: 'display:grid;gap:22px',
    onsubmit: async (ev) => {
      ev.preventDefault();
      const answers = Object.fromEntries(challenge.map(({ index }) => [index, card.querySelector(`input[name=w${index}]:checked`)?.value]));
      const missing = challenge.find(({ index }) => !answers[index]);
      if (missing) { err.textContent = `Pick word #${missing.index + 1}.`; return; }
      if (!challengePassed(draft.words, challenge, answers)) {
        const wrong = challenge.find(({ index }) => answers[index] !== draft.words[index]);
        err.textContent = `That is not word #${wrong.index + 1}. Check what you wrote down.`;
        return;
      }
      err.textContent = '';
      busy(done, true, 'Creating');
      try {
        const { walletId } = await call('vault.create', { password: draft.password, words: draft.words, name: draft.name });
        forget();
        finished(walletId);
      } catch (e) {
        busy(done, false);
        err.textContent = failText(e);
      }
    },
  },
  head('Check your phrase', 'Pick the word that goes in each place.', 'Step 3 of 3'),
  ...sets, err,
  h('div', { className: 'wel-actions' }, backBtn(createWords), done)), { wide: true });
}

// --- import / restore ---------------------------------------------------------------------------

function importWallet({ restore = false } = {}) {
  forget();
  const name = nameField(firstWallet() || restore ? 'Main' : '');
  const phrase = h('textarea', { className: 'input phrase', spellcheck: false, autocomplete: 'off', autocapitalize: 'none', placeholder: 'ocean tackle pistol …' });
  const status = h('p', { className: 'phrase-status', 'aria-live': 'polite' }, '12, 15 or 24 words');
  // Restoring after a forgotten password sets a new one, so ask for it twice.
  const pw = passwordFields({ fresh: firstWallet() || restore });
  const go2 = h('button', { type: 'submit', className: 'btn btn-primary' }, restore ? 'Restore' : 'Import');

  const judge = (typing) => {
    const s = phraseStatus(normalizePhrase(phrase.value), known, { typing });
    status.textContent = s.message;
    status.className = `phrase-status${s.unknown.length ? ' bad' : s.complete ? ' good' : ''}`;
    return s;
  };
  phrase.addEventListener('input', () => judge(!/\s$/.test(phrase.value)));
  phrase.addEventListener('blur', () => judge(false));

  screen(h('form', {
    style: 'display:grid;gap:18px',
    onsubmit: async (ev) => {
      ev.preventDefault();
      const n = name.input.value.trim();
      if (!n) { pw.error('Give the wallet a name.'); name.input.focus(); return; }
      const s = judge(false);
      if (!s.complete) { phrase.focus(); return; }
      const password = pw.value();
      if (!password) return;
      busy(go2, true, restore ? 'Restoring' : 'Importing');
      try {
        const { walletId } = await call('vault.import', { password, words: normalizePhrase(phrase.value), name: n });
        phrase.value = '';
        pw.clear();
        finished(walletId);
      } catch (e) {
        busy(go2, false);
        if (e?.code === 'INVALID') { status.textContent = errorText(e); status.className = 'phrase-status bad'; } else pw.error(failText(e));
      }
    },
  },
  head(restore ? 'Restore from your recovery phrase' : 'Import a wallet',
    restore ? 'Type your words and choose a new password.' : 'Type or paste the words, in order, separated by spaces.'),
  name.node,
  h('div', { className: 'field' }, h('label', { htmlFor: 'phrase' }, 'Recovery phrase'), Object.assign(phrase, { id: 'phrase' }), status),
  ...pw.nodes,
  h('div', { className: 'wel-actions' }, backBtn(() => go('')), go2)));
}

// --- watch-only -----------------------------------------------------------------------------------

function watch() {
  if (firstWallet()) {
    screen([
      head('Watch an address', 'Create or import a wallet first; watch-only wallets sit next to it.'),
      h('div', { className: 'wel-actions' }, backBtn(() => go('')), h('button', { type: 'button', className: 'btn btn-primary', onclick: () => go('create') }, 'Create a wallet')),
    ]);
    return;
  }
  const name = nameField('');
  const addr = h('input', { className: 'input mono', spellcheck: false, autocomplete: 'off', placeholder: 'stake1… or stake_test1…' });
  const err = h('p', { className: 'error-text', role: 'alert' });
  const add = h('button', { type: 'submit', className: 'btn btn-primary' }, 'Watch');
  screen(h('form', {
    style: 'display:grid;gap:18px',
    onsubmit: async (ev) => {
      ev.preventDefault();
      const n = name.input.value.trim();
      if (!n) { err.textContent = 'Give it a name.'; name.input.focus(); return; }
      const bad = stakeAddressError(addr.value);
      if (bad) { err.textContent = bad; addr.focus(); return; }
      err.textContent = '';
      busy(add, true, 'Adding');
      try {
        const { walletId } = await call('wallets.addWatch', { name: n, stakeAddress: addr.value.trim() });
        finished(walletId, { watch: true });
      } catch (e) {
        busy(add, false);
        err.textContent = e?.code === 'LOCKED' ? 'Unlock the wallet from the toolbar first, then try again.' : errorText(e);
      }
    },
  },
  head('Watch an address', 'See its balances and activity. It cannot sign or send.'),
  name.node,
  field('Stake address', addr),
  err,
  h('div', { className: 'wel-actions' }, backBtn(() => go('')), add)));
}

// --- done -------------------------------------------------------------------------------------------

function finished(walletId, { watch: watching = false } = {}) {
  screen([
    h('div', { className: 'done-top' },
      h('span', { className: 'done-mark' }, icon('check', { size: 30 })),
      h('h1', {}, watching ? 'Watching' : 'Your wallet is ready'),
      h('p', { className: 'lead' }, 'Open it from the Cardafin icon in the browser toolbar.')),
    h('div', { className: 'wel-actions' },
      h('button', { type: 'button', className: 'btn btn-ghost', onclick: () => go('') }, 'Add another'),
      h('button', { type: 'button', className: 'btn btn-primary', onclick: () => openTab('app.html') }, 'Open full view')),
  ]);
  card.dataset.wallet = walletId ?? '';
}

// --- routing ------------------------------------------------------------------------------------------

function go(where) {
  if (location.hash.slice(1) !== where) history.pushState(null, '', where ? `#${where}` : location.pathname + location.search);
  render();
}

function render() {
  const where = location.hash.slice(1);
  if (where === 'create') return createDetails();
  if (where === 'import') return importWallet();
  if (where === 'restore') return importWallet({ restore: true });
  if (where === 'watch') return watch();
  forget();
  return choose();
}

window.addEventListener('popstate', render);
window.addEventListener('pagehide', forget);

async function start() {
  try {
    state = await call('state.get');
  } catch (e) {
    card.replaceChildren(h('p', { className: 'error-text' }, errorText(e)));
    return;
  }
  try {
    const { ENGLISH } = await import('../lib/wordlist.js');
    known = new Set(ENGLISH);
  } catch { known = null; }
  render();
}

start();
