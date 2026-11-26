// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Which of your accounts can sign right now, in this browser — asked of the
// wallets that already let this site in (CIP-30 isEnabled), so no window
// ever opens just to find out. A wallet lists the stake addresses it will
// sign for (the active account first); anything else needs the wallet
// switched, another device, or "sign another way".

import { rewardAddressFromHex } from './bech32.mjs';
import { discoverWallets } from './wallet.mjs';

/**
 * Every wallet in this browser that already let this site in:
 * `{ wallet, name, walletName, active, rewardAddresses }`. Never opens a window.
 */
export async function browserSigners(cardano = globalThis.window?.cardano) {
  const out = [];
  for (const wallet of discoverWallets(cardano)) {
    try {
      if (typeof wallet.isEnabled !== 'function' || !(await wallet.isEnabled())) continue;
      const api = await wallet.enable();
      const rewardAddresses = (await api.getRewardAddresses()).map((h) => rewardAddressFromHex(h)).filter(Boolean);
      const walletName = typeof api.experimental?.getWalletName === 'function' ? await api.experimental.getWalletName().catch(() => null) : null;
      out.push({ wallet, name: wallet.name, walletName, active: rewardAddresses[0] ?? null, rewardAddresses });
    } catch {
      // a wallet that is locked or refuses: it simply cannot sign now
    }
  }
  return out;
}

/**
 * Can this account sign now? `account`: `{ rewardAddress, linked, walletName, accountIndex }`.
 * Returns `{ state, text, signer? }` where state is
 *   'now'      — a wallet here will sign for it;
 *   'switch'   — it is yours (proven), but no wallet here is on it now;
 *   'elsewhere'— watched: no wallet here holds its key;
 *   'unknown'  — no wallet here has let this site in yet.
 */
export function signState(account, signers) {
  const signer = signers.find((s) => s.rewardAddresses.includes(account.rewardAddress));
  const where = `${account.walletName ?? 'its wallet'}${account.accountIndex === null || account.accountIndex === undefined ? '' : ` · account ${account.accountIndex}`}`;
  if (signer) return { state: 'now', signer, text: `${signer.name}${signer.walletName ? ` (${signer.walletName})` : ''} can sign for it now.` };
  if (!signers.length) return { state: 'unknown', text: 'No wallet connected here yet. It will ask when you sign.' };
  const on = signers.map((s) => `${s.name}${s.walletName ? ` is on ${s.walletName}` : ''}`).join('; ');
  if (account.linked) return { state: 'switch', text: `Switch your wallet to ${where} to sign (${on}).` };
  return { state: 'elsewhere', text: `No wallet here holds this account's key (${on}). Sign another way.` };
}

/** A short tag for lists: "Can sign" / "Switch wallet" / "Sign elsewhere". */
export function signTag(state) {
  return { now: 'Can sign', switch: 'Switch wallet', elsewhere: 'Sign elsewhere', unknown: '' }[state] ?? '';
}

// --- the pieces pages share --------------------------------------------------------------------

const make = (tag, props = {}, ...children) => {
  const node = Object.assign(globalThis.document.createElement(tag), props);
  node.append(...children.filter((c) => c !== undefined && c !== null && c !== false));
  return node;
};

/** The line under a "pay from" choice: can it sign now, and if not, what to do. */
export function signStatusLine(account, signers, onRecheck) {
  const st = signState(account, signers);
  const line = make('p', { className: `sign-line ${st.state}` }, make('span', { textContent: st.text }));
  if (st.state !== 'now' && onRecheck) {
    const again = make('button', { type: 'button', className: 'btn btn-quiet btn-sm', textContent: 'Check again' });
    again.addEventListener('click', onRecheck);
    line.append(again);
  }
  line.dataset.state = st.state;
  return line;
}

/**
 * "Sign another way": the transaction to copy out to any wallet or tool that
 * signs Cardano transactions, and a box for what it gives back — a witness
 * set, or the whole signed transaction. `submit(hex)` sends it in.
 */
export function signElsewhere({ txHex, submit, onDone }) {
  const copy = make('button', { type: 'button', className: 'btn btn-ghost btn-sm', textContent: 'Copy the transaction' });
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(txHex);
      copy.textContent = 'Copied';
    } catch {
      copy.textContent = 'Select it below';
    }
  });
  const raw = make('textarea', { className: 'input mono', readOnly: true, rows: 3, value: txHex });
  const back = make('textarea', { className: 'input mono', rows: 3, placeholder: 'Paste the witness set or the signed transaction (hex)' });
  const go = make('button', { type: 'button', className: 'btn btn-primary btn-sm', textContent: 'Submit the signed transaction' });
  const err = make('p', { className: 'error-text' });
  go.addEventListener('click', async () => {
    err.textContent = '';
    const hex = back.value.trim().replace(/\s+/g, '');
    if (!/^([0-9a-fA-F]{2})+$/.test(hex)) {
      err.textContent = 'Paste hex: the witness set or the signed transaction.';
      return;
    }
    go.disabled = true;
    try {
      onDone(await submit(hex.toLowerCase()));
    } catch (error) {
      err.textContent = error?.message ?? String(error);
      go.disabled = false;
    }
  });
  return make('details', { className: 'elsewhere' },
    make('summary', { textContent: 'Sign another way' }),
    make('p', { className: 'hint', textContent: 'Sign this transaction (CBOR hex) in any wallet or tool, then paste back the witness set or the signed transaction.' }),
    raw, make('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, copy), back, make('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, go), err);
}
