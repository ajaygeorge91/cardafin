// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A person's public profile, at /@username: what anyone may see — the
// username and the name they chose to show — and a way to pay them, if they
// can be paid. Never their emails or wallets.

import { api, messageOf } from './api.mjs';
import { searchPayees } from './auth.mjs';
import { showSignedIn } from './nav.mjs';

/** The username a path or query names: "/@grace_k" or "?u=grace_k" → "grace_k". */
export function usernameFrom(pathname, search = '') {
  const m = /^\/@([A-Za-z0-9_]{1,30})$/.exec(pathname);
  if (m) return m[1].toLowerCase();
  const u = new URLSearchParams(search).get('u');
  return u && /^@?[A-Za-z0-9_]{1,30}$/.test(u) ? u.replace(/^@/, '').toLowerCase() : null;
}

const MONTH = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' });

/** "On cardafin since November 2026". */
export function sinceText(ms) {
  return `On cardafin since ${MONTH.format(ms)}`;
}

const doc = globalThis.document;

function el(tag, props = {}, ...children) {
  const node = Object.assign(doc.createElement(tag), props);
  node.append(...children.filter((c) => c !== undefined && c !== null && c !== false));
  return node;
}

function toast(text) {
  const t = doc.querySelector('#toast');
  t.textContent = text;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2200);
}

function message(title, text) {
  return el('div', { className: 'empty' }, el('h1', { textContent: title }), el('p', { className: 'muted', textContent: text }));
}

async function render() {
  const root = doc.querySelector('#person');
  const username = usernameFrom(location.pathname, location.search);
  if (!username) {
    root.replaceChildren(message('No one here', 'A profile lives at /@username.'));
    return;
  }
  let person;
  try {
    person = await api(`/v1/profiles/public?username=${encodeURIComponent(username)}`);
  } catch (error) {
    root.replaceChildren(error?.status === 404
      ? message(`No one is @${username}`, 'Check the spelling: usernames are 3–30 letters, digits and underscores.')
      : message('Could not load this profile', messageOf(error)));
    return;
  }
  doc.title = `${person.displayName ?? `@${person.username}`} · cardafin`;
  const me = await showSignedIn();
  const initial = (person.displayName ?? person.username).charAt(0).toUpperCase();
  const link = `${location.origin}/@${person.username}`;
  const copy = el('button', { type: 'button', className: 'btn btn-ghost', textContent: 'Copy link' });
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(link);
      toast('Profile link copied.');
    } catch {
      toast(link);
    }
  });

  const line = (text, action) => el('div', { className: 'line' }, el('p', {}, ...text), action ?? null);
  let pay;
  if (me?.username === person.username) {
    pay = line([el('b', { textContent: 'This is you. ' }), 'This is all anyone sees of your profile.'], el('a', { className: 'btn btn-ghost', href: '/profile', textContent: 'Edit' }));
  } else if (!me) {
    pay = line([el('b', { textContent: `Pay @${person.username}. ` }), 'Sign in and pay them by username.'], el('a', { className: 'btn btn-primary', href: '/signin', textContent: 'Sign in' }));
  } else {
    let payable = false;
    try {
      const found = await searchPayees(person.username);
      payable = found.people.some((p) => p.username === person.username);
    } catch {
      payable = false;
    }
    pay = payable
      ? line([el('b', { textContent: `Pay @${person.username}. ` }), 'It lands at an address made for this one payment.'], el('a', { className: 'btn btn-primary', href: `/send?to=${encodeURIComponent(`@${person.username}`)}`, textContent: 'Pay' }))
      : line([el('b', { textContent: `@${person.username} cannot be paid yet. ` }), 'They have no wallet here, or do not take payments by username.']);
  }

  root.replaceChildren(
    el('div', { className: 'head' },
      el('span', { className: 'avatar lg', textContent: initial }),
      el('div', { className: 'who' },
        el('h1', { textContent: person.displayName ?? `@${person.username}` }),
        person.displayName ? el('div', { className: 'handle', textContent: `@${person.username}` }) : null,
        el('div', { className: 'since', textContent: sinceText(person.memberSince) })),
      copy),
    pay,
  );
}

if (doc?.querySelector('#person')) render();
