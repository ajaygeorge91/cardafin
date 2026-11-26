// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The service worker: chrome.* wiring around lib/service.js, which holds every
// rule. It tells the wallet's own pages from websites by the sender Chrome
// reports (never by what a message claims), keeps state in
// chrome.storage.local, the unlock time in chrome.storage.session, sets the
// auto-lock alarm, and opens the approve window (closing it is a reject).
// It logs nothing about requests.

import { createService, toUiError } from './lib/service.js';
import { toWireError } from './lib/cip30.js';
import { createProvider } from './lib/providers/index.js';
import * as tx from './lib/tx.js';
import * as assets from './lib/assets.js';
import * as cardafin from './lib/cardafin.js';

const EXTENSION_ORIGIN = new URL(chrome.runtime.getURL('')).origin;
const LOCK_ALARM = 'autolock';

// Memory only, and only for the extension's own pages and this worker.
chrome.storage.session.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' }).catch?.(() => {});

const service = createService({
  storage: chrome.storage.local,
  session: chrome.storage.session,
  fetch: (...args) => globalThis.fetch(...args),
  providerFor: (network, { fetch, devServer }) => createProvider({ network, fetch, devServer }),
  tx,
  assets,
  cardafin,
  async openWindow(id) {
    const win = await chrome.windows.create({
      url: chrome.runtime.getURL(`ui/approve.html?id=${encodeURIComponent(id)}`),
      type: 'popup',
      width: 360,
      height: 620,
      focused: true,
    });
    return win.id;
  },
  async closeWindow(windowId) {
    await chrome.windows.remove(windowId).catch(() => {});
  },
  async scheduleLock(when) {
    if (when) await chrome.alarms.create(LOCK_ALARM, { when });
    else await chrome.alarms.clear(LOCK_ALARM);
  },
});

chrome.windows.onRemoved.addListener((windowId) => service.windowClosed(windowId));

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === LOCK_ALARM) service.alarm().catch(() => {});
});

const isWalletPage = (sender) => sender.id === chrome.runtime.id && (sender.origin === EXTENSION_ORIGIN || sender.url?.startsWith(`${EXTENSION_ORIGIN}/`));

async function handle(message, sender) {
  if (message?.type === 'ui') {
    if (!isWalletPage(sender)) return { ok: false, error: { code: 'REFUSED', message: 'not from the wallet' } };
    try {
      return { ok: true, value: await service.handle({ method: String(message.method), params: message.params ?? {} }) };
    } catch (error) {
      return { ok: false, error: toUiError(error) };
    }
  }

  if (message?.type === 'cip30') {
    // A content script in a web page's tab: the origin is Chrome's word, not the page's.
    if (!sender.tab || isWalletPage(sender) || sender.frameId !== 0) return { ok: false, error: { kind: 'APIError', code: -3, info: 'refused' } };
    const origin = sender.origin ?? (sender.url ? new URL(sender.url).origin : '');
    try {
      return { ok: true, value: await service.cip30(origin, String(message.method), message.args) };
    } catch (error) {
      return { ok: false, error: toWireError(error) };
    }
  }

  return undefined;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handle(message, sender).then(sendResponse, () => sendResponse({ ok: false, error: { code: 'INVALID', message: 'Something went wrong in the wallet.' } }));
  return true; // answered asynchronously
});

// A page that holds a port open (the approve window) keeps this worker alive
// while a person decides; nothing is exchanged on it.
chrome.runtime.onConnect.addListener((port) => {
  port.onMessage.addListener(() => {});
});
