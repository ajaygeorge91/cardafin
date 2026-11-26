// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The site's one way to talk to the server: same-origin JSON, the session
// cookie sent along, errors turned into something a page can show.

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** GET or POST JSON. Resolves with the body; rejects with an ApiError. */
export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let data;
  try {
    data = await res.json();
  } catch {
    data = undefined;
  }
  if (!res.ok) {
    const error = data?.error ?? {};
    throw new ApiError(res.status, error.code ?? 'HTTP_ERROR', error.message ?? `request failed (${res.status})`, error.details);
  }
  return data;
}

/** Sentence-case a server message for display. */
export function messageOf(error) {
  const text = error?.message ?? String(error);
  return text.charAt(0).toUpperCase() + text.slice(1).replace(/\s*$/, '').replace(/([^.!?])$/, '$1.');
}
