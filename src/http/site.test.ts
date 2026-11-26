// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import assert from "node:assert/strict";

import { createSiteHandler, PUBLIC_FILES } from "./site.ts";

async function serve(t: test.TestContext) {
  const site = createSiteHandler("web");
  const server = createServer(async (req, res) => {
    if (!(await site(req, res))) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test("the public pages are served, at their short paths, with security headers", async (t) => {
  const url = await serve(t);
  for (const page of ["/", "/signin", "/profile", "/explorer", "/build", "/@someone_1", "/site.css", "/auth.mjs"]) {
    const res = await fetch(`${url}${page}`);
    assert.equal(res.status, 200, page);
    assert.match(res.headers.get("content-security-policy") ?? "", /script-src 'self'/);
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  }
  assert.match((await fetch(`${url}/`)).headers.get("content-type") ?? "", /text\/html/);
});

test("the dev console, drafts, test inbox and tests are never published", async (t) => {
  const url = await serve(t);
  for (const page of ["/console", "/dev/config", "/dev/inbox", "/drafts", "/drafts/profile-plan.html", "/inbox", "/testnet", "/testnet.mjs", "/@not a name", "/auth.test.mjs", "/../package.json", "/%2e%2e/.env"]) {
    assert.equal((await fetch(`${url}${page}`)).status, 404, page);
  }
});

test("every public file exists, so the list cannot silently go stale", async () => {
  const { access } = await import("node:fs/promises");
  for (const file of PUBLIC_FILES) {
    await access(`web${file}`);
  }
});

test("public pages load scripts only from this site: no inline scripts to break the CSP", async () => {
  const { readFile } = await import("node:fs/promises");
  for (const page of ["index.html", "signin.html", "profile.html", "wallet.html", "help.html", "tracked.html", "send.html", "wallets.html", "explorer.html", "person.html", "build.html", "tokens.html"]) {
    const html = await readFile(`web/${page}`, "utf8");
    const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/g)];
    assert.deepEqual(inline.map((m) => m[0]), [], `${page} has an inline script`);
  }
});

test("the help page's links to its own sections all land somewhere", async () => {
  const { readFile } = await import("node:fs/promises");
  const html = await readFile("web/help.html", "utf8");
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const targets = [...html.matchAll(/href="(?:\/help)?#([^"]+)"/g)].map((m) => m[1]);
  assert.ok(targets.length >= 8);
  assert.deepEqual(targets.filter((t) => !ids.has(t)), []);
});

test("every link into the help page from another page lands on a section that exists", async () => {
  const { readFile, readdir } = await import("node:fs/promises");
  const help = await readFile("web/help.html", "utf8");
  const ids = new Set([...help.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const missing: string[] = [];
  for (const file of await readdir("web")) {
    if (!/\.(html|mjs)$/.test(file) || file === "help.html") continue;
    const text = await readFile(`web/${file}`, "utf8");
    // href="/help#stake" in pages; ['#change', …] handed to `/help${…}` in manage.mjs.
    const anchors = [...text.matchAll(/\/help#([\w-]+)/g)].map((m) => m[1]);
    if (text.includes("`/help${")) anchors.push(...[...text.matchAll(/\['#([\w-]+)'/g)].map((m) => m[1]));
    for (const anchor of anchors) if (!ids.has(anchor)) missing.push(`${file} → #${anchor}`);
  }
  assert.deepEqual(missing, []);
});
