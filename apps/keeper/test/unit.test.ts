import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { keccak256, toBytes, type Hex } from "viem";
import { intakeMessage, parseBundle } from "../src/bundle.js";
import { BundleStore, open, parseStorageKey, seal, type StoredRecord } from "../src/store.js";
import { choosePriceSource } from "../src/config.js";
import { syntheticObservations } from "../src/prices.js";
import { ASSETS } from "@dna/sdk";

const h = (s: string) => keccak256(toBytes(s));

test("intake message has the exact INTERFACES.md layout", () => {
  const msg = intakeMessage({
    chainId: 97,
    arena: "0x0E3B745EC3bEF465DE96b91d92a400a18381F3e4",
    matchId: "0xABCDEF0000000000000000000000000000000000000000000000000000000001",
    agentId: 12n,
    strategyCommit: h("x"),
  });
  assert.equal(
    msg,
    [
      "DNA strategy intake",
      "chain:97",
      "arena:0x0e3b745ec3bef465de96b91d92a400a18381f3e4",
      "match:0xabcdef0000000000000000000000000000000000000000000000000000000001",
      "agent:12",
      `strategy:${h("x")}`,
    ].join("\n"),
  );
});

test("parseBundle rejects malformed bodies without echoing values", () => {
  const secret = "my-secret-rationale";
  const r = parseBundle({ agentId: "1", side: 2, signature: "nope", preimage: { matchId: "0x1", agentId: "1", rulesetId: 2, legs: [{ round: 0, rationale: secret }] } });
  assert.equal(r.bundle, null);
  assert.ok(r.errors.length >= 3);
  assert.ok(!JSON.stringify(r.errors).includes(secret));
});

test("AES-256-GCM store round-trips, is opaque on disk and binds the seat", () => {
  const dir = mkdtempSync(join(tmpdir(), "dna-keeper-store-"));
  const key = parseStorageKey(randomBytes(32).toString("hex"));
  const matchId = h("m").toLowerCase() as Hex;
  const rec: StoredRecord = {
    matchId,
    side: 1,
    agentId: "7",
    strategyCommit: h("s"),
    tradeCommits: [h("a"), h("b"), h("c")],
    bundle: {
      agentId: "7",
      side: 1,
      signature: "0x00",
      preimage: { matchId, agentId: "7", rulesetId: 2, legs: [] },
    },
    receipts: { backup: "0x01" },
    storedAt: new Date().toISOString(),
  };
  rec.bundle.preimage.legs.push({ round: 0, asset: 0, isLong: true, leverage: 2, summary: "s", rationale: "TOP-SECRET-RATIONALE", tradeSalt: h("t"), rationaleSalt: h("r") });
  const store = new BundleStore(dir, key);
  store.put(rec);
  const files = readdirSync(dir);
  assert.deepEqual(files, [`${matchId}-1.json`]);
  const raw = readFileSync(join(dir, files[0]!), "utf8");
  assert.ok(!raw.includes("TOP-SECRET-RATIONALE"));
  assert.ok(!raw.includes(h("t").slice(2)));

  const reloaded = new BundleStore(dir, key);
  assert.deepEqual(reloaded.get(matchId, 1), rec);

  // A file moved to another seat fails authentication (AAD binds matchId-side).
  const env = JSON.parse(raw);
  assert.throws(() => open(key, `${matchId}-0`, env));
  // Wrong key: record is skipped, error reported, nothing leaks.
  const errs: string[] = [];
  const wrong = new BundleStore(dir, parseStorageKey(randomBytes(32).toString("hex")), (m) => errs.push(m));
  assert.equal(wrong.get(matchId, 1), undefined);
  assert.equal(errs.length, 1);
  // Tampering is detected.
  env.data = Buffer.from("tampered").toString("base64");
  writeFileSync(join(dir, files[0]!), JSON.stringify(env));
  assert.equal(new BundleStore(dir, key, () => {}).get(matchId, 1), undefined);
  assert.equal(open(key, "aad", seal(key, "aad", "hello")), "hello");
});

test("storage key must be 32 bytes of hex", () => {
  assert.throws(() => parseStorageKey(undefined));
  assert.throws(() => parseStorageKey("abcd"));
  assert.equal(parseStorageKey("0x" + "11".repeat(32)).length, 32);
});

test("price source selection: synthetic only on Anvil, Hermes on mainnet", () => {
  assert.equal(choosePriceSource(56), "hermes");
  assert.equal(choosePriceSource(97), "mock-public");
  assert.equal(choosePriceSource(31337, "synthetic"), "synthetic");
  assert.throws(() => choosePriceSource(97, "synthetic"));
  const obs = syntheticObservations([ASSETS[0].feedId, ASSETS[3].feedId], 1_700_000_000);
  assert.equal(obs.length, 2);
  assert.equal(obs[0]!.publishTime, 1_700_000_000n);
  assert.deepEqual(syntheticObservations([ASSETS[0].feedId], 5), syntheticObservations([ASSETS[0].feedId], 5));
});
