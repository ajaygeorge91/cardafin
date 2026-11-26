// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The few line icons the popup, approve window and welcome page use. Static
// markup only — no page or site data ever goes into these strings.

const P = {
  chevron: '<path d="m6 9 6 6 6-6"/>',
  expand: '<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>',
  send: '<path d="M7 17 17 7M9 7h8v8"/>',
  receive: '<path d="M17 7 7 17M15 17H7V9"/>',
  stake: '<path d="M12 3v18M3 12h18"/><circle cx="12" cy="12" r="4"/>',
  back: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
};

/** An inline SVG icon element. */
export function icon(name, { size = 20, stroke = 'currentColor', width = 2 } = {}) {
  const t = document.createElement('template');
  t.innerHTML = `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${P[name] ?? ''}</svg>`;
  return t.content.firstChild;
}

/** The Cardafin mark as an <img>. */
export function mark(size = 48) {
  const img = document.createElement('img');
  img.src = new URL('../mark.svg', import.meta.url).href;
  img.alt = '';
  img.width = size;
  img.height = size;
  return img;
}

/** Open a page of the extension (or any URL) in a tab; outside the extension, a new window. */
export function openTab(url) {
  const inExtension = typeof chrome !== 'undefined' && !!chrome.runtime?.id;
  const absolute = /^https?:/.test(url);
  if (inExtension && chrome.tabs?.create) {
    chrome.tabs.create({ url: absolute ? url : chrome.runtime.getURL(`ui/${url}`) });
  } else {
    window.open(absolute ? url : new URL(`../${url}`, import.meta.url).href, '_blank', 'noopener');
  }
}
