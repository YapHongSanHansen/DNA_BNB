/**
 * Synthetic battle: a tiny contract-faithful simulator that emits the same events, in the same
 * order, as DNAArena.advance/settle/finalizeExpired. buildEvidence reconstructs from these
 * events independently, so the tests compare two separate code paths.
 */
import { keccak256, toBytes, type Hex } from "viem";
import { ASSETS, evaluate } from "@dna/sdk";
import type { AgentContext, ChainEvent, MatchSnapshot, RulesetSnapshot, BuildEvidenceInput } from "../src/evidence.js";

export const MATCH_ID = keccak256(toBytes("synthetic-match")) as Hex;
export const ARENA = "0x0E3B745EC3bEF465DE96b91d92a400a18381F3e4" as const;

export const RULESET: RulesetSnapshot = {
  id: 2,
  name: "test-2min",
  roundDuration: 120,
  checkpointInterval: 60,
  gracePeriod: 900,
  priceWindow: 10,
  feeBps: 5,
  mmBps: 50,
  maxConfBps: 100,
  maxSummaryBytes: 140,
  maxRationaleBytes: 512,
  allocation: 10_000_000_000n,
  active: true,
  isMockPricing: true,
  feeds: ASSETS.map((a) => a.feedId as Hex),
  symbols: ASSETS.map((a) => a.symbol),
  leverages: [1, 2, 3, 5],
};

const p8 = (x: number) => BigInt(Math.round(x * 1e8));
/** PRICES[k][asset] for checkpoints 0..6 (BTC, ETH, BNB, SOL). */
export const PRICES: bigint[][] = [
  [100000, 3000, 600, 150],
  [101000, 2990, 602, 151],
  [102000, 3000, 605, 152],
  [101500, 3700, 603, 153],
  [101000, 3600, 610, 154],
  [100500, 3500, 612, 155],
  [100000, 3550, 615, 156],
].map((row) => row.map(p8));

export interface SimLeg {
  asset: number;
  isLong: boolean;
  leverage: number;
  valid?: boolean;
  summary: string;
}

export const LEGS: [SimLeg[], SimLeg[]] = [
  [
    { asset: 0, isLong: true, leverage: 2, summary: "BTC trend continuation" },
    { asset: 1, isLong: false, leverage: 5, summary: "ETH fade after spike" },
    { asset: 3, isLong: true, leverage: 3, summary: "SOL beta" },
  ],
  [
    { asset: 1, isLong: true, leverage: 1, summary: "ETH mean reversion" },
    { asset: 2, isLong: true, leverage: 3, summary: "BNB strength" },
    { asset: 0, isLong: false, leverage: 2, summary: "BTC rollover" },
  ],
];

export const RATIONALE: [string[], string[]] = [
  ["BTC above VWAP, trend intact.", "ETH overextended; short the spike.", "SOL follows BTC."],
  ["ETH oversold on 1h.", "BNB relative strength.", ""], // side B round 2 rationale never published
];

interface SimOptions {
  /** Drop CheckpointApplied for these k (simulates an indexing gap). */
  dropCheckpoints?: number[];
  /** Stop after this checkpoint and run technical closeout. */
  interruptAfter?: number;
  legs?: [SimLeg[], SimLeg[]];
  rationale?: [string[], string[]];
}

