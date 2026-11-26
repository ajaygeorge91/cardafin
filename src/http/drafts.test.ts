// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /drafts, on the dev handler, with drafts and answers in a temp folder.
// Saving writes a file, so most of this is about what it refuses to write.

import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

import { createDevHandler } from "./dev-server.ts";
import { validateAnswers } from "./drafts.ts";

async function serve(t: test.TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "cardafin-drafts-"));
  const draftsDir = path.join(root, "drafts");
  const answersDir = path.join(root, "answers");
  await import("node:fs/promises").then((fs) => fs.mkdir(draftsDir));
  writeFileSync(
    path.join(draftsDir, "drafts.json"),
    JSON.stringify([{ id: "plan-one", title: "Plan one", summary: "", updated: "2026-11-20", status: "open", decisions: 2 }]),
  );
  const handler = createDevHandler("Preview", { logSink: () => {}, drafts: { draftsDir, answersDir } });
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const post = (id: string, body: unknown) =>
    fetch(`${url}/drafts/api/answers/${id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  return { url, post, answersDir };
}

test("the list and the draft pages are served", async (t) => {
  const { url } = await serve(t);
  for (const page of ["/drafts", "/drafts/", "/drafts/index.html", "/drafts/profile-plan.html"]) {
    const res = await fetch(`${url}${page}`);
    assert.equal(res.status, 200, page);
    assert.match(res.headers.get("content-type") ?? "", /text\/html/, page);
  }
  const list = (await (await fetch(`${url}/drafts/api/list`)).json()) as { id: string; answered: number }[];
  assert.deepEqual(list.map((d) => [d.id, d.answered]), [["plan-one", 0]]);
});

test("answers are saved to a file, read back, and counted in the list", async (t) => {
  const { url, post, answersDir } = await serve(t);
  const res = await post("plan-one", { answers: { "first-q": { choice: "a", note: "why not" }, "second-q": { note: "thinking" } } });
  assert.equal(res.status, 200);

  const file = JSON.parse(readFileSync(path.join(answersDir, "plan-one.answers.json"), "utf8"));
  assert.equal(file.draftId, "plan-one");
  assert.deepEqual(file.answers, { "first-q": { choice: "a", note: "why not" }, "second-q": { note: "thinking" } });
  assert.match(file.savedAt, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual(readdirSync(answersDir), ["plan-one.answers.json"], "no temp file left behind");

  const back = (await (await fetch(`${url}/drafts/api/answers/plan-one`)).json()) as { answers: unknown };
  assert.deepEqual(back.answers, file.answers);
  const list = (await (await fetch(`${url}/drafts/api/list`)).json()) as { answered: number }[];
  assert.equal(list[0]?.answered, 1, "only decisions with a choice count as answered");
});

test("only drafts in the manifest can be answered, and ids cannot walk out of the folder", async (t) => {
  const { post, answersDir } = await serve(t);
  for (const id of ["not-a-draft", "..%2F..%2Fpackage", "PLAN-ONE", "plan-one.json"]) {
    assert.equal((await post(id, { answers: {} })).status, 404, id);
  }
  assert.throws(() => readdirSync(answersDir), /ENOENT/, "nothing was written");
});

test("malformed, oversized and off-shape answers are refused", async (t) => {
  const { post } = await serve(t);
  assert.equal((await post("plan-one", "{not json")).status, 400);
  assert.equal((await post("plan-one", { answers: [] })).status, 400);
  assert.equal((await post("plan-one", "x".repeat(40 * 1024))).status, 413);
  assert.equal((await post("plan-one", { answers: { "a": { choice: "x", extra: 1 } } })).status, 400);
});

test("validateAnswers keeps only choice and note, within limits", () => {
  assert.deepEqual(validateAnswers({ answers: { q: { choice: "a", note: "  " } } }), { q: { choice: "a" } });
  assert.match(String(validateAnswers({ answers: { "Bad Id": { choice: "a" } } })), /bad decision id/);
  assert.match(String(validateAnswers({ answers: { q: { note: "n".repeat(2001) } } })), /note too long/);
  assert.match(String(validateAnswers({ answers: { q: { choice: 7 } } })), /bad choice/);
  assert.match(String(validateAnswers(null)), /JSON object/);
});
