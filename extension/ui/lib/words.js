// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Recovery-phrase and password helpers for onboarding. Pure: the caller
// passes the word list and a random source, so tests can pin both. Nothing
// here derives keys or entropy — the background does that.

export const PHRASE_LENGTHS = [12, 15, 24];

/** Pasted text -> words: lower case, any spacing, and '1. ocean 2. tackle' numbering dropped. */
export function normalizePhrase(text) {
  return String(text ?? '')
    .toLowerCase()
    .split(/[\s,;]+/)
    .map((w) => w.replace(/^\d+[.)]?$/, '').replace(/^\d+[.)]/, ''))
    .filter(Boolean);
}

/**
 * How a typed phrase stands, for showing as the person types.
 * @param {string[]} words
 * @param {Set<string>|null} known the BIP-39 word list, or null if it could not load
 * @returns {{ count: number, unknown: number[], complete: boolean, message: string }}
 *   unknown = indexes of words not in the list (the last word is not judged while it may be half-typed)
 */
export function phraseStatus(words, known, { typing = false } = {}) {
  const count = words.length;
  const judge = typing ? words.slice(0, -1) : words;
  const unknown = known ? judge.flatMap((w, i) => (known.has(w) ? [] : [i])) : [];
  if (unknown.length) {
    const w = words[unknown[0]];
    return { count, unknown, complete: false, message: `Word ${unknown[0] + 1}, “${w}”, is not in the word list` };
  }
  const complete = PHRASE_LENGTHS.includes(count) && (!typing || !known || known.has(words.at(-1)));
  if (count === 0) return { count, unknown, complete: false, message: '12, 15 or 24 words' };
  if (complete) return { count, unknown, complete, message: `${count} words` };
  const next = PHRASE_LENGTHS.find((n) => n >= count);
  return { count, unknown, complete: false, message: next ? `${count} of ${next} words` : `${count} words is too many: 12, 15 or 24` };
}

/** A shuffled copy (Fisher–Yates). random() returns [0, 1). */
export function shuffle(items, random = Math.random) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** n distinct indexes in [0, length), ascending. */
export const pickIndexes = (length, n, random = Math.random) =>
  shuffle(Array.from({ length }, (_, i) => i), random).slice(0, n).sort((a, b) => a - b);

/**
 * The confirm step: ask for `ask` of the words by position, each with `choices`
 * options drawn from the phrase itself (so the decoys look as plausible as the answer).
 * @returns {{ index: number, options: string[] }[]}
 */
export function confirmChallenge(words, { ask = 3, choices = 6, random = Math.random } = {}) {
  return pickIndexes(words.length, ask, random).map((index) => {
    const others = [...new Set(words.filter((w, i) => i !== index && w !== words[index]))];
    const decoys = shuffle(others, random).slice(0, choices - 1);
    return { index, options: shuffle([...decoys, words[index]], random) };
  });
}

/** True when every asked position got its word. answers: { [index]: word } */
export const challengePassed = (words, challenge, answers) =>
  challenge.every(({ index }) => answers[index] === words[index]);

/**
 * A plain strength hint for a new password. Not a guarantee — a nudge.
 * @returns {{ score: 0|1|2|3, label: string, ok: boolean }}
 */
export function passwordStrength(pw) {
  const s = String(pw ?? '');
  if (s.length === 0) return { score: 0, label: '', ok: false };
  if (s.length < 10) return { score: 0, label: 'Too short: use at least 10 characters', ok: false };
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(s)).length;
  const repeats = /(.)\1{3,}/.test(s) || new Set(s).size < 5;
  if (repeats) return { score: 1, label: 'Weak: too repetitive', ok: true };
  if (s.length >= 16 || (s.length >= 12 && kinds >= 3)) return { score: 3, label: 'Strong', ok: true };
  if (kinds >= 2) return { score: 2, label: 'Fair: longer is stronger', ok: true };
  return { score: 1, label: 'Weak: add length or mix in numbers and symbols', ok: true };
}

/** A stake address for a watch-only wallet: bech32 'stake1…' or 'stake_test1…'. */
export function stakeAddressError(text) {
  const t = String(text ?? '').trim();
  if (!t) return 'Enter a stake address';
  if (!/^stake(_test)?1[02-9ac-hj-np-z]{50,}$/.test(t)) return 'A stake address starts with stake1 or stake_test1';
  return null;
}
