// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The page-world half: defines window.cardano.cardafinweb, the CIP-30
// entry point a dApp discovers. Runs at document_start in the page's own
// JavaScript world (manifest "world": "MAIN"), so it can add to
// window.cardano — and so it holds nothing secret. Every call is a message
// to content/bridge.js; the key never comes near this file.

(() => {
  const FROM_PAGE = 'cardafin-test-wallet:page';
  const FROM_WALLET = 'cardafin-test-wallet:wallet';
  const ICON = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTQiIGZpbGw9IiMwYjFjMzMiLz48cGF0aCBkPSJNMTggMjRhNiA2IDAgMCAxIDYtNmgxOGE0IDQgMCAwIDEgNCA0djJIMjRhNiA2IDAgMCAwIDAgMTJoMjR2MTBhNCA0IDAgMCAxLTQgNEgyNGE2IDYgMCAwIDEtNi02WiIgZmlsbD0iIzcyYmJlYyIvPjxyZWN0IHg9IjM2IiB5PSIzMCIgd2lkdGg9IjE0IiBoZWlnaHQ9IjEwIiByeD0iMyIgZmlsbD0iI2VmYjQ4ZSIvPjx0ZXh0IHg9IjMyIiB5PSI2MSIgZm9udC1mYW1pbHk9InNhbnMtc2VyaWYiIGZvbnQtc2l6ZT0iOSIgZm9udC13ZWlnaHQ9IjcwMCIgdGV4dC1hbmNob3I9Im1pZGRsZSIgZmlsbD0iI2VmYjQ4ZSI+V0VCPC90ZXh0Pjwvc3ZnPg==';

  const waiting = new Map();
  let counter = 0;

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.source !== FROM_WALLET) return;
    const entry = waiting.get(event.data.id);
    if (!entry) return;
    waiting.delete(event.data.id);
    if (event.data.error) entry.reject(event.data.error);
    else entry.resolve(event.data.result);
  });

  function call(method, params = []) {
    return new Promise((resolve, reject) => {
      counter += 1;
      const id = `${Date.now()}-${counter}-${Math.random().toString(16).slice(2)}`;
      waiting.set(id, { resolve, reject });
      window.postMessage({ source: FROM_PAGE, id, method, params }, window.location.origin);
    });
  }

  // CIP-30 §"Full API". Hex in, hex out, errors as { code, info }.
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
    signTx: (tx, partialSign) => call('signTx', [tx, partialSign]),
    signData: (address, payload) => call('signData', [address, payload]),
    submitTx: (tx) => call('submitTx', [tx]),
    // Not CIP-30: the account public key (as CIP-104 proposes) — of the
    // active account, or of every account at once — and the account's
    // CIP-1852 index. They ask the person first, unless the person already
    // said yes when connecting.
    experimental: Object.freeze({
      getAccountPub: () => call('getAccountPub'),
      getAccountPubs: () => call('getAccountPubs'),
      getAccountIndex: () => call('getAccountIndex'),
      getWalletName: () => call('getWalletName'),
    }),
  });

  const provider = Object.freeze({
    name: 'Cardafin Web Wallet',
    icon: ICON,
    apiVersion: '1.0.0',
    supportedExtensions: Object.freeze([Object.freeze({ cip: 104 })]),
    isEnabled: () => call('isEnabled'),
    // CIP-30 enable({ extensions }): asking for { cip: 104 } adds "and share
    // the account keys" to the same connection window.
    enable: async (options) => {
      const extensions = Array.isArray(options?.extensions) ? options.extensions.map((e) => ({ cip: Number(e?.cip) })) : [];
      await call('enable', [{ extensions }]);
      return api;
    },
  });

  window.cardano = window.cardano || {};
  Object.defineProperty(window.cardano, 'cardafinweb', { value: provider, enumerable: true, configurable: false });
})();
