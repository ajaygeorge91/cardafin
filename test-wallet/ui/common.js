// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Shared by the popup and the approval window: talking to the background,
// small DOM helpers, and the "add a wallet" panel both of them show.

export async function wallet(method, ...params) {
  const answer = await chrome.runtime.sendMessage({ type: 'wallet', method, params });
  if (answer?.error) throw new Error(answer.error.info);
  return answer.result;
}

export async function approval(action, id, extra = {}) {
  const answer = await chrome.runtime.sendMessage({ type: 'approval', action, id, ...extra });
  if (answer?.error) throw new Error(answer.error.info);
  return answer.result;
}

export function networkName(id) {
  return id === 1 ? 'Mainnet' : 'Testnet';
}

export function shorten(text, head = 18, tail = 8) {
  return text && text.length > head + tail + 1 ? `${text.slice(0, head)}…${text.slice(-tail)}` : text;
}

export function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.flat().filter((c) => c !== undefined && c !== null && c !== false));
  return node;
}

/** A copy button for `text`; says "Copied" for a moment. */
export function copyButton(text, label = 'Copy') {
  const b = el('button', { type: 'button', className: 'mini', textContent: label });
  b.addEventListener('click', async (e) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(text);
      b.textContent = 'Copied';
    } catch {
      b.textContent = 'Select it';
    }
    setTimeout(() => { b.textContent = label; }, 1400);
  });
  return b;
}

/** The wallet's round badge: its colour and initial. */
export function avatar(w, size = '') {
  return el('span', { className: `avatar ${size}`, style: `background:${w.color ?? '#9fb9d3'}`, textContent: (w.name ?? '?').charAt(0).toUpperCase() });
}

/** What a wallet came from, in words: status `wallets[].source`. */
export function sourceLabel(w) {
  const n = w.accounts?.length ?? 0;
  const accounts = `${n} account${n === 1 ? '' : 's'}`;
  return {
    phrase: `${accounts} · recovery phrase`,
    root: `${accounts} · root key`,
    account: `Account ${w.accounts?.[0]?.index ?? 0} · account key`,
    key: 'single key',
  }[w.source] ?? 'single key';
}

/**
 * Adding a wallet: create one (a new recovery phrase, shown once), import
 * anything you already have — one box that works out what was pasted — or
 * add the ten test wallets. `onDone(status)` runs after.
 */
export function addWalletPanel(root, onDone, { compact = false } = {}) {
  const tabs = [
    ['create', 'Create'],
    ['import', 'Import'],
    ['test', 'Test wallets'],
  ];
  let tab = 'create';
  const body = el('div', { className: 'add-body' });
  const bar = el('div', { className: 'seg' }, ...tabs.map(([id, label]) => {
    const b = el('button', { type: 'button', textContent: label });
    b.dataset.tab = id;
    b.addEventListener('click', () => { tab = id; draw(); });
    return b;
  }));
  const error = el('p', { className: 'error', role: 'alert' });

  const run = async (fn) => {
    error.textContent = '';
    try {
      await fn();
    } catch (e) {
      error.textContent = e.message;
    }
  };

  function draw() {
    error.textContent = '';
    for (const b of bar.children) b.classList.toggle('on', b.dataset.tab === tab);
    if (tab === 'create') {
      const name = el('input', { className: 'input', placeholder: 'Name (optional): “Everyday”, “Savings”…', maxLength: 40 });
      const go = el('button', { type: 'button', className: 'primary', textContent: 'Create a new wallet' });
      go.addEventListener('click', () => run(async () => {
        const { status, phrase } = await wallet('createWallet', name.value);
        const words = el('ol', { className: 'words' }, ...phrase.split(' ').map((w) => el('li', { textContent: w })));
        const done = el('button', { type: 'button', className: 'primary', textContent: 'I have written it down' });
        done.addEventListener('click', () => onDone(status));
        bar.hidden = true;
        body.replaceChildren(
          el('p', { className: 'muted', textContent: 'Your recovery phrase. Write these 24 words down in order: they restore this wallet anywhere, in any Cardano wallet. The wallet will not show them again.' }),
          words,
          el('div', { className: 'row' }, copyButton(phrase, 'Copy words'), done),
          el('p', { className: 'warn', textContent: 'This is a wallet for testing: the words are stored unencrypted in this browser. Never put real money on it.' }));
      }));
      body.replaceChildren(el('p', { className: 'muted', textContent: 'A new recovery phrase, with its accounts. You see the 24 words once, to write down.' }), name, go);
    } else if (tab === 'import') {
      const name = el('input', { className: 'input', placeholder: 'Name (optional)', maxLength: 40 });
      const secret = el('textarea', { spellcheck: false, autocomplete: 'off', placeholder: 'Recovery phrase (12–24 words), root_xsk1…, acct_xsk1…, ed25519_sk1…, stake_xsk1…, hex, or a cardano-cli .skey file’s JSON' });
      const found = el('p', { className: 'detect muted', textContent: 'Paste it — the wallet works out what it is.' });
      const go = el('button', { type: 'button', className: 'primary', textContent: 'Import', disabled: true });
      let asked = 0;
      const detect = async () => {
        const text = secret.value.trim();
        const mine = ++asked;
        go.disabled = true;
        found.className = 'detect muted';
        if (!text) { found.textContent = 'Paste it — the wallet works out what it is.'; return; }
        const words = text.split(/[\s,]+/).filter((w) => w && !/^\d+[.)]?$/.test(w));
        if (words.length > 1 && words.length < 12 && words.every((w) => /^[a-z]+$/i.test(w))) {
          found.textContent = `${words.length} word${words.length === 1 ? '' : 's'} so far — a recovery phrase has 12, 15, 18, 21 or 24.`;
          return;
        }
        try {
          const what = await wallet('identify', text);
          if (mine !== asked) return;
          found.className = 'detect ok';
          found.textContent = `✓ ${what.label}`;
          go.disabled = false;
        } catch (e) {
          if (mine !== asked) return;
          found.className = 'detect error';
          found.textContent = e.message;
        }
      };
      let timer;
      secret.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(detect, 200); });
      go.addEventListener('click', () => run(async () => onDone(await wallet('importKey', secret.value, name.value))));
      body.replaceChildren(
        el('p', { className: 'muted', textContent: 'A wallet you already have. A recovery phrase or a root key brings every account; an account key, that one account; any other signing key is a single-key wallet.' }),
        name, secret, found, go);
    } else {
      const go = el('button', { type: 'button', className: 'primary', textContent: 'Add the ten test wallets' });
      go.addEventListener('click', () => run(async () => onDone(await wallet('loadTestWallets'))));
      body.replaceChildren(el('p', { className: 'muted', textContent: 'Alice … Judy: the wallets cardafin\'s test network is seeded with, some with funds hidden on purpose and two weeks of history.' }), go);
    }
  }

  draw();
  root.replaceChildren(el('div', { className: 'card add-wallet' },
    compact ? null : el('h2', { textContent: 'Add a wallet' }),
    bar, body, error,
    el('p', { className: 'fine', textContent: 'Keys stay in this browser, in the wallet — a site you connect to never sees them. Stored unencrypted: for testing only.' })));
}
