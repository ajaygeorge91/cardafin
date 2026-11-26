// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The public website, as `npm run serve` serves it: the landing page, the
// sign-in page, the profile page and what they load — an explicit list, so
// the dev console, the drafts and the test inbox in web/ are never published.
//
// Same origin as the API on purpose: the session cookie is SameSite=Lax and
// the sign-in POSTs must come from this origin (router.ts checks).

import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";

export const PUBLIC_FILES: ReadonlySet<string> = new Set([
  "/index.html",
  "/signin.html",
  "/profile.html",
  "/wallet.html",
  "/help.html",
  "/tracked.html",
  "/send.html",
  "/wallets.html",
  "/explorer.html",
  "/person.html",
  "/build.html",
  "/tokens.html",
  "/site.css",
  "/mark.svg",
  "/api.mjs",
  "/auth.mjs",
  "/nav.mjs",
  "/signin.mjs",
  "/profile.mjs",
  "/login.mjs",
  "/wallet.mjs",
  "/manage.mjs",
  "/holdings.mjs",
  "/bech32.mjs",
  "/help.mjs",
  "/wallets-ui.mjs",
  "/tracked.mjs",
  "/send.mjs",
  "/wallets.mjs",
  "/receive.mjs",
  "/explorer.mjs",
  "/person.mjs",
  "/tokens.mjs",
]);

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};

/**
 * Pages carry their own <style>, and wallets hand over their icon as a
 * data: URL; scripts come only from this site.
 */
export const SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "x-frame-options": "DENY",
};

/** A person's public profile: /@username. */
export const PERSON_PATH = /^\/@[A-Za-z0-9_]{1,30}$/;

/** "/" → "/index.html", "/signin" → "/signin.html", "/@name" → "/person.html"; anything else as it is. */
export function sitePath(urlPath: string): string {
  if (urlPath === "/") return "/index.html";
  if (PERSON_PATH.test(urlPath)) return "/person.html";
  return path.extname(urlPath) === "" ? `${urlPath}.html` : urlPath;
}

/** Serves a public file and returns true, or returns false and writes nothing. */
export function createSiteHandler(root = "web") {
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    if (req.method !== "GET" && req.method !== "HEAD") return false;
    const urlPath = sitePath((req.url ?? "/").split("?")[0] ?? "/");
    if (!PUBLIC_FILES.has(urlPath)) return false;
    let body: Buffer;
    try {
      body = await readFile(path.join(root, urlPath));
    } catch {
      return false;
    }
    res.writeHead(200, {
      "content-type": TYPES[path.extname(urlPath)] ?? "application/octet-stream",
      "cache-control": urlPath.endsWith(".html") ? "no-cache" : "public, max-age=300",
      ...SECURITY_HEADERS,
    });
    res.end(req.method === "HEAD" ? undefined : body);
    return true;
  };
}
