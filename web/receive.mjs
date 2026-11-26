// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The Receive panel, on the Wallets page and on each wallet's page. One
// question — which account should the money go to? — with your last choice
// already picked. Your username, for people on cardafin; an address, for
// anyone else. Privacy happens by itself when the wallet allows it; the
// finer settings are folded away.

import { messageOf } from './api.mjs';
import { addressToReceive, formatAda, myProfile, receiving, saveReceiving } from './auth.mjs';
import { el } from './holdings.mjs';
import { discoverWallets } from './wallet.mjs';

function toast(text) {
  const t = document.querySelector('#toast');
  if (!t) return;
  t.textContent = text;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2600);
}

async function copy(text, what) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied.`);
  } catch {
    toast('Could not copy.');
  }
}

const accountLabel = (a) => (a.accountIndex === null ? a.walletName : `${a.walletName} · Account ${a.accountIndex}`);

/**
 * Render into `root`. `only`: offer just these accounts (a wallet's page).
 * `balances`: rewardAddress → lovelace, to show beside each choice.
 */
export async function renderReceive(root, { only = null, balances = new Map() } = {}) {
  root.replaceChildren(el('p', { className: 'hint', textContent: 'Loading…' }));
  let recv;
  let me;
  try {
    [recv, me] = await Promise.all([receiving(), myProfile()]);
  } catch (error) {
    root.replaceChildren(el('p', { className: 'error-text', textContent: messageOf(error) }));
    return;
  }
  const choices = recv.accounts.filter((a) => !only || only.includes(a.rewardAddress));
  if (choices.length === 0) {
    root.replaceChildren(el('div', { className: 'notice' }, el('span', { className: 'dot', textContent: 'i' }), el('div', {}, el('b', { textContent: 'Add a wallet first.' }))));
    return;
  }
  const current = choices.find((a) => a.rewardAddress === recv.receiveInto?.rewardAddress) ?? choices[0];

  const into = el('select', { className: 'input', id: 'receive-into' });
  into.replaceChildren(...choices.map((a) => el('option', {
    value: a.rewardAddress,
    selected: a.rewardAddress === current.rewardAddress,
    textContent: `${accountLabel(a)}${balances.has(a.rewardAddress) ? ` — ${formatAda(balances.get(a.rewardAddress))} ADA` : ''}`,
  })));
  const privacy = el('p', { className: 'hint receive-privacy' });
  const showPrivacy = (r) => {
    const isCurrent = r.receiveInto?.rewardAddress === into.value;
    privacy.textContent = isCurrent && r.receiveInto.private
      ? 'Private: each payment gets a one-time address.'
      : 'Payments arrive at this account’s own address; the payer can see the account.';
  };
  showPrivacy(recv);
  into.addEventListener('change', async () => {
    try {
      await saveReceiving({ receiveRewardAddress: into.value });
      recv = await receiving();
      showPrivacy(recv);
      shown.hidden = true;
      toast(`Payments to @${me.username} now go to ${accountLabel(choices.find((a) => a.rewardAddress === into.value))}.`);
    } catch (error) {
      toast(messageOf(error));
    }
  });

  const shown = el('div', { className: 'addr', hidden: true });
  const note = el('p', { className: 'hint', hidden: true });
  const getAddress = el('button', { type: 'button', className: 'btn btn-ghost btn-sm', textContent: 'Get an address' });
  getAddress.addEventListener('click', async () => {
    getAddress.disabled = true;
    try {
      const a = choices.find((c) => c.rewardAddress === into.value);
      const wallets = discoverWallets(window.cardano);
      const wallet = wallets.find((w) => w.name === a?.walletLabel) ?? wallets[0];
      const r = await addressToReceive(into.value, wallet);
      shown.hidden = false;
      shown.textContent = r.address;
      note.hidden = false;
      note.textContent = r.oneTime ? 'One-time address, for this payment only.' : 'This account’s own address.';
      await copy(r.address, 'Address');
      recv = await receiving();
      showPrivacy(recv);
    } catch (error) {
      toast(messageOf(error));
    } finally {
      getAddress.disabled = false;
    }
  });

  const check = (label, key) => {
    const input = el('input', { type: 'checkbox', checked: recv.settings[key] });
    input.addEventListener('change', () => save({ [key]: input.checked }));
    const l = el('label', { className: 'check' }, input, label);
    l.dataset.setting = key;
    return l;
  };
  const save = async (patch) => {
    try {
      await saveReceiving(patch);
      recv = await receiving();
      showPrivacy(recv);
      toast('Saved.');
    } catch (error) {
      toast(messageOf(error));
    }
  };
  const who = el('select', { className: 'input' }, el('option', { value: 'anyone', textContent: 'Anyone signed in', selected: recv.settings.whoCanPay === 'anyone' }), el('option', { value: 'paid-before', textContent: 'Only people I have paid', selected: recv.settings.whoCanPay === 'paid-before' }));
  who.addEventListener('change', () => save({ whoCanPay: who.value }));
  const priv = el('input', { type: 'checkbox', checked: recv.settings.mode === 'inbox' });
  priv.addEventListener('change', () => save({ mode: priv.checked ? 'inbox' : 'open' }));

  root.replaceChildren(
    el('div', { className: 'recv-grid' },
      el('div', { className: 'recv-step' }, el('span', { className: 'label' }, 'Into'), into, privacy),
      el('div', { className: 'recv-ways' },
        el('div', { className: 'way best' },
          el('b', { textContent: 'Your username' }),
          el('div', { className: 'addr big', textContent: `@${me.username}` }),
          el('p', { className: 'hint', textContent: 'People on cardafin pay you by username or email.' }),
          (() => {
            const b = el('button', { type: 'button', className: 'btn btn-ghost btn-sm', textContent: 'Copy username' });
            b.addEventListener('click', () => copy(`@${me.username}`, 'Username'));
            return b;
          })()),
        el('div', { className: 'way' },
          el('b', { textContent: 'An address' }),
          el('p', { className: 'hint', textContent: 'For anyone, from any wallet.' }),
          shown, note, getAddress))),
    el('details', { className: 'recv-more' },
      el('summary', { textContent: 'Who can find and pay you' }),
      el('div', { className: 'recv-settings' },
        check(`Find me by username, @${me.username}`, 'findByUsername'),
        check('Find me by my exact email (never shown)', 'findByEmail'),
        el('label', { className: 'label' }, 'Who can pay me', who),
        el('label', { className: 'check' }, priv, 'Private receiving: one-time addresses, when the wallet has a spare account'),
        recv.attemptsToday ? el('p', { className: 'hint', textContent: `${recv.attemptsToday} unfinished payment${recv.attemptsToday === 1 ? '' : 's'} to you today.` }) : undefined)),
  );
}