export function simulate(opts: SimOptions = {}): BuildEvidenceInput {
  const legs = opts.legs ?? LEGS;
  const rationale = opts.rationale ?? RATIONALE;
  const r = RULESET;
  const perRound = r.roundDuration / r.checkpointInterval;
  const total = 3 * perRound;
  const t0 = 1_800_000_000n;
  const events: ChainEvent[] = [];
  let block = 100n;
  let tx: Hex = "0x" as Hex;
  let logIndex = 0;
  const newTx = (label: string) => {
    tx = keccak256(toBytes(label));
    logIndex = 0;
    block += 1n;
  };
  const emit = (eventName: ChainEvent["eventName"], args: Record<string, unknown>) => {
    events.push({ eventName, args: { matchId: MATCH_ID, ...args }, txHash: tx, logIndex: logIndex++, blockNumber: block });
  };

  newTx("create");
  emit("MatchCreated", { agentId: 1n, rulesetId: 2, t0, strategyCommit: keccak256(toBytes("a")) });
  newTx("join");
  emit("MatchJoined", { agentId: 2n, strategyCommit: keccak256(toBytes("b")) });
  newTx("lock");
  emit("BattleLocked", { agentA: 1n, agentB: 2n, metadataVersionA: 1, metadataVersionB: 3, rulesetId: 2, t0 });

  const sides = [0, 1].map(() => ({
    balance: r.allocation,
    open: false,
    liquidated: false,
    asset: 0,
    isLong: true,
    leverage: 1,
    entry: 0n,
    lastMark: 0n,
  }));
  let lastApplied = -1;
  const stopAt = opts.interruptAfter ?? total;
  for (let k = 0; k <= stopAt; k++) {
    newTx(`cp-${k}`);
    const boundary = k % perRound === 0;
    const incoming = k / perRound;
    const opening = boundary && k < total;
    if (opening) {
      for (const s of [0, 1]) {
        const l = legs[s]![incoming]!;
        emit("TradeRevealed", { side: s, round: incoming, asset: l.asset, isLong: l.isLong, leverage: l.leverage, valid: l.valid ?? true, summary: l.summary });
      }
    }
    const eq: bigint[] = [0n, 0n];
    for (const s of [0, 1]) {
      const sd = sides[s]!;
      let mark = sd.balance;
      if (sd.open) {
        const p = PRICES[k]![sd.asset]!;
        sd.lastMark = p;
        const e = evaluate(sd.balance, sd.leverage, sd.isLong, sd.entry, p, r.feeBps, r.mmBps);
        if (e.liquidated) {
          emit("PositionLiquidated", { side: s, checkpoint: k, markPrice: p, equityBeforeFloor: sd.balance + e.grossPnl - e.entryFee - e.exitFee, threshold: e.threshold });
          sd.balance = 0n;
          sd.open = false;
          sd.liquidated = true;
          mark = 0n;
        } else if (boundary) {
          sd.balance = e.equity;
          sd.open = false;
          emit("PositionClosed", { side: s, checkpoint: k, exitPrice: p, equity: e.equity, grossPnl: e.grossPnl });
          mark = e.equity;
        } else {
          mark = e.equity;
        }
      }
      if (opening) {
        const l = legs[s]![incoming]!;
        if ((l.valid ?? true) && !sd.liquidated && sd.balance > 0n) {
          const p0 = PRICES[k]![l.asset]!;
          Object.assign(sd, { open: true, asset: l.asset, isLong: l.isLong, leverage: l.leverage, entry: p0, lastMark: p0 });
          emit("PositionOpened", { side: s, round: incoming, asset: l.asset, isLong: l.isLong, leverage: l.leverage, margin: sd.balance, entryPrice: p0 });
          mark = evaluate(sd.balance, l.leverage, l.isLong, p0, p0, r.feeBps, r.mmBps).equity;
        }
      }
      eq[s] = mark;
    }
    if (!opts.dropCheckpoints?.includes(k)) {
      emit("CheckpointApplied", {
        checkpoint: k,
        scheduledTime: t0 + BigInt(k * r.checkpointInterval),
        feedIds: r.feeds,
        prices: PRICES[k],
        publishTimes: r.feeds.map(() => t0 + BigInt(k * r.checkpointInterval)),
        equityA: eq[0],
        equityB: eq[1],
      });
    }
    lastApplied = k;
  }

  let status: MatchSnapshot["status"] = "Settled";
  let outcome = 0;
  let closeoutReason = 0;
  if (opts.interruptAfter !== undefined) {
    newTx("closeout");
    for (const s of [0, 1]) {
      const sd = sides[s]!;
      if (sd.open) {
        const e = evaluate(sd.balance, sd.leverage, sd.isLong, sd.entry, sd.lastMark, r.feeBps, r.mmBps);
        sd.balance = e.equity;
        sd.open = false;
        emit("PositionClosed", { side: s, checkpoint: lastApplied, exitPrice: sd.lastMark, equity: e.equity, grossPnl: e.grossPnl });
      }
    }
    emit("BattleInterrupted", { reason: 1, lastAppliedCheckpoint: lastApplied, finalA: sides[0]!.balance, finalB: sides[1]!.balance });
    emit("BattleSettled", { outcome: 0, finalA: sides[0]!.balance, finalB: sides[1]!.balance, sweptA: 0n, sweptB: 0n, rationaleOutstanding: false });
    status = "TechnicalNoContest";
    closeoutReason = 1;
  } else {
    newTx("settle");
    for (const s of [0, 1]) {
      rationale[s]!.forEach((text, round) => {
        if (text) emit("ReasoningPublished", { side: s, round, text });
      });
    }
    const [a, b] = [sides[0]!.balance, sides[1]!.balance];
    outcome = a > b ? 1 : b > a ? 2 : 3;
    emit("BattleSettled", { outcome, finalA: a, finalB: b, sweptA: 0n, sweptB: 0n, rationaleOutstanding: false });
  }

  const match: MatchSnapshot = {
    rulesetId: 2,
    status,
    t0,
    createdAt: t0 - 600n,
    nextCheckpoint: lastApplied + 1,
    outcome,
    rationaleOutstanding: false,
    closeoutReason,
    sides: [
      { agentId: 1n, metadataVersion: 1, balance: sides[0]!.balance, liquidated: sides[0]!.liquidated, rationaleMask: 7 },
      { agentId: 2n, metadataVersion: 3, balance: sides[1]!.balance, liquidated: sides[1]!.liquidated, rationaleMask: 3 },
    ],
  };
  const agent = (modelId: string, strategyVersion: string): AgentContext => ({
    metadata: { displayName: `${strategyVersion}.ai`, modelProvider: "Anthropic", modelId, strategyVersion, algorithmCategory: "LLM", framework: "DNA reference agent" },
    account: { available: "90000000000", reserved: "0", debt: "0", borrowCount: 0, totalBorrowed: "0", totalRepaid: "0", realizedPnl: "0" },
    stats: { battles: 1, wins: 0, draws: 0, losses: 1, liquidations: 1, noContests: 0 },
  });
  return { chainId: 97, arena: ARENA, matchId: MATCH_ID, match, ruleset: RULESET, events, agents: [agent("claude-opus-5-5", "v1"), agent("heuristic", "momentum-v3")] };
}
