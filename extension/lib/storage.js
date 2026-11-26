// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The wallet's persistent state (extension/ARCHITECTURE.md § Storage): one
// object under the key `wallet` in chrome.storage.local, versioned, with a
// migration hook. Also the error every lib module throws: { code, message },
// codes as the message API lists them.
//
// `area` is anything shaped like chrome.storage.local: get(key) -> { [key]: value },
// set({ [key]: value }). memoryArea() is one for tests and for the session store.

export const SCHEMA_VERSION = 1;
export const STORAGE_KEY = 'wallet';
export const NETWORKS = ['preview', 'preprod', 'mainnet', 'dev'];

export const CODES = ['LOCKED', 'BAD_PASSWORD', 'NOT_FOUND', 'INVALID', 'INSUFFICIENT_FUNDS', 'NETWORK', 'REFUSED', 'MAINNET_DISABLED'];

export class WalletError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'WalletError';
    this.code = code;
  }

  toJSON() {
    return { code: this.code, message: this.message };
  }
}

/** A WalletError to throw: `throw fail('INVALID', 'why')`. */
export const fail = (code, message) => new WalletError(code, message);

export const DEFAULT_SETTINGS = Object.freeze({
  autoLockMinutes: 15,
  mainnetEnabled: false,
  currency: null,
  devServer: 'http://localhost:8787',
});

export function defaults() {
  return {
    v: SCHEMA_VERSION,
    vault: null,
    active: null,
    network: 'preview',
    settings: { ...DEFAULT_SETTINGS },
    sites: {},
    addressBook: [],
    cardafin: null,
  };
}

/**
 * Migrations, by the version they upgrade *from*: MIGRATIONS[n](state) returns
 * the state at version n + 1. Version 1 is the first; add entries here.
 */
export const MIGRATIONS = {};

/** Whatever was stored -> the current schema, defaults filled in. */
export function migrate(raw) {
  if (raw === undefined || raw === null) return defaults();
  if (typeof raw !== 'object') throw fail('INVALID', 'the stored wallet is not an object');
  let state = structuredClone(raw);
  let v = Number(state.v ?? 1);
  if (v > SCHEMA_VERSION) throw fail('INVALID', `the stored wallet is from a newer version (schema ${v})`);
  while (v < SCHEMA_VERSION) {
    const step = MIGRATIONS[v];
    if (!step) throw fail('INVALID', `no migration from schema ${v}`);
    state = step(state);
    v += 1;
  }
  const base = defaults();
  return {
    ...base,
    ...state,
    v: SCHEMA_VERSION,
    settings: { ...base.settings, ...(state.settings ?? {}) },
    sites: state.sites ?? {},
    addressBook: state.addressBook ?? [],
  };
}

/** Read / write the wallet state through an area. Writes are serialised. */
export function createStore(area, key = STORAGE_KEY) {
  let chain = Promise.resolve();
  const read = async () => migrate((await area.get(key))?.[key]);
  const write = async (state) => {
    await area.set({ [key]: state });
  };
  return {
    read,
    write,
    /** fn(state) mutates or returns a new state; the result is written and returned. */
    update(fn) {
      const run = chain.then(async () => {
        const state = await read();
        const next = (await fn(state)) ?? state;
        await write(next);
        return next;
      });
      chain = run.catch(() => {});
      return run;
    },
  };
}

/** An in-memory area with chrome.storage's get/set shape. */
export function memoryArea(initial = {}) {
  const data = new Map(Object.entries(structuredClone(initial)));
  return {
    data,
    async get(key) {
      if (key === null || key === undefined) return Object.fromEntries([...data].map(([k, v]) => [k, structuredClone(v)]));
      const keys = Array.isArray(key) ? key : [key];
      const out = {};
      for (const k of keys) if (data.has(k)) out[k] = structuredClone(data.get(k));
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) data.set(k, structuredClone(v));
    },
    async remove(key) {
      for (const k of Array.isArray(key) ? key : [key]) data.delete(k);
    },
  };
}
