// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The isolated-world half of the page connection. It relays CIP-30 calls
// from content/inject.js to the background and the answers back. It never
// decides anything: the background identifies the page by the sender Chrome
// reports, not by anything in these messages.

(() => {
  const FROM_PAGE = 'cardafin-test-wallet:page';
  const FROM_WALLET = 'cardafin-test-wallet:wallet';

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.source !== FROM_PAGE) return;
    const { id, method, params } = event.data;
    const reply = (body) => window.postMessage({ source: FROM_WALLET, id, ...body }, window.location.origin);

    chrome.runtime
      .sendMessage({ type: 'cip30', method: String(method), params: Array.isArray(params) ? params : [] })
      .then((answer) => reply(answer ?? { error: { code: -2, info: 'the wallet did not answer' } }))
      .catch((error) => reply({ error: { code: -2, info: `the wallet is unavailable: ${error?.message ?? error}` } }));
  });
})();
