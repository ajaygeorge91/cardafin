// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Assets as a person sees them: a name, a ticker, decimals, an image — from
// whatever the chain says about a token. Pure functions, plus one that asks
// a provider (`describeAssets`).
//
//   unit         'lovelace', or policyId (56 hex) + assetNameHex (0–64 hex)
//   fingerprint  CIP-14 (asset1…), from the core
//   names        CIP-68 reference datum (label 100) for a user token (222 NFT,
//                333 fungible), else CIP-25 (label 721 in the minting
//                transaction), else the token registry, else the asset name
//   tickers and decimals from the token registry, else CIP-68, else CIP-25
//   images       ipfs:// -> https://ipfs.io/ipfs/, ar:// -> https://arweave.net/,
//                https:// and data:image/ as they are; anything else: none
//
// ADA is listed first, by convention of the list. It is one row among
// others: nothing here adds assets up into a total.

import { unitFingerprint } from '../vendor/core/fingerprint.js';

export const LOVELACE = 'lovelace';
export const ADA = { unit: LOVELACE, policyId: '', assetNameHex: '', name: 'ADA', ticker: 'ADA', decimals: 6, fingerprint: null, isNft: false, image: null };

const HEX = /^[0-9a-f]*$/;

/** A unit from its parts. */
export function unitOf(policyId, assetNameHex = '') {
  const p = String(policyId).toLowerCase();
  const n = String(assetNameHex).toLowerCase();
  if (p.length !== 56 || !HEX.test(p) || n.length > 64 || n.length % 2 || !HEX.test(n)) throw new Error('a unit is a 56-hex policy id and an asset name of up to 32 bytes');
  return p + n;
}

/** { policyId, assetNameHex } of a unit ('lovelace' has neither). */
export function splitUnit(unit) {
  if (unit === LOVELACE) return { policyId: '', assetNameHex: '' };
  return { policyId: unit.slice(0, 56), assetNameHex: unit.slice(56) };
}

export function isUnit(unit) {
  return unit === LOVELACE || (typeof unit === 'string' && unit.length >= 56 && unit.length <= 120 && unit.length % 2 === 0 && HEX.test(unit));
}

/** CIP-14 fingerprint (asset1…); null for ada. */
export function fingerprintOf(unit) {
  return unit === LOVELACE ? null : unitFingerprint(unit);
}

const hexToBytes = (hex) => Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16));

/** UTF-8 text from hex, or null when it is not printable text. */
export function hexToText(hex) {
  if (!hex) return '';
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(hexToBytes(hex));
    // eslint-disable-next-line no-control-regex
    return /[\u0000-\u001f\u007f]/.test(text) ? null : text;
  } catch {
    return null;
  }
}

const textToHex = (text) => [...new TextEncoder().encode(text)].map((b) => b.toString(16).padStart(2, '0')).join('');

// --- CIP-67 labels --------------------------------------------------------------------------

