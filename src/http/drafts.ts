// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Drafts: plans we are working on, as pages at /drafts, with the decisions
// in them answered in the page and saved back into the repo.
//
//   GET  /drafts                        the list (web/drafts/index.html)
//   GET  /drafts/<id>.html              one draft — a self-contained page
//   GET  /drafts/api/list               web/drafts/drafts.json, plus how many decisions are answered
//   GET  /drafts/api/answers/<id>       the saved answers, or {}
//   POST /drafts/api/answers/<id>       save them to docs/drafts/<id>.answers.json
//
// Development only: mounted by `npm run console` (dev-server.ts), never by
// `npm run serve`. Saving writes one JSON file per draft, under a fixed
// folder, for a draft that exists in the manifest — nothing else.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";

export type DraftsOptions = {
  /** Where drafts.json and the draft pages live. */
  draftsDir?: string;
  /** Where answers are saved. Tracked in git: they are the decisions. */
  answersDir?: string;
};

export type DraftEntry = {
  id: string;
  title: string;
  summary: string;
  updated: string;
  status: string;
  decisions: number;
};

export type DraftAnswers = {
  draftId: string;
  savedAt: string;
  answers: Record<string, { choice?: string; note?: string }>;
};

const ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const DECISION_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const BODY_LIMIT = 32 * 1024;
const MAX_DECISIONS = 50;
const MAX_NOTE = 2000;
const MAX_CHOICE = 60;

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function error(res: ServerResponse, status: number, code: string, message: string): void {
  send(res, status, { error: { code, message } });
}

async function readManifest(draftsDir: string): Promise<DraftEntry[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path.join(draftsDir, "drafts.json"), "utf8"));
    return Array.isArray(parsed) ? (parsed as DraftEntry[]) : [];
  } catch {
    return [];
  }
}

async function readAnswers(answersDir: string, id: string): Promise<DraftAnswers | undefined> {
  try {
    return JSON.parse(await readFile(path.join(answersDir, `${id}.answers.json`), "utf8")) as DraftAnswers;
  } catch {
    return undefined;
  }
}

function readBody(req: IncomingMessage): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      // Past the limit: keep reading (so the 413 can still be sent) but
      // keep nothing — and give up on a client that will not stop.
      if (size > 64 * BODY_LIMIT) {
        req.destroy();
      } else if (size <= BODY_LIMIT) {
        chunks.push(chunk);
      }
    });
    req.on("end", () => resolve(size > BODY_LIMIT ? undefined : Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** Only the shape the page sends: { answers: { <decision>: { choice?, note? } } }. */
export function validateAnswers(body: unknown): DraftAnswers["answers"] | string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return "body must be a JSON object";
  const answers = (body as { answers?: unknown }).answers;
  if (typeof answers !== "object" || answers === null || Array.isArray(answers)) return "answers must be an object";
  const entries = Object.entries(answers as Record<string, unknown>);
  if (entries.length > MAX_DECISIONS) return `at most ${MAX_DECISIONS} decisions`;
  const out: DraftAnswers["answers"] = {};
  for (const [key, value] of entries) {
    if (!DECISION_ID.test(key)) return `bad decision id "${key.slice(0, 40)}"`;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return `${key}: must be an object`;
    const { choice, note, ...rest } = value as Record<string, unknown>;
    if (Object.keys(rest).length > 0) return `${key}: only "choice" and "note" are kept`;
    if (choice !== undefined && (typeof choice !== "string" || choice.length > MAX_CHOICE)) return `${key}: bad choice`;
    if (note !== undefined && (typeof note !== "string" || note.length > MAX_NOTE)) return `${key}: note too long`;
    out[key] = {
      ...(choice !== undefined && choice !== "" ? { choice } : {}),
      ...(note !== undefined && note.trim() !== "" ? { note } : {}),
    };
  }
  return out;
}

/** Handles /drafts/api/*. Returns false for anything else, which the static server then serves. */
export async function handleDraftsApi(
  req: IncomingMessage,
  res: ServerResponse,
  urlPath: string,
  opts: DraftsOptions = {},
): Promise<boolean> {
  if (!urlPath.startsWith("/drafts/api/")) return false;
  const draftsDir = opts.draftsDir ?? path.join("web", "drafts");
  const answersDir = opts.answersDir ?? path.join("docs", "drafts");
  const method = req.method ?? "GET";

  if (urlPath === "/drafts/api/list" && method === "GET") {
    const drafts = await readManifest(draftsDir);
    const withAnswers = await Promise.all(
      drafts.map(async (d) => {
        const saved = await readAnswers(answersDir, d.id);
        const answered = Object.values(saved?.answers ?? {}).filter((a) => a.choice).length;
        return { ...d, answered, savedAt: saved?.savedAt };
      }),
    );
    send(res, 200, withAnswers);
    return true;
  }

  const match = /^\/drafts\/api\/answers\/([^/]+)$/.exec(urlPath);
  if (!match) {
    error(res, 404, "NOT_FOUND", urlPath);
    return true;
  }
  const id = match[1] ?? "";
  if (!ID.test(id) || !(await readManifest(draftsDir)).some((d) => d.id === id)) {
    error(res, 404, "NOT_FOUND", "no such draft");
    return true;
  }

  if (method === "GET") {
    send(res, 200, (await readAnswers(answersDir, id)) ?? { draftId: id, answers: {} });
    return true;
  }
  if (method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    error(res, 405, "METHOD_NOT_ALLOWED", "GET or POST");
    return true;
  }

  const raw = await readBody(req);
  if (raw === undefined) {
    error(res, 413, "TOO_LARGE", `answers are limited to ${BODY_LIMIT} bytes`);
    return true;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    error(res, 400, "INVALID_REQUEST", "body is not JSON");
    return true;
  }
  const answers = validateAnswers(parsed);
  if (typeof answers === "string") {
    error(res, 400, "INVALID_REQUEST", answers);
    return true;
  }

  const record: DraftAnswers = { draftId: id, savedAt: new Date().toISOString(), answers };
  await mkdir(answersDir, { recursive: true });
  const file = path.join(answersDir, `${id}.answers.json`);
  await writeFile(`${file}.tmp`, `${JSON.stringify(record, null, 2)}\n`);
  await rename(`${file}.tmp`, file);
  send(res, 200, { ...record, file: path.relative(process.cwd(), file) });
  return true;
}
