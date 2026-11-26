// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The extension's service worker: chrome.* wiring around lib/service.js,
// which holds every rule. Three jobs here:
//   * tell page requests (from content/bridge.js) from the wallet's own
//     pages, by the sender Chrome reports — never by what a message claims;
//   * keep state in chrome.storage.local;
//   * open the approval window, and treat closing it as "no".

import { createWalletService, toWireError } from './lib/service.js';

const EXTENSION_ORIGIN = `chrome-extension://${chrome.runtime.id}`;

const storage = {
  get: () => chrome.storage.local.get(null),
  set: (patch) => chrome.storage.local.set(patch),
};

/** Approval windows waiting for a decision, by request id. */
const pending = new Map();

async function askUser(request) {
  const id = crypto.randomUUID();
  const decision = new Promise((resolve) => pending.set(id, { request, resolve, windowId: undefined }));
  const win = await chrome.windows.create({
    url: chrome.runtime.getURL(`ui/approve.html?id=${id}`),
    type: 'popup',
    width: 460,
    height: 680,
    focused: true,
  });
  const entry = pending.get(id);
  if (entry) entry.windowId = win.id;
  return decision;
}

chrome.windows.onRemoved.addListener((windowId) => {
  for (const [id, entry] of pending) {
    if (entry.windowId === windowId) {
      pending.delete(id);
      entry.resolve(false);
    }
  }
});

const service = createWalletService({ storage, askUser });

// The test wallets are offered once each: on a new install all of them, on
// an update the ones added since. The ids offered are remembered, so a
// wallet the person removed is not brought back on the next start. Messages
// wait for this, so nothing races it.
const FIRST_SIX = ['alice', 'bob', 'carol', 'dave', 'erin', 'frank'];
const ready = (async () => {
  const { testWalletsOffered, testWalletsOfferedIds } = await chrome.storage.local.get(['testWalletsOffered', 'testWalletsOfferedIds']);
  const offered = testWalletsOfferedIds ?? (testWalletsOffered ? FIRST_SIX : []);
  const result = await service.wallet('offerTestWallets', [offered]);
  await chrome.storage.local.set({ testWalletsOfferedIds: result.offered });
})().catch(() => {});

async function handle(message, sender) {
  await ready;
  const fromWalletPage = sender.origin === EXTENSION_ORIGIN || sender.url?.startsWith(`${EXTENSION_ORIGIN}/`);

  if (message?.type === 'cip30' && !fromWalletPage && sender.tab) {
    try {
      return { result: await service.page(sender.origin, message.method, message.params) };
    } catch (error) {
      return { error: toWireError(error) };
    }
  }

  if (message?.type === 'wallet' && fromWalletPage) {
    try {
      return { result: await service.wallet(message.method, message.params) };
    } catch (error) {
      return { error: { info: error.message } };
    }
  }

  if (message?.type === 'approval' && fromWalletPage) {
    const entry = pending.get(message.id);
    if (!entry) return { error: { info: 'this request is no longer waiting' } };
    if (message.action === 'get') return { result: entry.request };
    pending.delete(message.id);
    // A connection can carry one choice with it: whether the account keys go too.
    entry.resolve(message.action === 'approve' ? { approved: true, shareKeys: message.shareKeys === true } : false);
    return { result: true };
  }

  return { error: { code: -1, info: 'unrecognised message' } };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handle(message, sender).then(sendResponse);
  return true; // the answer is asynchronous
});

// The approval page holds a port open while it is showing, which keeps this
// worker alive for as long as a person takes to decide.
chrome.runtime.onConnect.addListener((port) => {
  port.onMessage.addListener(() => {});
});
