// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Amounts a person types, and base-unit quantities: no floats anywhere, so
// 0.1 + 0.2 never shows up in a payment. Quantities are strings of integers.

/**
 * Parse a typed amount into base units.
 * @param {string} text   what the person typed ('1,234.5', '25', '.5')
 * @param {number} decimals the asset's decimals
 * @param {string} [available] base units the wallet can spend, to check against
 * @returns {{ quantity: string } | { error: string } | { empty: true }}
 */
export function parseAmount(text, decimals = 0, available) {
  const t = String(text ?? '').trim().replace(/[,\s_]/g, '');
  if (t === '') return { empty: true };
  if (!/^\d*\.?\d*$/.test(t) || t === '.') return { error: 'Enter a number' };
  const [whole = '', frac = ''] = t.split('.');
  if (frac.length > decimals) {
    return { error: decimals === 0 ? 'Whole numbers only' : `At most ${decimals} decimal place${decimals === 1 ? '' : 's'}` };
  }
  const quantity = BigInt((whole || '0') + frac.padEnd(decimals, '0')).toString();
  if (quantity === '0') return { error: 'Enter more than zero' };
  if (available !== undefined && BigInt(quantity) > BigInt(available)) return { error: 'More than you have' };
  return { quantity };
}

/** Base units back into the plain text an input holds ('25000000', 6) -> '25'. No grouping. */
export function toInputText(quantity, decimals = 0) {
  const q = BigInt(quantity);
  if (decimals === 0) return q.toString();
  const base = 10n ** BigInt(decimals);
  const frac = (q % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${q / base}.${frac}` : `${q / base}`;
}
