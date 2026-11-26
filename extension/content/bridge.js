// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Isolated world: relays CIP-30 calls from content/inject.js to the background
// and the answers back, over the MessageChannel port inject.js hands over. It
// decides nothing; the background identifies the page by the sender Chrome
// reports, never by anything in these messages.

(() => {
  const HELLO = 'cardafin-wallet:connect';
  const READY = 'cardafin-wallet:bridge-ready';

  function relay(port, event) {
    const { id, method, args } = event.data ?? {};
    if (typeof method !== 'string') return;
    const reply = (body) => port.postMessage({ id, ...body });
    chrome.runtime
      .sendMessage({ type: 'cip30', method, args: Array.isArray(args) ? args : [] })
      .then((answer) => reply(answer ?? { ok: false, error: { kind: 'APIError', code: -2, info: 'the wallet did not answer' } }))
      .catch(() => reply({ ok: false, error: { kind: 'APIError', code: -2, info: 'the wallet is unavailable' } }));
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.type !== HELLO || !event.ports?.[0]) return;
    const port = event.ports[0];
    port.onmessage = (e) => relay(port, e);
    port.postMessage({ type: 'ack' });
  });

  // In case inject.js spoke before this listener existed.
  window.postMessage({ type: READY }, window.location.origin);
})();
