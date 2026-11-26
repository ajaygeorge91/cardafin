// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What every Cardafin Wallet page shares: talking to the background, and a few
// DOM helpers. Inside the extension, call() goes to the service worker. Opened
// as a plain file or from a local static server (no chrome.runtime), it answers
// from ui/mock.js instead, so the pages can be built and screenshotted without
// loading the extension.

const inExtension = typeof chrome !== 'undefined' && !!chrome.runtime?.id;

let mock;
async function mockCall(method, params) {
  mock ??= await import('./mock.js');
  return mock.answer(method, params ?? {});
}

/** Ask the background. Resolves to the value; throws { code, message }. */
export async function call(method, params) {
  if (!inExtension) return mockCall(method, params);
  const res = await chrome.runtime.sendMessage({ type: 'ui', method, params: params ?? {} });
  if (!res) throw { code: 'NETWORK', message: 'The wallet did not answer. Reload the extension.' };
  if (!res.ok) throw res.error;
  return res.value;
}

/** $('#id') — one element, or throws so a missing hook is loud. */
export function $(selector, root = document) {
  const el = root.querySelector(selector);
  if (!el) throw new Error(`missing ${selector}`);
  return el;
}

export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

/** h('div', { className: 'row', onclick }, child, 'text', …) */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat().filter((c) => c !== undefined && c !== null && c !== false));
  return el;
}

/** Format a base-unit quantity string with its decimals: ('4581090000', 6) -> '4,581.09'. */
export function formatQuantity(quantity, decimals = 0, { maxFraction = decimals, signed = false } = {}) {
  let q = BigInt(quantity);
  const negative = q < 0n;
  if (negative) q = -q;
  const base = 10n ** BigInt(decimals);
  const whole = (q / base).toLocaleString('en-US');
  let frac = decimals > 0 ? (q % base).toString().padStart(decimals, '0').slice(0, maxFraction) : '';
  if (decimals > 0 && maxFraction === decimals) frac = frac.replace(/0+$/, '').padEnd(Math.min(2, decimals), '0');
  const text = frac ? `${whole}.${frac}` : whole;
  return `${negative ? '−' : signed ? '+' : ''}${text}`;
}

/** 'addr_test1qr4v7y…2swftxa8' */
export const shorten = (s, head = 12, tail = 8) => (s && s.length > head + tail + 1 ? `${s.slice(0, head)}…${s.slice(-tail)}` : s ?? '');

/** A toast at the bottom of the page. */
export function toast(text, { error = false } = {}) {
  let el = document.querySelector('.toast');
  if (!el) {
    el = h('div', { className: 'toast', role: 'status' });
    document.body.append(el);
  }
  el.textContent = text;
  el.classList.toggle('error', error);
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), 2600);
}

/** Copy text and say so. */
export async function copy(text, label = 'Copied') {
  await navigator.clipboard.writeText(text);
  toast(label);
}

/** The message an error should show. */
export const errorText = (e) => e?.message ?? String(e);