/** CRC-8 (polynomial 0x07), as CIP-67 checks its label with. */
function crc8(bytes) {
  let c = 0;
  for (const b of bytes) {
    c ^= b;
    for (let i = 0; i < 8; i++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
  }
  return c;
}

/** The 4-byte CIP-67 prefix for a label, as hex ("000de140" for 222). */
export function labelPrefix(label) {
  const n = label.toString(16).padStart(4, '0');
  const crc = crc8([label >> 8, label & 0xff]).toString(16).padStart(2, '0');
  return `0${n}${crc}0`;
}

export const CIP68 = { reference: 100, nft: 222, ft: 333, rft: 444 };

/** The CIP-67 label of an asset name, checksum checked, and the name after it; or null. */
export function cip67Of(assetNameHex) {
  if (!assetNameHex || assetNameHex.length < 8) return null;
  const head = assetNameHex.slice(0, 8);
  if (head[0] !== '0' || head[7] !== '0') return null;
  const label = parseInt(head.slice(1, 5), 16);
  if (labelPrefix(label) !== head) return null;
  return { label, nameHex: assetNameHex.slice(8) };
}

/** For a CIP-68 user token (222, 333, 444): the unit of its reference token (100). Else null. */
export function referenceUnitOf(unit) {
  const { policyId, assetNameHex } = splitUnit(unit);
  const c = cip67Of(assetNameHex);
  if (!c || c.label === CIP68.reference) return null;
  return policyId + labelPrefix(CIP68.reference) + c.nameHex;
}

/** A name to show for an asset name with nothing better: its text, without a CIP-67 prefix; else its hex. */
export function displayName(assetNameHex) {
  const c = cip67Of(assetNameHex);
  const hex = c ? c.nameHex : assetNameHex;
  const text = hexToText(hex);
  return text === null || text === '' ? (hex || '(no name)') : text;
}

// --- metadata ---------------------------------------------------------------------------------

/** Metadata text: a string, or a list of strings (CIP-25 splits at 64 bytes). */
function text(v) {
  if (typeof v === 'string') return v;
  if (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string')) return v.join('');
  return null;
}

/** A URL an <img> may load: ipfs and arweave through public gateways, https and data images as they are. */
export function imageUrl(src) {
  const s = text(src);
  if (!s) return null;
  const t = s.trim();
  if (/^ipfs:\/\//i.test(t)) return `https://ipfs.io/ipfs/${t.replace(/^ipfs:\/\/(ipfs\/)?/i, '')}`;
  if (/^ar:\/\//i.test(t)) return `https://arweave.net/${t.slice(5)}`;
  if (/^https:\/\//i.test(t)) return t;
  if (/^data:image\/[a-z0-9.+-]+(;base64)?,/i.test(t)) return t;
  if (/^(Qm[1-9A-HJ-NP-Za-km-z]{44}|bafy[a-z2-7]{50,})/.test(t)) return `https://ipfs.io/ipfs/${t}`;
  return null;
}

const decimalsOf = (v) => {
  const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
  return Number.isInteger(n) && n >= 0 && n <= 19 ? n : null;
};

/**
 * CIP-25 (label 721) for one asset: { name, image, description, ticker, decimals }, or null.
 * Accepts the 721 object itself or a whole metadata map with a "721" key;
 * asset names as text (v1) or hex (v2).
 */
export function readCip25(metadata, policyId, assetNameHex) {
  if (!metadata || typeof metadata !== 'object') return null;
  const root = metadata['721'] ?? metadata[721] ?? metadata;
  const byPolicy = root?.[policyId] ?? root?.[policyId.toUpperCase()];
  if (!byPolicy || typeof byPolicy !== 'object') return null;
  const asText = hexToText(assetNameHex);
  const entry = (asText !== null ? byPolicy[asText] : undefined) ?? byPolicy[assetNameHex] ?? byPolicy[`0x${assetNameHex}`];
  if (!entry || typeof entry !== 'object') return null;
  return {
    name: text(entry.name),
    image: imageUrl(entry.image),
    description: text(entry.description),
    ticker: text(entry.ticker),
    decimals: decimalsOf(entry.decimals),
  };
}

/**
 * CIP-68 metadata, from a reference token's datum — either already plain
 * ({ name, image, decimals, … }) or in the detailed JSON schema a chain
 * index returns ({ constructor: 0, fields: [{ map: [{ k: { bytes }, v: … }] }, { int: version }, …] }).
 */
export function readCip68(datum) {
  if (!datum || typeof datum !== 'object') return null;
  let plain = datum;
  if (Array.isArray(datum.fields)) {
    const map = datum.fields[0]?.map;
    if (!Array.isArray(map)) return null;
    const value = (v) => {
      if (!v || typeof v !== 'object') return null;
      if (typeof v.bytes === 'string') return hexToText(v.bytes) ?? v.bytes;
      if (v.int !== undefined) return Number(v.int);
      if (Array.isArray(v.list)) return v.list.map(value);
      if (Array.isArray(v.map)) return Object.fromEntries(v.map.map((e) => [value(e.k), value(e.v)]));
      return null;
    };
    plain = Object.fromEntries(map.map((e) => [value(e.k), value(e.v)]));
  }
  return {
    name: text(plain.name),
    image: imageUrl(plain.image ?? plain.logo),
    description: text(plain.description),
    ticker: text(plain.ticker),
    decimals: decimalsOf(plain.decimals),
  };
}

/**
 * Everything known about one token, folded into what the wallet shows.
 * `registry`: the off-chain token registry ({ name, ticker, decimals, logo }, logo base64 PNG).
 * `supply`: total supply as a string or bigint, when known.
 */
export function assetInfoFrom({ unit, registry = null, cip25 = null, cip68 = null, supply = null }) {
  const { assetNameHex } = splitUnit(unit);
  const label = cip67Of(assetNameHex)?.label ?? null;
  const logo = registry?.logo ? (/^data:|^https:/.test(registry.logo) ? registry.logo : `data:image/png;base64,${registry.logo}`) : null;
  const decimals = decimalsOf(registry?.decimals) ?? cip68?.decimals ?? cip25?.decimals ?? 0;
  const one = supply !== null && supply !== undefined && String(supply) === '1';
  const isNft = label === CIP68.nft || (label !== CIP68.ft && decimals === 0 && one && !registry?.ticker);
  return {
    name: cip68?.name ?? cip25?.name ?? registry?.name ?? displayName(assetNameHex),
    ticker: registry?.ticker ?? cip68?.ticker ?? cip25?.ticker ?? null,
    decimals,
    image: cip68?.image ?? cip25?.image ?? imageUrl(logo),
    isNft,
    description: cip68?.description ?? cip25?.description ?? registry?.description ?? null,
  };
}

// --- quantities -------------------------------------------------------------------------------

/** "1234567" at 6 decimals -> "1.234567"; trailing zeros dropped; grouped with commas when `group`. */
export function formatQuantity(quantity, decimals = 0, { group = true, maxDecimals = decimals } = {}) {
  let q = BigInt(quantity);
  const negative = q < 0n;
  if (negative) q = -q;
  const scale = 10n ** BigInt(decimals);
  const whole = (q / scale).toString();
  let frac = decimals > 0 ? (q % scale).toString().padStart(decimals, '0') : '';
  if (maxDecimals < decimals) frac = frac.slice(0, maxDecimals);
  frac = frac.replace(/0+$/, '');
  const grouped = group ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : whole;
  return `${negative ? '-' : ''}${grouped}${frac ? `.${frac}` : ''}`;
}

/** "1.5" at 6 decimals -> "1500000". Throws on more decimals than the asset has, or anything not a number. */
export function parseQuantity(input, decimals = 0) {
  const s = String(input).trim().replace(/,/g, '');
  const m = /^(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m || (m[1] === '' && !m[2])) throw new Error('not an amount');
  const frac = m[2] ?? '';
  if (frac.length > decimals) throw new Error(`at most ${decimals} decimal places`);
  return (BigInt(m[1] || '0') * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0')).toString();
}

// --- with a provider ----------------------------------------------------------------------------

/**
 * Asset rows for quantities by unit ({ lovelace: '5000000', '<unit>': '3' }):
 * ADA first, then tokens by name, then NFTs by name. Quantities stay strings
 * of base units. A provider that cannot describe a token leaves its name as
 * the asset name.
 */
export async function describeAssets(provider, quantitiesByUnit) {
  const entries = Object.entries(quantitiesByUnit ?? {}).filter(([unit, q]) => isUnit(unit) && BigInt(q) !== 0n);
  const units = entries.map(([u]) => u).filter((u) => u !== LOVELACE);
  let info = {};
  if (units.length > 0 && provider?.assets) {
    try {
      info = (await provider.assets(units)) ?? {};
    } catch {
      info = {};
    }
  }
  const rows = entries.map(([unit, quantity]) => {
    if (unit === LOVELACE) return { ...ADA, quantity: String(quantity) };
    const { policyId, assetNameHex } = splitUnit(unit);
    const i = info[unit] ?? assetInfoFrom({ unit });
    return {
      unit,
      policyId,
      assetNameHex,
      name: i.name ?? displayName(assetNameHex),
      ticker: i.ticker ?? null,
      decimals: i.decimals ?? 0,
      quantity: String(quantity),
      fingerprint: fingerprintOf(unit),
      isNft: Boolean(i.isNft),
      image: i.image ?? null,
    };
  });
  const rank = (a) => (a.unit === LOVELACE ? 0 : a.isNft ? 2 : 1);
  return rows.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name) || a.unit.localeCompare(b.unit));
}

export { textToHex };
