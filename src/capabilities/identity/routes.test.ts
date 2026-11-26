// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The identity routes over a real node:http server, mounted exactly as the
// service mounts them: challenge → sign → verify, and the statuses a client
// sees when it goes wrong.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import assert from "node:assert/strict";

import { createMemoryApp } from "../../adapters/memory/app.ts";
import { createHttpHandler } from "../../http/router.ts";
import { identityCapability } from "./capability.ts";
import { createTestSigner } from "./testkit.ts";

const HEADERS = { Authorization: "Bearer test-key-1234", "Content-Type": "application/json" } as const;
const DOMAIN = "localhost:8787";

async function serve() {
  const logs: { level: string; msg: string; data: Record<string, unknown> }[] = [];
  const app = createMemoryApp("Preview", { logSink: (level, msg, data) => logs.push({ level, msg, data }) });
  const server = createServer(
    createHttpHandler({
      wallet: app.wallet,
      tx: app.tx,
      config: { network: "Preview", apiKeys: ["test-key-1234"] },
      log: app.log,
      capabilities: [identityCapability],
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;
  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${url}${path}`, { method: "POST", headers: HEADERS, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  return { post, logs, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

test("challenge → sign → verify over HTTP, then the replay is a 401", async () => {
  const s = await serve();
  try {
    const challenge = await s.post("/v1/identity/challenge", { domain: DOMAIN });
    assert.equal(challenge.status, 200);
    assert.equal(challenge.body["purpose"], "login");
    assert.equal(challenge.body["network"], "Preview");
    assert.equal(challenge.body["domain"], DOMAIN);
    assert.equal(typeof challenge.body["message"], "string");

    const signer = createTestSigner();
    const signature = signer.signData(new TextEncoder().encode(challenge.body["message"]), 0);
    const body = { nonce: challenge.body["nonce"], domain: DOMAIN, signature };

    const verified = await s.post("/v1/identity/verify", body);
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    assert.match(verified.body["rewardAddress"], /^stake_test1/);
    assert.equal(verified.body["nonce"], challenge.body["nonce"]);

    const replay = await s.post("/v1/identity/verify", body);
    assert.equal(replay.status, 401);
    assert.equal(replay.body["error"].code, "UNKNOWN_CHALLENGE");
  } finally {
    await s.close();
  }
});

test("each refusal maps to the status a client can act on", async () => {
  const s = await serve();
  try {
    const signer = createTestSigner();
    const challenge = await s.post("/v1/identity/challenge", { domain: DOMAIN });
    const message = new TextEncoder().encode(challenge.body["message"]);

    const wrongDomain = await s.post("/v1/identity/verify", {
      nonce: challenge.body["nonce"],
      domain: "other.example.com",
      signature: signer.signData(message, 0),
    });
    assert.deepEqual([wrongDomain.status, wrongDomain.body["error"].code], [401, "WRONG_DOMAIN"]);

    const fresh = await s.post("/v1/identity/challenge", { domain: DOMAIN });
    const mainnetKey = await s.post("/v1/identity/verify", {
      nonce: fresh.body["nonce"],
      domain: DOMAIN,
      signature: signer.signData(new TextEncoder().encode(fresh.body["message"]), 1),
    });
    assert.deepEqual([mainnetKey.status, mainnetKey.body["error"].code], [400, "WRONG_NETWORK"]);

    const badSig = await s.post("/v1/identity/verify", {
      nonce: fresh.body["nonce"],
      domain: DOMAIN,
      signature: { signature: "84", key: "a0" },
    });
    assert.deepEqual([badSig.status, badSig.body["error"].code], [401, "INVALID_SIGNATURE"]);
  } finally {
    await s.close();
  }
});

test("request shapes are closed and checked before anything else happens", async () => {
  const s = await serve();
  try {
    const cases: [string, unknown, RegExp][] = [
      ["/v1/identity/challenge", {}, /domain must be/],
      ["/v1/identity/challenge", { domain: "a.example.com\nNonce: 00" }, /domain must be/],
      ["/v1/identity/challenge", { domain: "https://a.example.com" }, /domain must be/],
      ["/v1/identity/challenge", { domain: DOMAIN, purpose: "pay" }, /purpose must be one of/],
      ["/v1/identity/challenge", { domain: DOMAIN, nounce: "x" }, /unknown field\(s\): nounce/],
      ["/v1/identity/verify", {}, /nonce must be/],
      ["/v1/identity/verify", { nonce: "a".repeat(64), domain: DOMAIN }, /DataSignature/],
      ["/v1/identity/verify", { nonce: "a".repeat(64), domain: DOMAIN, signature: { signature: "xyz", key: "a0" } }, /hex CBOR/],
      ["/v1/identity/verify", { nonce: "a".repeat(64), domain: DOMAIN, signature: { signature: "84", key: "a0", extra: 1 } }, /unknown field\(s\): extra/],
    ];
    for (const [path, body, message] of cases) {
      const res = await s.post(path, body);
      assert.equal(res.status, 400, `${path} ${JSON.stringify(body)}`);
      assert.equal(res.body["error"].code, "INVALID_REQUEST");
      assert.match(res.body["error"].message, message);
    }
  } finally {
    await s.close();
  }
});

test("the log says who logged in, briefly, and never carries the signature", async () => {
  const s = await serve();
  try {
    const signer = createTestSigner();
    const challenge = await s.post("/v1/identity/challenge", { domain: DOMAIN });
    const signature = signer.signData(new TextEncoder().encode(challenge.body["message"]), 0);
    await s.post("/v1/identity/verify", { nonce: challenge.body["nonce"], domain: DOMAIN, signature });

    const text = JSON.stringify(s.logs);
    assert.match(text, /wallet login verified/);
    assert.ok(!text.includes(signature.signature.slice(0, 40)), "no COSE in the log");
    assert.ok(!text.includes(challenge.body["nonce"]), "no nonce in the log");
  } finally {
    await s.close();
  }
});
