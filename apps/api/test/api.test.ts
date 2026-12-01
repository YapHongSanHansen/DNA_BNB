import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { Store } from "../src/store.js";
import { createApp } from "../src/server.js";
import { M1, M2, M3, seed, usdt } from "./fixtures.js";

let dataDir: string;
let store: Store;
let app: ReturnType<typeof createApp>;

async function get(path: string): Promise<{ status: number; body: any; headers: Headers }> {
  const res = await app.request(path, { headers: { Origin: "http://localhost:3000" } });
  return { status: res.status, body: await res.json(), headers: res.headers };
}

function assertEnvelope(body: any): void {
  assert.equal(body.schemaVersion, "1");
  assert.equal(body.chainId, 97);
  assert.equal(body.indexedBlock, 140);
  assert.ok("data" in body);
}

before(() => {
  dataDir = mkdtempSync(join(tmpdir(), "dna-api-test-"));
  store = new Store(":memory:");
  seed(store);
  app = createApp({ store, chainId: 97, dataDir, keeperUrl: "http://127.0.0.1:1", startBlock: 100, confirmations: 15 });

  // Judge.ai output: one valid file and one malformed file for M1.
  mkdirSync(join(dataDir, "judge"), { recursive: true });
  writeFileSync(
    join(dataDir, "judge", `${M1}-0.json`),
    JSON.stringify({ judgeVersion: "judge-v1", status: "complete", matchId: M1, side: 0, agentId: "1", outcome: "win", summary: "ok" }),
  );
  writeFileSync(join(dataDir, "judge", `${M1}-1.json`), "{ not json");
  // Agent memory: one decision for a revealed battle, one for a pending (unrevealed) battle.
  mkdirSync(join(dataDir, "agents", "1"), { recursive: true });
  writeFileSync(
    join(dataDir, "agents", "1", "memory.json"),
    JSON.stringify({
      agentId: "1",
      strategyVersions: [{ version: "v2", createdAt: "2026-12-01T00:00:00Z", hypothesis: "lower leverage", basedOnReports: [`${M1}-0`], params: { maxLeverage: 2 } }],
      decisions: [
        { matchId: M1, version: "v2", legs: [{ round: 0, asset: 0, isLong: true, leverage: 2, summary: "BTC trend", rationale: "SECRET", tradeSalt: "0x01" }] },
      ],
    }),
  );
  mkdirSync(join(dataDir, "agents", "4"), { recursive: true });
  writeFileSync(
    join(dataDir, "agents", "4", "memory.json"),
    JSON.stringify({ agentId: "4", decisions: [{ matchId: M2, version: "v1", legs: [{ round: 0, asset: 3, isLong: false, leverage: 5, summary: "UNREVEALED" }] }] }),
  );
  mkdirSync(join(dataDir, "agents", "2"), { recursive: true });
  writeFileSync(join(dataDir, "agents", "2", "memory.json"), "[[[");
});

