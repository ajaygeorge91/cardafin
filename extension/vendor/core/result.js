// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George
// generated from src/core/result.ts by scripts/vendor-core.mjs — do not edit

// Result: explicit success/failure without exceptions. See
// docs/ARCHITECTURE.md §3 (`core/result.ts`).

                                                 

                                           
                                             
                                                          

export function ok   (value   )        {
  return { ok: true, value };
}

export function err   (error   )         {
  return { ok: false, error };
}

/** Narrowing helper, handy in tests and in `if (isOk(r))` chains. */
export function isOk      (r              )             {
  return r.ok;
}

export function isErr      (r              )              {
  return !r.ok;
}

/**
 * Unwrap or throw. Only for callers that have already decided a failure is
 * unrecoverable (services turn these into HTTP 4xx/5xx instead).
 */
export function unwrap      (r              )    {
  if (r.ok) {
    return r.value;
  }
  throw r.error;
}

/** Map the success value, leaving an error untouched. */
export function mapOk         (r              , f                 )               {
  return r.ok ? ok(f(r.value)) : r;
}
