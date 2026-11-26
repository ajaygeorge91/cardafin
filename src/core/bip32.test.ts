// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Public BIP32-Ed25519 derivation against vectors from CML
// (@lucid-evolution/cml 0.1.2): accounts 0 and 1 of the public BIP-39 test
// phrase "abandon ×23 art" (all-zero entropy), which has never held funds
// and never will. Live comparison for random keys: npm run test:interop.

import test from "node:test";
import assert from "node:assert/strict";

import { encodeBaseAddress, encodeEnterpriseAddress, encodeRewardAddress } from "./address.ts";
import { bytesToHex } from "./assets.ts";
import { bip32PublicKeyHex, derivePublicChild, derivePublicPath, HARDENED, parseBip32PublicKey } from "./bip32.ts";
import { blake2b224 } from "./blake2b.ts";

const CML_VECTORS = {
  "0": {
    "xpub": "b3f8aad750c8f498d2882d1ecd74bf550e81870e89acaed82e8e10ef5871887091286d601ecfe0aafc2121154db787bf489ccf35c6b5db5d60096052c8b34c2f",
    "children": {
      "0/0": "63c5d69570349e4233a0575811464f0e8a3fd329abe76e9bdc3d3f1b95982179",
      "0/1": "5deb1de379c4af6cd5fb2a2fd2579b4b9a5aae2a3b7ed176f4d376bfbf25b5bf",
      "0/19": "d64c16e1c76f0f5ac6da466a461940eae8a4a40fd0911d84d8e335a7a60734ac",
      "0/99": "932ac508ddeb7110bef7425f958a9e964558cbc6827f47b3106b70e1d10545a0",
      "1/0": "a76e52244be225f69b1e350e24974b994a81a83ac8839ef0db702bc2281c1a6e",
      "1/57": "f9f802566575b56ad7497b852969f95ba40c615c380077710f2c8f4a0ed9403f",
      "2/0": "366598ec425ab8140830c4b5f91716d0f7b113fd7013ef3c90487e9dd1535437"
    },
    "reward": "stake_test1urp0gksk5e59v9h9vmqqlsyplevl30t6keu7u90fecsrg3stmmepg",
    "base00": "addr_test1qqqt0pru382hy9vjlsxv3ye02z50sfvt8xunscg5pgden77z73dpdfng2ctw2ekqplqgrljelz7h4dneac27nn3qx3rqqpavzj",
    "enterprise00": "addr_test1vqqt0pru382hy9vjlsxv3ye02z50sfvt8xunscg5pgden7cetfzyu"
  },
  "1": {
    "xpub": "0ac0681cfd3a8b274bc6a70ec062ed7e20600b541a1ceb6a0e3756527b43d3b1655db153b33ea9eb8666667fa7299785ef72b301cd6047cede50b5b6ee20c4b9",
    "children": {
      "0/0": "00fb1f3a8bf2906b9a50ee27b23fddfa722b3e6cdfb6785c07718fc1424dd0db",
      "0/1": "b03d3da39c32c3907dcf9d88324de608de8dac0e332f48cd69639e9c96eb964f",
      "0/19": "f084cc63416c59ae7bd8c96be84d27e1f9db15fbf2e7d19d1b2449da33393e7c",
      "0/99": "0082fa0242767805a29eb208415a4a58905571c786f7f407fab308df1cee7781",
      "1/0": "a8e104173cdea9f2e3186799179074f7923a1d30e6757b4f9c546be5b38462d3",
      "1/57": "24abb62c46ff70c3761cc8a8d7a143151591656c18362f9943cb18f6f8531527",
      "2/0": "064ed0f4f4ce1e785ba4d6f6b3d879fe0b0577e632997c07ef612d92552cbfb1"
    },
    "reward": "stake_test1uz8ds3p72twy6asak975hmlcf9309634tl9ezkgu84xmleqsderqn",
    "base00": "addr_test1qrxchm0g4la6hqfd9wq6vuuldx7l20az52t7lvgpgujr8pvwmpzru5kuf4mpmvtaf0hlsjtz7t4r2h7tj9v3c02dhljq0wqkef",
    "enterprise00": "addr_test1vrxchm0g4la6hqfd9wq6vuuldx7l20az52t7lvgpgujr8pgpvft6e"
  }
} as const;

function account(n: 0 | 1) {
  const parsed = parseBip32PublicKey(CML_VECTORS[n].xpub);
  assert.ok(parsed.ok);
  return parsed.value;
}

const hash = (key: Uint8Array) => bytesToHex(blake2b224(key));

test("soft children of two accounts match CML's, out to index 99", () => {
  for (const n of [0, 1] as const) {
    for (const [path, expected] of Object.entries(CML_VECTORS[n].children)) {
      const [role, index] = path.split("/").map(Number);
      const child = derivePublicPath(account(n), [role!, index!]);
      assert.equal(bytesToHex(child.publicKey), expected, `account ${n}, ${path}`);
    }
  }
});

test("the three address kinds built from derived keys match CML's", () => {
  for (const n of [0, 1] as const) {
    const acct = account(n);
    const stake = hash(derivePublicPath(acct, [2, 0]).publicKey);
    const pay = hash(derivePublicPath(acct, [0, 0]).publicKey);
    assert.deepEqual(encodeRewardAddress(0, stake), { ok: true, value: CML_VECTORS[n].reward });
    assert.deepEqual(encodeBaseAddress(0, pay, stake), { ok: true, value: CML_VECTORS[n].base00 });
    assert.deepEqual(encodeEnterpriseAddress(0, pay), { ok: true, value: CML_VECTORS[n].enterprise00 });
  }
});

test("an account key round-trips through hex", () => {
  assert.equal(bip32PublicKeyHex(account(0)), CML_VECTORS[0].xpub);
});

test("hardened indices need the private key, and are refused", () => {
  assert.throws(() => derivePublicChild(account(0), HARDENED), /soft indices/);
  assert.throws(() => derivePublicChild(account(0), -1), /soft indices/);
  assert.throws(() => derivePublicChild(account(0), 1.5), /soft indices/);
});

test("what is not an extended public key is refused with a reason", () => {
  assert.match(String(!parseBip32PublicKey("ab").ok && "refused"), /refused/);
  const notHex = parseBip32PublicKey("z".repeat(128));
  assert.equal(notHex.ok, false);
  // y = 2 is not on the curve.
  const offCurve = parseBip32PublicKey(`02${"00".repeat(31)}${"00".repeat(32)}`);
  assert.match(offCurve.ok ? "" : offCurve.error.message, /not an Ed25519 public key/);
});
