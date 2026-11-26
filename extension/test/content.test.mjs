// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The manifest, and the page connection: content/inject.js and
// content/bridge.js run in one simulated window (each in its own vm context,
// as the page and isolated worlds are), talking over the MessageChannel the
// way Chrome runs them.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('manifest: MV3, the name, permissions, content scripts and a strict CSP', () => {
  const m = JSON.parse(read('manifest.json'));
  assert.equal(m.manifest_version, 3);
  assert.equal(m.name, 'Cardafin Wallet');
  assert.equal(m.version, '0.1.0');
  assert.deepEqual(Object.keys(m.icons), ['16', '32', '48', '128']);
  assert.equal(m.action.default_popup, 'ui/popup.html');
  assert.deepEqual(m.background, { service_worker: 'background.js', type: 'module' });
  assert.deepEqual(m.permissions, ['storage', 'alarms']);
  for (const host of ['https://*.koios.rest/*', 'http://localhost/*', 'http://127.0.0.1/*', 'https://cardafin.com/*']) assert.ok(m.host_permissions.includes(host), host);
  const [bridge, inject] = m.content_scripts;
  assert.deepEqual([bridge.js, bridge.matches, bridge.run_at, bridge.world], [['content/bridge.js'], ['<all_urls>'], 'document_start', undefined]);
  assert.deepEqual([inject.js, inject.matches, inject.run_at, inject.world], [['content/inject.js'], ['<all_urls>'], 'document_start', 'MAIN']);
  assert.equal(m.content_security_policy.extension_pages, "script-src 'self'; object-src 'self'");
  for (const p of Object.values(m.icons)) assert.ok(readFileSync(new URL(`../${p}`, import.meta.url)).length > 0);
});

/** One window, two worlds. `answer(message)` is the background. */
function page(answer, { bridgeFirst = true } = {}) {
  const target = new EventTarget();
  const window = {
    location: { origin: 'https://dapp.example' },
    addEventListener: (...a) => target.addEventListener(...a),
    postMessage(data, origin, transfer = []) {
      assert.equal(origin, 'https://dapp.example');
      setTimeout(() => {
        const event = new Event('message');
        Object.assign(event, { data, source: window, ports: transfer });
        target.dispatchEvent(event);
      }, 0);
    },
  };
  const sent = [];
  const chrome = { runtime: { sendMessage: async (m) => { sent.push(m); return answer(m); } } };
  const channels = [];
  class TrackedChannel extends MessageChannel {
    constructor() {
      super();
      channels.push(this);
    }
  }
  const mainWorld = vm.createContext({ window, MessageChannel: TrackedChannel, Object, Promise, Map });
  const isolated = vm.createContext({ window, chrome, Array });
  const run = (ctx, file) => vm.runInContext(read(file), ctx);
  if (bridgeFirst) {
    run(isolated, 'content/bridge.js');
    run(mainWorld, 'content/inject.js');
  } else {
    run(mainWorld, 'content/inject.js');
    run(isolated, 'content/bridge.js');
  }
  return { cardano: window.cardano, sent, close: () => channels.forEach((c) => { c.port1.close(); c.port2.close(); }) };
}

for (const bridgeFirst of [true, false]) {
  test(`window.cardano.cardafin relays calls and errors (bridge ${bridgeFirst ? 'first' : 'second'})`, async () => {
    const { cardano, sent, close } = page((m) => {
      if (m.method === 'getBalance') return { ok: true, value: '1a000f4240' };
      if (m.method === 'enable') return { ok: true, value: true };
      return { ok: false, error: { kind: 'APIError', code: -3, info: 'not connected' } };
    }, { bridgeFirst });
    const w = cardano.cardafin;
    assert.equal(w.name, 'Cardafin Wallet');
    assert.equal(w.apiVersion, '1.0.0');
    assert.match(w.icon, /^data:image\/svg\+xml;base64,/);
    assert.deepEqual([...w.supportedExtensions], []);
    assert.equal(Object.isFrozen(w), true);
    const api = await w.enable();
    assert.equal(await api.getBalance(), '1a000f4240');
    await assert.rejects(api.getUtxos(undefined, { page: 0, limit: 5 }), (e) => e.code === -3 && e.info === 'not connected');
    assert.deepEqual(sent.map((m) => [m.type, m.method]), [['cip30', 'enable'], ['cip30', 'getBalance'], ['cip30', 'getUtxos']]);
    assert.deepEqual(sent[2].args, [undefined, { page: 0, limit: 5 }]);
    close();
  });
}