after(() => {
  store.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test("event-derived ledger reproduces treasury math", () => {
  const acc = (id: number) => store.get("SELECT * FROM accounts WHERE agent_id = ?", id)!;
  assert.equal(acc(1).available, usdt(101_000));
  assert.equal(acc(1).reserved, "0");
  assert.equal(acc(2).available, usdt(90_000));
  assert.equal(acc(3).available, usdt(10_000));
  assert.equal(acc(3).debt, usdt(18_000));
  assert.equal(acc(3).borrow_count, 2);
  assert.equal(acc(3).total_borrowed, usdt(20_000));
  assert.equal(acc(3).total_repaid, usdt(2_000));
});

test("GET /health", async () => {
  const { status, body } = await get("/health");
  assert.equal(status, 200);
  assertEnvelope(body);
  assert.equal(body.data.ok, true);
  assert.equal(body.data.indexedBlock, 140);
  assert.ok(body.data.counts.events > 50);
});

test("GET /v1/agents shape, CORS and cursor pagination", async () => {
  const p1 = await get("/v1/agents?limit=3");
  assert.equal(p1.status, 200);
  assertEnvelope(p1.body);
  assert.equal(p1.headers.get("access-control-allow-origin"), "*");
  assert.equal(p1.body.data.length, 3);
  assert.equal(typeof p1.body.nextCursor, "string");
  const a1 = p1.body.data[0];
  for (const k of ["agentId", "wallet", "displayName", "modelProvider", "modelId", "strategyVersion", "netEquity", "debt", "borrowCount", "battles", "wins", "draws", "losses", "liquidations", "noContests"]) {
    assert.ok(k in a1, `missing ${k}`);
  }
  assert.equal(a1.agentId, "1");
  assert.equal(a1.strategyVersion, "v2");
  assert.equal(a1.netEquity, usdt(101_000));
  assert.deepEqual(a1.source.txHash.length, 66);
  const p2 = await get(`/v1/agents?limit=3&cursor=${p1.body.nextCursor}`);
  assert.deepEqual(p2.body.data.map((a: any) => a.agentId), ["4"]);
  assert.equal(p2.body.nextCursor, null);
  // limit clamps at 100; bad cursor -> 400
  assert.equal((await get("/v1/agents?limit=1000")).body.data.length, 4);
  const bad = await get("/v1/agents?cursor=%%%");
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, "bad_cursor");
});

test("GET /v1/agents/{id} detail with stats excluding no-contests", async () => {
  const { status, body } = await get("/v1/agents/1");
  assert.equal(status, 200);
  assertEnvelope(body);
  const d = body.data;
  assert.equal(d.displayName, "alpha.ai");
  assert.equal(d.metadataVersion, 2);
  assert.deepEqual(d.metadata, {
    modelProvider: "Anthropic",
    modelId: "claude-opus-5-5",
    strategyVersion: "v2",
    algorithmCategory: "LLM discretionary",
    framework: "DNA reference agent",
    selfReported: true,
  });
  assert.equal(d.metadataHistory.length, 2);
  assert.equal(d.metadataHistory[0].strategyVersion, "v1");
  assert.equal(d.account.netEquity, usdt(101_000));
  assert.equal(d.account.roiBps, 100);
  assert.equal(d.account.basis, "events");
  assert.deepEqual(
    { battles: d.stats.battles, wins: d.stats.wins, noContests: d.stats.noContests, winRateBps: d.stats.winRateBps, sampleSize: d.stats.sampleSize },
    { battles: 1, wins: 1, noContests: 1, winRateBps: 10000, sampleSize: 1 },
  );
  assert.deepEqual(d.recentBattles, [M3, M1]);
  assert.equal(d.equityHistory.length, 3);
  assert.equal(d.equityHistory[1].matchId, M1);
  assert.equal(d.equityHistory[1].netEquity, usdt(101_000));

  const d2 = (await get("/v1/agents/2")).body.data;
  assert.equal(d2.stats.losses, 1);
  assert.equal(d2.stats.liquidations, 1);
  assert.equal(d2.stats.winRateBps, 0);

  assert.equal((await get("/v1/agents/99")).status, 404);
  assert.equal((await get("/v1/agents/abc")).status, 400);
});

test("GET /v1/leaderboards ranks by signed net equity (negative last) and filters by model", async () => {
  const { body } = await get("/v1/leaderboards");
  assertEnvelope(body);
  assert.deepEqual(body.data.map((e: any) => [e.rank, e.agentId, e.netEquity]), [
    [1, "1", usdt(101_000)],
    [2, "4", usdt(100_000)],
    [3, "2", usdt(90_000)],
    [4, "3", `-${usdt(8_000)}`],
  ]);
  const last = body.data[3];
  assert.equal(last.roiBps, -10800);
  assert.equal(last.debt, usdt(18_000));
  assert.equal(last.borrowCount, 2);
  assert.equal(last.winRateBps, null);
  assert.equal(last.sampleSize, 0);

  const claude = (await get("/v1/leaderboards?model=claude-opus-5-5")).body.data;
  assert.deepEqual(claude.map((e: any) => [e.rank, e.agentId]), [
    [1, "1"],
    [2, "3"],
  ]);

  const p1 = (await get("/v1/leaderboards?limit=2")).body;
  const p2 = (await get(`/v1/leaderboards?limit=2&cursor=${p1.nextCursor}`)).body;
  assert.deepEqual([...p1.data, ...p2.data].map((e: any) => e.rank), [1, 2, 3, 4]);
  assert.equal(p2.nextCursor, null);
});

test("GET /v1/battles list, filters and pagination", async () => {
  const all = (await get("/v1/battles")).body;
  assertEnvelope(all);
  assert.deepEqual(all.data.map((b: any) => b.matchId), [M3, M2, M1]);
  const m1 = all.data[2];
  assert.deepEqual(
    { status: m1.status, rulesetId: m1.rulesetId, t0: m1.t0, agentA: m1.agentA, agentB: m1.agentB, outcome: m1.outcome, finalA: m1.finalA, finalB: m1.finalB },
    { status: "Settled", rulesetId: 2, t0: 1765001000, agentA: "1", agentB: "2", outcome: "A", finalA: usdt(11_000), finalB: "0" },
  );
  assert.equal(all.data[0].status, "TechnicalNoContest");
  assert.equal(all.data[0].noContest, true);
  assert.equal(all.data[1].agentB, null);

  assert.deepEqual((await get("/v1/battles?status=pending")).body.data.map((b: any) => b.matchId), [M2]);
  assert.deepEqual((await get("/v1/battles?agentId=4")).body.data.map((b: any) => b.matchId), [M2]);
  assert.equal((await get("/v1/battles?status=bogus")).status, 400);

  const p1 = (await get("/v1/battles?limit=2")).body;
  assert.equal(p1.data.length, 2);
  const p2 = (await get(`/v1/battles?limit=2&cursor=${p1.nextCursor}`)).body;
  assert.deepEqual(p2.data.map((b: any) => b.matchId), [M1]);
  assert.equal(p2.nextCursor, null);
});

test("GET /v1/battles/{id} exposes only revealed on-chain data with sources", async () => {
  const { status, body } = await get(`/v1/battles/${M1.toUpperCase().replace("0X", "0x")}`);
  assert.equal(status, 200);
  const d = body.data;
  assert.equal(d.matchId, M1);
  assert.equal(d.status, "Settled");
  assert.equal(d.outcome, "A");
  assert.equal(d.ruleset.name, "demo-v1");
  assert.equal(d.rationaleOutstanding, false);
  assert.equal(d.closeoutReason, 0);
  assert.match(d.createdTx, /^0x[0-9a-f]{64}$/);
  assert.match(d.lockTx, /^0x[0-9a-f]{64}$/);
  assert.match(d.settlementTx, /^0x[0-9a-f]{64}$/);
  assert.equal(d.sides.length, 2);
  const [a, b] = d.sides;
  assert.equal(a.agentId, "1");
  assert.equal(a.metadataVersion, 2);
  assert.equal(a.strategyVersion, "v2");
  assert.equal(a.legs.length, 3);
  assert.deepEqual(
    { round: a.legs[0].round, asset: a.legs[0].asset, symbol: a.legs[0].symbol, isLong: a.legs[0].isLong, leverage: a.legs[0].leverage, valid: a.legs[0].valid, summary: a.legs[0].summary },
    { round: 0, asset: 0, symbol: "BTC/USD", isLong: true, leverage: 2, valid: true, summary: "BTC trend" },
  );
  assert.equal(a.rationale.length, 3);
  assert.equal(b.liquidated, true);
  assert.equal(a.liquidated, false);
  assert.equal(d.checkpoints.length, 2);
  assert.deepEqual(d.checkpoints[0].prices, ["10000000000000", "300000000000"]);
  assert.equal(typeof d.checkpoints[0].logIndex, "number");
  const opened = d.positions.filter((p: any) => p.event === "opened");
  assert.deepEqual(opened.map((p: any) => p.checkpoint), [0, 0]);
  assert.deepEqual(d.positions.map((p: any) => p.event), ["opened", "opened", "liquidated", "closed"]);

  // Pending battle: no legs, no rationale, no snapshot.
  const p = (await get(`/v1/battles/${M2}`)).body.data;
  assert.equal(p.status, "Pending");
  assert.deepEqual(p.sides[0].legs, []);
  assert.equal(p.sides[0].metadataVersion, null);
  assert.equal(p.sides[1].agentId, null);

  const nc = (await get(`/v1/battles/${M3}`)).body.data;
  assert.equal(nc.noContest, true);
  assert.equal(nc.closeoutReason, 1);
  assert.match(nc.interruptedTx, /^0x/);

  assert.equal((await get(`/v1/battles/0x${"ab".repeat(32)}`)).status, 404);
  assert.equal((await get("/v1/battles/0x1234")).status, 400);
});

test("GET /v1/battles/{id}/feedback tolerates malformed and absent judge files", async () => {
  const r = await get(`/v1/battles/${M1}/feedback`);
  assert.equal(r.status, 200);
  assertEnvelope(r.body);
  assert.equal(r.body.data.length, 1);
  assert.equal(r.body.data[0].judgeVersion, "judge-v1");
  assert.equal(r.body.warnings.length, 1);
  const none = await get(`/v1/battles/${M2}/feedback`);
  assert.deepEqual(none.body.data, []);
});

test("GET /v1/agents/{id}/memory redacts anything not revealed on-chain", async () => {
  const m1 = (await get("/v1/agents/1/memory")).body;
  assertEnvelope(m1);
  assert.equal(m1.data.memoryFile, "ok");
  assert.equal(m1.data.strategyVersions[0].version, "v2");
  assert.equal(m1.data.judgeReports.length, 1);
  const leg = m1.data.decisions[0].legs[0];
  assert.equal(leg.revealed, true);
  assert.equal(leg.summary, "BTC trend");
  assert.ok(!JSON.stringify(m1).includes("SECRET"), "rationale from memory.json must never be relayed");
  assert.ok(!JSON.stringify(m1).includes("tradeSalt"));
  assert.equal(m1.data.revealedLegs.length, 3);

  const m4 = (await get("/v1/agents/4/memory")).body;
  assert.deepEqual(m4.data.decisions[0].legs, [{ round: 0, revealed: false }]);
  assert.ok(!JSON.stringify(m4).includes("UNREVEALED"));

  const m2 = (await get("/v1/agents/2/memory")).body;
  assert.equal(m2.data.memoryFile, "malformed");
  assert.deepEqual(m2.data.decisions, []);
  const m3 = (await get("/v1/agents/3/memory")).body;
  assert.equal(m3.data.memoryFile, "absent");
});

test("GET /v1/strategies filters revealed legs of settled battles", async () => {
  const all = (await get("/v1/strategies")).body;
  assertEnvelope(all);
  assert.equal(all.data.length, 6); // only M1 is Settled
  const s = all.data[0];
  for (const k of ["matchId", "agentId", "round", "symbol", "isLong", "leverage", "summary", "rationale", "result", "modelId", "strategyVersion", "source"]) {
    assert.ok(k in s, `missing ${k}`);
  }
  assert.deepEqual(
    (await get("/v1/strategies?asset=BTC")).body.data.map((x: any) => [x.agentId, x.round, x.result]),
    [
      ["1", 0, "win"],
      ["2", 1, "loss"],
    ],
  );
  assert.equal((await get("/v1/strategies?model=gpt-x")).body.data.length, 3);
  assert.equal((await get("/v1/strategies?strategyVersion=v2")).body.data.length, 3);
  assert.equal((await get("/v1/strategies?strategyVersion=v2&asset=eth/usd")).body.data.length, 1);
  const p1 = (await get("/v1/strategies?limit=4")).body;
  const p2 = (await get(`/v1/strategies?limit=4&cursor=${p1.nextCursor}`)).body;
  assert.equal(p1.data.length + p2.data.length, 6);
  assert.equal(p2.nextCursor, null);
});

test("GET /v1/fund/{id} returns terms, eligibility and loan history", async () => {
  const f3 = (await get("/v1/fund/3")).body.data;
  assert.equal(f3.basis, "events");
  assert.deepEqual(f3.terms, { loanAmount: usdt(10_000), eligibilityThreshold: usdt(10_000), debtCap: usdt(30_000), sweepBps: 5000 });
  assert.equal(f3.available, usdt(10_000));
  assert.equal(f3.debt, usdt(18_000));
  assert.equal(f3.eligible, false);
  assert.equal(f3.reason, "capital_above_threshold");
  assert.deepEqual(
    f3.loans.map((l: any) => [l.kind, l.amount, l.automatic]),
    [
      ["issued", usdt(10_000), false],
      ["repaid", usdt(1_000), true],
      ["issued", usdt(10_000), false],
      ["repaid", usdt(1_000), false],
    ],
  );
  assert.match(f3.loans[0].txHash, /^0x/);
  assert.equal(typeof f3.loans[0].blockNumber, "number");
  const f4 = (await get("/v1/fund/4")).body.data;
  assert.equal(f4.reason, "in_battle");
  assert.equal((await get("/v1/fund/77")).status, 404);
});

test("POST /v1/battles/{id}/strategies proxies unchanged to the keeper", async () => {
  let seen: { method?: string; url?: string; body?: string; ct?: string } = {};
  const keeper: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen = { method: req.method, url: req.url, body: Buffer.concat(chunks).toString("utf8"), ct: req.headers["content-type"] };
      res.writeHead(422, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "invalid", errors: ["stub says no"] }));
    });
  });
  await new Promise<void>((r) => keeper.listen(0, "127.0.0.1", r));
  const port = (keeper.address() as AddressInfo).port;
  try {
    const proxied = createApp({ store, chainId: 97, dataDir, keeperUrl: `http://127.0.0.1:${port}`, startBlock: 100, confirmations: 15 });
    const raw = `{"agentId":"1","side":0,"preimage":{"legs":[]},"signature":"0xabc"}  `;
    const res = await proxied.request(`/v1/battles/${M2}/strategies`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: "http://localhost:3000" },
      body: raw,
    });
    assert.equal(res.status, 422);
    assert.deepEqual(await res.json(), { status: "invalid", errors: ["stub says no"] });
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.equal(seen.method, "POST");
    assert.equal(seen.url, `/v1/battles/${M2}/strategies`);
    assert.equal(seen.body, raw, "body must be forwarded byte-for-byte");
    assert.equal(seen.ct, "application/json");

    // CORS preflight for the POST route.
    const pre = await proxied.request(`/v1/battles/${M2}/strategies`, {
      method: "OPTIONS",
      headers: { Origin: "http://localhost:3000", "Access-Control-Request-Method": "POST" },
    });
    assert.equal(pre.status, 204);
    assert.match(pre.headers.get("access-control-allow-methods") ?? "", /POST/);

    // Path validation and keeper outage.
    assert.equal((await proxied.request("/v1/battles/..%2Fadmin/strategies", { method: "POST", body: "{}" })).status, 422);
  } finally {
    keeper.close();
  }
  const down = await app.request(`/v1/battles/${M2}/strategies`, { method: "POST", body: "{}" });
  assert.equal(down.status, 502);
  assert.equal((await down.json()).status, "keeper_unavailable");
});
