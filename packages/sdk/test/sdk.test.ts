import { test } from "node:test";
import assert from "node:assert/strict";
import { keccak256, toBytes } from "viem";
import {
  dNAArenaAbi,
  getDeployment,
  publicClientFor,
  commitStrategy,
  predictMatchId,
  readinessDigest,
  evaluate,
  validateStrategy,
  liquidationMove,
  type StrategyPreimage,
} from "../src/index.js";

const dep = getDeployment(97);
const ctx = { chainId: 97, arena: dep.DNAArena };
const client = publicClientFor(97);

const strategy: StrategyPreimage = {
  matchId: keccak256(toBytes("test-match")),
  agentId: 7n,
  rulesetId: 2,
  legs: [
    { round: 0, asset: 0, isLong: true, leverage: 2, summary: "BTC trend", rationale: "r0", tradeSalt: keccak256(toBytes("t0")), rationaleSalt: keccak256(toBytes("s0")) },
    { round: 1, asset: 1, isLong: false, leverage: 3, summary: "ETH fade", rationale: "r1", tradeSalt: keccak256(toBytes("t1")), rationaleSalt: keccak256(toBytes("s1")) },
    { round: 2, asset: 3, isLong: true, leverage: 5, summary: "SOL beta", rationale: "r2", tradeSalt: keccak256(toBytes("t2")), rationaleSalt: keccak256(toBytes("s2")) },
  ],
};

test("spec liquidation example matches PaperMath.sol", () => {
  const e = evaluate(10_000_000_000n, 5, true, 10_000_000_000n, 8_040_000_000n, 5, 50);
  assert.equal(e.entryFee, 25_000_000n);
  assert.equal(e.exitFee, 20_100_000n);
  assert.equal(e.threshold, 201_000_000n);
  assert.equal(e.grossPnl, -9_800_000_000n);
  assert.equal(e.liquidated, true);
});

test("liquidation distance by leverage", () => {
  assert.ok(Math.abs(liquidationMove(5) - 0.195) < 0.01);
  assert.ok(liquidationMove(20) < 0.05);
});

test("keeper validation catches duplicate assets and bad leverage", () => {
  const bad = structuredClone(strategy);
  bad.legs[1].asset = 0;
  bad.legs[2].leverage = 7;
  const errs = validateStrategy(bad, { assetCount: 4, leverages: [1, 2, 3, 5], maxSummaryBytes: 140, maxRationaleBytes: 512 });
  assert.equal(errs.length, 2);
});

test("TS commitments equal the deployed DNAArena encodings (BSC testnet)", async () => {
  const c = commitStrategy(ctx, strategy);
  for (const i of [0, 1, 2] as const) {
    const l = strategy.legs[i];
    const onchainR = await client.readContract({
      address: dep.DNAArena, abi: dNAArenaAbi, functionName: "rationaleCommitment",
      args: [strategy.matchId, strategy.agentId, l.round, l.rationale, l.rationaleSalt],
    });
    assert.equal(onchainR, c.rationaleCommits[i]);
    const onchainT = await client.readContract({
      address: dep.DNAArena, abi: dNAArenaAbi, functionName: "tradeCommitment",
      args: [strategy.matchId, strategy.agentId, strategy.rulesetId, l.round, l.asset, l.isLong, l.leverage, l.summary, c.rationaleCommits[i], l.tradeSalt],
    });
    assert.equal(onchainT, c.tradeCommits[i]);
  }
  const d = readinessDigest(ctx, strategy.matchId, strategy.agentId, c.tradeCommits, 2, 1_900_000_000n);
  const onchainD = await client.readContract({
    address: dep.DNAArena, abi: dNAArenaAbi, functionName: "readinessDigest",
    args: [strategy.matchId, strategy.agentId, c.tradeCommits, 2, 1_900_000_000n],
  });
  assert.equal(onchainD, d);
  const nonce = await client.readContract({ address: dep.DNAArena, abi: dNAArenaAbi, functionName: "matchNonce", args: [1n] });
  const onchainId = await client.readContract({ address: dep.DNAArena, abi: dNAArenaAbi, functionName: "predictMatchId", args: [1n] });
  assert.equal(onchainId, predictMatchId(ctx, 1n, nonce));
});
