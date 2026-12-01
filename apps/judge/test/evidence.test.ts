import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate, liquidationMove } from "@dna/sdk";
import { buildEvidence, maxDrawdownPct, pctChange } from "../src/evidence.js";
import { PRICES, RULESET, simulate } from "./fixtures.js";

const r = RULESET;

test("round returns, prices and costs match PaperMath for a closed round", () => {
  const ev = buildEvidence(simulate());
  const a0 = ev.sides[0].rounds[0]!;
  const expected = evaluate(r.allocation, 2, true, PRICES[0]![0]!, PRICES[2]![0]!, r.feeBps, r.mmBps);
  assert.equal(a0.symbol, "BTC/USD");
  assert.equal(a0.direction, "long");
  assert.equal(a0.leverage, 2);
  assert.equal(a0.exitKind, "closed");
  assert.equal(a0.entryCheckpoint, 0);
  assert.equal(a0.exitCheckpoint, 2);
  assert.equal(a0.margin, r.allocation.toString());
  assert.equal(a0.endEquity, expected.equity.toString());
  assert.equal(a0.entryFee, expected.entryFee.toString());
  assert.equal(a0.exitFee, expected.exitFee.toString());
  assert.equal(a0.costs, (expected.entryFee + expected.exitFee).toString());
  assert.equal(a0.returnPct, pctChange(expected.equity, r.allocation));
  assert.equal(a0.priceMovePct, 2); // 100000 -> 102000
  assert.equal(a0.checkpointsObserved, 2);
  assert.equal(a0.maxAdverseMovePct, 0); // price only rose
  // 2x round-trip cost ~ 2 * 2 * 5bps = 0.2% of margin (+ tiny exit-notional effect)
  assert.ok(Math.abs(a0.costPctOfMargin! - 0.202) < 0.001, `cost pct ${a0.costPctOfMargin}`);
});

test("liquidated round: zero equity, liquidation distance and adverse excursion", () => {
  const ev = buildEvidence(simulate());
  const a1 = ev.sides[0].rounds[1]!;
  assert.equal(a1.exitKind, "liquidated");
  assert.equal(a1.exitCheckpoint, 3);
  assert.equal(a1.endEquity, "0");
  assert.equal(a1.returnPct, -100);
  assert.equal(a1.liquidationMovePct, Math.round(liquidationMove(5, 5, 50) * 100 * 10_000) / 10_000);
  // ETH 3000 -> 3700 against a short: 23.3333% adverse
  assert.ok(Math.abs(a1.maxAdverseMovePct! - 23.3333) < 0.001);
  assert.ok(a1.liquidationBufferPct! < 0);
  // Round 2 was revealed but never traded: side already at zero.
  const a2 = ev.sides[0].rounds[2]!;
  assert.equal(a2.revealed, true);
  assert.equal(a2.traded, false);
  assert.equal(a2.startEquity, "0");
  assert.equal(a2.returnPct, 0);
  assert.ok(ev.sides[0].dataGaps.includes("round 2: not traded (side already liquidated)"));
  assert.equal(ev.sides[0].liquidated, true);
  assert.equal(ev.sides[0].finalEquity, "0");
  assert.equal(ev.sides[0].maxDrawdownPct, 100);
});

test("outcome, compounding, equity path and totals", () => {
  const ev = buildEvidence(simulate());
  const [a, b] = ev.sides;
  assert.equal(ev.status, "Settled");
  assert.equal(a.outcome, "loss");
  assert.equal(b.outcome, "win");
  // Sequential compounding: each traded round's margin is the previous round's end equity.
  assert.equal(b.rounds[1]!.margin, b.rounds[0]!.endEquity);
  assert.equal(b.rounds[2]!.margin, b.rounds[1]!.endEquity);
  assert.equal(b.finalEquity, b.rounds[2]!.endEquity);
  assert.equal(b.totalReturnPct, pctChange(BigInt(b.finalEquity), r.allocation));
  const costs = b.rounds.reduce((s, x) => s + BigInt(x.costs ?? "0"), 0n);
  assert.equal(b.totalCosts, costs.toString());
  assert.equal(b.equityPath.length, 7);
  assert.equal(ev.totalCheckpoints, 6);
  assert.deepEqual(ev.missingCheckpoints, []);
  assert.equal(b.maxDrawdownPct, maxDrawdownPct(r.allocation, [...b.equityPath.map((p) => BigInt(p.equity)), BigInt(b.finalEquity)]));
  assert.ok(b.maxDrawdownPct > 0);
});

test("data gaps: missing rationale, mock pricing, missing checkpoints", () => {
  const ev = buildEvidence(simulate({ dropCheckpoints: [4, 5] }));
  assert.ok(ev.sides[1].dataGaps.includes("round 2: rationale not published"));
  assert.ok(!ev.sides[0].dataGaps.some((g) => g.includes("rationale not published")));
  assert.deepEqual(ev.missingCheckpoints, [4, 5]);
  assert.ok(ev.dataGaps.some((g) => g.startsWith("checkpoint events missing for k=4..5")));
  assert.ok(ev.dataGaps.some((g) => g.includes("mock-signed")));
  assert.equal(ev.sides[0].rationale.length, 3);
  assert.equal(ev.sides[1].rationale.length, 2);
});

test("technical closeout is tagged no_contest with closeout exit", () => {
  const ev = buildEvidence(simulate({ interruptAfter: 3 }));
  assert.equal(ev.status, "TechnicalNoContest");
  assert.equal(ev.sides[0].outcome, "no_contest");
  assert.equal(ev.sides[1].outcome, "no_contest");
  const b1 = ev.sides[1].rounds[1]!;
  assert.equal(b1.exitKind, "technical_close");
  assert.equal(b1.exitPrice, PRICES[3]![2]!.toString());
  assert.equal(ev.interrupted?.lastAppliedCheckpoint, 3);
  assert.ok(ev.dataGaps.some((g) => g.includes("technical closeout after checkpoint 3 of 6")));
  assert.ok(ev.dataGaps.some((g) => g.includes("checkpoints 4..6 were never applied")));
  assert.ok(ev.sides[1].dataGaps.includes("round 2: trade never revealed"));
});

test("evidence references carry tx hash and log index", () => {
  const ev = buildEvidence(simulate());
  assert.ok(ev.references.length > 10);
  for (const x of ev.references) {
    assert.match(x.txHash, /^0x[0-9a-f]{64}$/);
    assert.ok(Number.isInteger(x.logIndex) && x.logIndex >= 0);
  }
  assert.ok(ev.references.some((x) => x.kind === "BattleSettled"));
  assert.ok(ev.sides[0].rounds[1]!.refs.some((x) => x.kind === "PositionLiquidated"));
  // Plain JSON (no bigints) so it can be saved and reloaded with --evidence-file.
  assert.doesNotThrow(() => JSON.stringify(ev));
});

test("maxDrawdownPct", () => {
  assert.equal(maxDrawdownPct(100n, [110n, 99n, 120n]), 10);
  assert.equal(maxDrawdownPct(100n, [100n, 100n]), 0);
  assert.equal(maxDrawdownPct(100n, [50n, 0n]), 100);
});
