// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Page world (manifest "world": "MAIN"): window.cardano.cardafin, the CIP-30
// entry point a dApp discovers. It holds nothing secret and decides nothing:
// every call goes over a private MessageChannel to content/bridge.js, and the
// background decides by the origin Chrome reports for this tab.
//
// The channel: this script makes a MessageChannel and hands one port to the
// bridge with a window message. Only the bridge (and anything else listening
// at that instant) sees that one message; the calls and answers after it
// travel on the port, not on window. If the bridge was not listening yet, it
// says so when it starts and a new channel is made.

(() => {
  if (window.cardano?.cardafin) return;

  const HELLO = 'cardafin-wallet:connect';
  const READY = 'cardafin-wallet:bridge-ready';
  const ICON = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA0MCA0MCIgZmlsbD0ibm9uZSI+CiAgPHJlY3Qgd2lkdGg9IjQwIiBoZWlnaHQ9IjQwIiByeD0iMTAiIGZpbGw9IiMxNDU2ZjAiLz4KICA8cGF0aCBkPSJNMjkgMTFhMTIgMTIgMCAxIDAgMCAxOE0yNSAxNWE3IDcgMCAxIDAgMCAxMCIgc3Ryb2tlPSIjZmZmIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIvPgogIDxwYXRoIGQ9Ik0yMCAyMGgxMCIgc3Ryb2tlPSIjZmZmIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIvPgogIDxjaXJjbGUgY3g9IjMwIiBjeT0iMjAiIHI9IjIuNiIgZmlsbD0iI2ZmZiIvPgo8L3N2Zz4K';

  const waiting = new Map();
  let port;
  let acked = false;
  let counter = 0;
  const queued = [];

  function onReply(event) {
    const data = event.data;
    if (data?.type === 'ack') {
      acked = true;
      for (const message of queued.splice(0)) port.postMessage(message);
      return;
    }
    const entry = waiting.get(data?.id);
    if (!entry) return;
    waiting.delete(data.id);
    if (data.ok) entry.resolve(data.value);
    else entry.reject(Object.freeze({ ...(data.error ?? { code: -2, info: 'the wallet did not answer' }) }));
  }

  function open() {
    const channel = new MessageChannel();
    port = channel.port1;
    port.onmessage = onReply;
    window.postMessage({ type: HELLO }, window.location.origin, [channel.port2]);
  }

  window.addEventListener('message', (event) => {
    if (event.source === window && event.data?.type === READY && !acked) open();
  });
  open();

  function call(method, args = []) {
    return new Promise((resolve, reject) => {
      counter += 1;
      const id = counter;
      waiting.set(id, { resolve, reject });
      const message = { id, method, args };
      if (acked) port.postMessage(message);
      else queued.push(message);
    });
  }

  const api = Object.freeze({
    getNetworkId: () => call('getNetworkId'),
    getExtensions: () => call('getExtensions'),
    getUtxos: (amount, paginate) => call('getUtxos', [amount, paginate]),
    getCollateral: (params) => call('getCollateral', [params]),
    getBalance: () => call('getBalance'),
    getUsedAddresses: (paginate) => call('getUsedAddresses', [paginate]),
    getUnusedAddresses: () => call('getUnusedAddresses'),
    getChangeAddress: () => call('getChangeAddress'),
    getRewardAddresses: () => call('getRewardAddresses'),
    signTx: (tx, partialSign = false) => call('signTx', [tx, partialSign]),
    signData: (address, payload) => call('signData', [address, payload]),
    submitTx: (tx) => call('submitTx', [tx]),
    experimental: Object.freeze({}),
  });

  const wallet = Object.freeze({
    name: 'Cardafin Wallet',
    icon: ICON,
    apiVersion: '1.0.0',
    supportedExtensions: Object.freeze([]),
    isEnabled: () => call('isEnabled'),
    enable: async () => {
      await call('enable');
      return api;
    },
  });

  window.cardano = window.cardano || {};
  Object.defineProperty(window.cardano, 'cardafin', { value: wallet, enumerable: true, configurable: false, writable: false });
})();
