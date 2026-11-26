// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George
// generated from src/core/cbor.ts by scripts/vendor-core.mjs — do not edit

// CBOR (RFC 8949), the subset COSE messages use — and nothing more.
//
// Supported: unsigned and negative integers (safe-integer range), byte
// strings, text strings, arrays, maps keyed by integers or text, tag 18
// (COSE_Sign1) around a top-level value, and the simple values false, true
// and null.
//
// Everything else is refused, not guessed at: indefinite lengths, floats,
// other tags, `undefined`, integers beyond 2^53, duplicate map keys,
// invalid UTF-8, nesting deeper than `MAX_DEPTH`, and trailing bytes. The
// input is untrusted — it is whatever a browser sent — so a decoder that
// "does its best" is a decoder an attacker can steer.
//
// The encoder covers the same subset and always uses the shortest length
// form, which is what RFC 9052 requires of the `Sig_structure` a COSE
// signature is computed over.

                                          
import { ok } from "./result.js";
import { fail } from "./errors.js";

                                         

                       
          
          
           
        
              
               
           
               

                                                 

                                                                             

/** The only tag this decoder accepts: COSE_Sign1_Tagged (RFC 9052 §4.2). */
export const COSE_SIGN1_TAG = 18;

const MAX_DEPTH = 16;

export function isCborMap(v                       )               {
  return v instanceof Map;
}

export function isCborTagged(v                       )                  {
  return (
    typeof v === "object" &&
    v !== null &&
    !(v instanceof Map) &&
    !(v instanceof Uint8Array) &&
    !Array.isArray(v)
  );
}

class CborError extends Error {}

class Reader {
           bytes            ;
  pos = 0;

  constructor(bytes            ) {
    this.bytes = bytes;
  }

  byte()         {
    const b = this.bytes[this.pos];
    if (b === undefined) {
      throw new CborError("unexpected end of input");
    }
    this.pos += 1;
    return b;
  }

  take(n        )             {
    if (n > this.bytes.length - this.pos) {
      throw new CborError(`a ${n}-byte item runs past the end of the input`);
    }
    const out = this.bytes.slice(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  /** The argument of an initial byte: the value, length or count. */
  argument(info        )         {
    if (info < 24) {
      return info;
    }
    if (info === 31) {
      throw new CborError("indefinite-length items are not supported");
    }
    if (info > 27) {
      throw new CborError(`reserved additional information ${info}`);
    }
    const size = 1 << (info - 24); // 1, 2, 4 or 8 bytes
    let value = 0n;
    for (let i = 0; i < size; i++) {
      value = (value << 8n) | BigInt(this.byte());
    }
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new CborError("integer or length beyond 2^53 is outside the supported subset");
    }
    return Number(value);
  }
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

function readItem(r        , depth        , allowTag         )            {
  if (depth > MAX_DEPTH) {
    throw new CborError(`nested deeper than ${MAX_DEPTH} levels`);
  }
  const initial = r.byte();
  const major = initial >> 5;
  const info = initial & 0x1f;

  switch (major) {
    case 0:
      return r.argument(info);
    case 1:
      return -1 - r.argument(info);
    case 2:
      return r.take(r.argument(info));
    case 3: {
      const raw = r.take(r.argument(info));
      try {
        return utf8.decode(raw);
      } catch {
        throw new CborError("text string is not valid UTF-8");
      }
    }
    case 4: {
      const count = r.argument(info);
      // Each element needs at least one byte: a count larger than what is
      // left is a lie, and must not make us allocate for it.
      if (count > r.bytes.length - r.pos) {
        throw new CborError(`array claims ${count} items but the input is shorter`);
      }
      const out              = [];
      for (let i = 0; i < count; i++) {
        out.push(readItem(r, depth + 1, false));
      }
      return out;
    }
    case 5: {
      const count = r.argument(info);
      if (count * 2 > r.bytes.length - r.pos) {
        throw new CborError(`map claims ${count} entries but the input is shorter`);
      }
      const out          = new Map();
      for (let i = 0; i < count; i++) {
        const key = readItem(r, depth + 1, false);
        if (typeof key !== "number" && typeof key !== "string") {
          throw new CborError("map keys must be integers or text");
        }
        if (out.has(key)) {
          throw new CborError(`duplicate map key ${JSON.stringify(key)}`);
        }
        out.set(key, readItem(r, depth + 1, false));
      }
      return out;
    }
    case 6: {
      const tag = r.argument(info);
      if (!allowTag || tag !== COSE_SIGN1_TAG) {
        throw new CborError(`tag ${tag} is outside the supported subset`);
      }
      return { tag, value: readItem(r, depth + 1, false) };
    }
    default: {
      // major 7: simple values and floats
      if (info === 20) {
        return false;
      }
      if (info === 21) {
        return true;
      }
      if (info === 22) {
        return null;
      }
      throw new CborError(
        info >= 25 && info <= 27
          ? "floating-point values are outside the supported subset"
          : `simple value ${info} is outside the supported subset`,
      );
    }
  }
}

/**
 * Decode exactly one CBOR item that spans the whole input. A tag is only
 * accepted around the top-level item, and only tag 18.
 */
export function decodeCbor(bytes            )                    {
  const r = new Reader(bytes);
  try {
    const value = readItem(r, 0, true);
    if (r.pos !== bytes.length) {
      return fail("INVALID_REQUEST", `malformed CBOR: ${bytes.length - r.pos} trailing byte(s)`);
    }
    return ok(value);
  } catch (e) {
    if (e instanceof CborError) {
      return fail("INVALID_REQUEST", `malformed CBOR: ${e.message}`);
    }
    throw e;
  }
}

// --- encoder -----------------------------------------------------------

function head(major        , value        )           {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`CBOR argument must be a non-negative safe integer, got ${value}`);
  }
  const m = major << 5;
  if (value < 24) {
    return [m | value];
  }
  if (value < 0x100) {
    return [m | 24, value];
  }
  if (value < 0x10000) {
    return [m | 25, value >> 8, value & 0xff];
  }
  if (value < 0x100000000) {
    return [m | 26, (value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
  }
  const out = [m | 27];
  let v = BigInt(value);
  const bytes           = [];
  for (let i = 0; i < 8; i++) {
    bytes.unshift(Number(v & 0xffn));
    v >>= 8n;
  }
  return [...out, ...bytes];
}

function writeItem(value           , out          )       {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new RangeError(`only safe integers can be encoded, got ${value}`);
    }
    out.push(...(value >= 0 ? head(0, value) : head(1, -1 - value)));
  } else if (typeof value === "string") {
    const bytes = new TextEncoder().encode(value);
    out.push(...head(3, bytes.length));
    for (const b of bytes) {
      out.push(b);
    }
  } else if (typeof value === "boolean") {
    out.push(value ? 0xf5 : 0xf4);
  } else if (value === null) {
    out.push(0xf6);
  } else if (value instanceof Uint8Array) {
    out.push(...head(2, value.length));
    for (const b of value) {
      out.push(b);
    }
  } else if (Array.isArray(value)) {
    out.push(...head(4, value.length));
    for (const item of value) {
      writeItem(item, out);
    }
  } else if (value instanceof Map) {
    out.push(...head(5, value.size));
    for (const [k, v] of value) {
      writeItem(k, out);
      writeItem(v, out);
    }
  } else {
    out.push(...head(6, value.tag));
    writeItem(value.value, out);
  }
}

/** Encode with shortest-form lengths. Map entries keep insertion order. */
export function encodeCbor(value           )             {
  const out           = [];
  writeItem(value, out);
  return Uint8Array.from(out);
}
