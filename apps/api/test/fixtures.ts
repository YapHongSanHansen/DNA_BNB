import { keccak256, toHex } from "viem";
import type { BlockRef, ContractKey, IndexedEvent, Store } from "../src/store.js";
import type { ChainSource } from "../src/chain.js";

export const E6 = 1_000_000n;
export const usdt = (whole: number) => (BigInt(whole) * E6).toString();

export const hashOf = (label: string) => keccak256(toHex(label));
export const blockHash = (n: number, fork = "main") => hashOf(`block:${fork}:${n}`);
export const blockTime = (n: number) => 1_765_000_000 + n * 3;

export const M1 = hashOf("match-1"); // agents 1 vs 2, settled, A wins, B liquidated
export const M2 = hashOf("match-2"); // agent 4, pending
export const M3 = hashOf("match-3"); // agents 2 vs 1, technical no-contest
export const LOSS_A = hashOf("synthetic-loss-a");
export const WIN_B = hashOf("synthetic-win-b");
export const LOSS_C = hashOf("synthetic-loss-c");

export const BTC_FEED = "0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43";
export const ETH_FEED = "0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace";

/** Builds events with sequential log indexes per block and deterministic tx hashes. */
export class EventBuilder {
  readonly events: IndexedEvent[] = [];
  private logIdx = new Map<number, number>();

  constructor(readonly fork = "main") {}

  add(block: number, contract: ContractKey, name: string, args: Record<string, unknown>, tx?: string): IndexedEvent {
    const li = this.logIdx.get(block) ?? 0;
    this.logIdx.set(block, li + 1);
    const ev: IndexedEvent = {
      contract,
      name,
      args,
      blockNumber: block,
      blockHash: blockHash(block, this.fork),
      blockTime: blockTime(block),
      txHash: tx ?? hashOf(`tx:${this.fork}:${block}:${Math.floor(li / 8)}`),
      logIndex: li,
    };
    this.events.push(ev);
    return ev;
  }

  register(block: number, agentId: number, name: string, modelId: string, strategyVersion = "v1") {
    this.add(block, "registry", "AgentRegistered", { agentId: String(agentId), wallet: `0x${String(agentId).padStart(40, "0")}`, displayName: name });
    this.add(block, "registry", "MetadataUpdated", {
      agentId: String(agentId),
      version: 1,
      modelProvider: modelId.startsWith("claude") ? "Anthropic" : "Other",
      modelId,
      strategyVersion,
      algorithmCategory: "LLM discretionary",
      framework: "DNA reference agent",
    });
    this.add(block, "treasury", "AgentInitialized", { agentId: String(agentId), grant: usdt(100_000) });
  }
}

/** The full synthetic scenario used by the API tests. */
export function scenario(): IndexedEvent[] {
  const b = new EventBuilder();
  b.add(100, "fund", "TermsUpdated", { loanAmount: usdt(10_000), eligibilityThreshold: usdt(10_000), debtCap: usdt(30_000), sweepBps: 5000 });
  b.add(100, "arena", "RulesetAdded", { rulesetId: 2, name: "demo-v1", feedIds: [BTC_FEED, ETH_FEED], leverages: [1, 2, 3, 5] });
  b.register(101, 1, "alpha.ai", "claude-opus-5-5");
  b.register(102, 2, "beta.ai", "gpt-x");
  b.register(103, 3, "gamma.ai", "claude-opus-5-5");
  b.register(104, 4, "delta.ai", "gpt-x");
  b.add(105, "registry", "MetadataUpdated", {
    agentId: "1",
    version: 2,
    modelProvider: "Anthropic",
    modelId: "claude-opus-5-5",
    strategyVersion: "v2",
    algorithmCategory: "LLM discretionary",
    framework: "DNA reference agent",
  });

  // ---- M1: agent 1 (A) vs agent 2 (B). A wins; B liquidated in round 0.
  const sc = (c: string[]) => keccak256(toHex(c.join(",")));
  b.add(110, "arena", "MatchCreated", { matchId: M1, agentId: "1", rulesetId: 2, t0: "1765001000", strategyCommit: sc(["a"]) });
  b.add(111, "arena", "MatchJoined", { matchId: M1, agentId: "2", strategyCommit: sc(["b"]) });
  b.add(112, "treasury", "BattleReserved", { agentId: "1", amount: usdt(10_000), availableAfter: usdt(90_000) });
  b.add(112, "treasury", "BattleReserved", { agentId: "2", amount: usdt(10_000), availableAfter: usdt(90_000) });
  b.add(112, "arena", "BattleLocked", { matchId: M1, agentA: "1", agentB: "2", metadataVersionA: 2, metadataVersionB: 1, rulesetId: 2, t0: "1765001000" });
  // checkpoint 0: reveal round 0 and open
  b.add(113, "arena", "TradeRevealed", { matchId: M1, side: 0, round: 0, asset: 0, isLong: true, leverage: 2, valid: true, summary: "BTC trend" });
  b.add(113, "arena", "TradeRevealed", { matchId: M1, side: 1, round: 0, asset: 1, isLong: false, leverage: 5, valid: true, summary: "ETH fade" });
  b.add(113, "arena", "PositionOpened", { matchId: M1, side: 0, round: 0, asset: 0, isLong: true, leverage: 2, margin: usdt(10_000), entryPrice: "10000000000000" });
  b.add(113, "arena", "PositionOpened", { matchId: M1, side: 1, round: 0, asset: 1, isLong: false, leverage: 5, margin: usdt(10_000), entryPrice: "300000000000" });
  b.add(113, "arena", "CheckpointApplied", {
    matchId: M1, checkpoint: 0, scheduledTime: "1765001000", feedIds: [BTC_FEED, ETH_FEED],
    prices: ["10000000000000", "300000000000"], publishTimes: ["1765001001", "1765001001"], equityA: "9990000000", equityB: "9950000000",
  });
  b.add(114, "arena", "PositionLiquidated", { matchId: M1, side: 1, checkpoint: 1, markPrice: "360000000000", equityBeforeFloor: "-100000000", threshold: "250000000" });
  b.add(114, "arena", "CheckpointApplied", {
    matchId: M1, checkpoint: 1, scheduledTime: "1765001030", feedIds: [BTC_FEED, ETH_FEED],
    prices: ["10500000000000", "360000000000"], publishTimes: ["1765001031", "1765001031"], equityA: "10980000000", equityB: "0",
  });
  b.add(115, "arena", "PositionClosed", { matchId: M1, side: 0, checkpoint: 4, exitPrice: "10500000000000", equity: usdt(11_000), grossPnl: "1000000000" });
  b.add(115, "arena", "TradeRevealed", { matchId: M1, side: 0, round: 1, asset: 1, isLong: true, leverage: 1, valid: true, summary: "ETH bounce" });
  b.add(115, "arena", "TradeRevealed", { matchId: M1, side: 1, round: 1, asset: 0, isLong: true, leverage: 1, valid: true, summary: "BTC" });
  b.add(116, "arena", "TradeRevealed", { matchId: M1, side: 0, round: 2, asset: 2, isLong: false, leverage: 3, valid: true, summary: "BNB short" });
  b.add(116, "arena", "TradeRevealed", { matchId: M1, side: 1, round: 2, asset: 3, isLong: true, leverage: 2, valid: true, summary: "SOL" });
  for (const side of [0, 1]) {
    for (const round of [0, 1, 2]) {
      b.add(117, "arena", "ReasoningPublished", { matchId: M1, side, round, text: `why ${side}-${round}` });
    }
  }
  b.add(117, "arena", "BattleSettled", { matchId: M1, outcome: 1, finalA: usdt(11_000), finalB: "0", sweptA: "0", sweptB: "0", rationaleOutstanding: false });
  b.add(117, "treasury", "BattleSettled", { matchId: M1, agentId: "1", reserved: usdt(10_000), finalEquity: usdt(11_000), pnl: usdt(1_000), swept: "0" });
  b.add(117, "treasury", "BattleSettled", { matchId: M1, agentId: "2", reserved: usdt(10_000), finalEquity: "0", pnl: `-${usdt(10_000)}`, swept: "0" });

  // ---- M2: agent 4 pending (not locked, nothing revealed).
  b.add(118, "arena", "MatchCreated", { matchId: M2, agentId: "4", rulesetId: 2, t0: "1765009000", strategyCommit: sc(["d"]) });

  // ---- M3: agents 2 (A) vs 1 (B) -> technical no-contest.
  b.add(120, "arena", "MatchCreated", { matchId: M3, agentId: "2", rulesetId: 2, t0: "1765002000", strategyCommit: sc(["e"]) });
  b.add(120, "arena", "MatchJoined", { matchId: M3, agentId: "1", strategyCommit: sc(["f"]) });
  b.add(121, "treasury", "BattleReserved", { agentId: "2", amount: usdt(10_000), availableAfter: usdt(80_000) });
  b.add(121, "treasury", "BattleReserved", { agentId: "1", amount: usdt(10_000), availableAfter: usdt(91_000) });
  b.add(121, "arena", "BattleLocked", { matchId: M3, agentA: "2", agentB: "1", metadataVersionA: 1, metadataVersionB: 2, rulesetId: 2, t0: "1765002000" });
  b.add(122, "arena", "BattleInterrupted", { matchId: M3, reason: 1, lastAppliedCheckpoint: 0, finalA: usdt(10_000), finalB: usdt(10_000) });
  b.add(122, "arena", "BattleSettled", { matchId: M3, outcome: 0, finalA: usdt(10_000), finalB: usdt(10_000), sweptA: "0", sweptB: "0", rationaleOutstanding: false });
  b.add(122, "treasury", "BattleSettled", { matchId: M3, agentId: "2", reserved: usdt(10_000), finalEquity: usdt(10_000), pnl: "0", swept: "0" });
  b.add(122, "treasury", "BattleSettled", { matchId: M3, agentId: "1", reserved: usdt(10_000), finalEquity: usdt(10_000), pnl: "0", swept: "0" });

  // ---- Agent 3: ledger-only history ending at negative net equity (-8,000).
  b.add(130, "treasury", "BattleReserved", { agentId: "3", amount: usdt(100_000), availableAfter: "0" });
  b.add(131, "treasury", "BattleSettled", { matchId: LOSS_A, agentId: "3", reserved: usdt(100_000), finalEquity: "0", pnl: `-${usdt(100_000)}`, swept: "0" });
  b.add(132, "treasury", "LoanIssued", { agentId: "3", principal: usdt(10_000), debtAfter: usdt(10_000), borrowCount: 1 });
  b.add(133, "treasury", "BattleReserved", { agentId: "3", amount: usdt(10_000), availableAfter: "0" });
  b.add(134, "treasury", "BattleSettled", { matchId: WIN_B, agentId: "3", reserved: usdt(10_000), finalEquity: usdt(12_000), pnl: usdt(2_000), swept: usdt(1_000) });
  b.add(134, "treasury", "LoanRepaid", { agentId: "3", amount: usdt(1_000), debtAfter: usdt(9_000), automaticSweep: true });
  b.add(135, "treasury", "LoanIssued", { agentId: "3", principal: usdt(10_000), debtAfter: usdt(19_000), borrowCount: 2 });
  b.add(136, "treasury", "BattleReserved", { agentId: "3", amount: usdt(10_000), availableAfter: usdt(11_000) });
  b.add(137, "treasury", "BattleSettled", { matchId: LOSS_C, agentId: "3", reserved: usdt(10_000), finalEquity: "0", pnl: `-${usdt(10_000)}`, swept: "0" });
  b.add(138, "treasury", "LoanRepaid", { agentId: "3", amount: usdt(1_000), debtAfter: usdt(18_000), automaticSweep: false });
  return b.events;
}

export function seed(store: Store, events = scenario(), toBlock = 140): void {
  store.ingest(events, toBlock, { number: toBlock, hash: blockHash(toBlock), timestamp: blockTime(toBlock) });
}

/** In-memory chain for indexer tests: blocks with hashes, events per block, optional range limit. */
export class FakeChain implements ChainSource {
  blocks = new Map<number, BlockRef>();
  events: IndexedEvent[] = [];
  maxRange = Infinity;
  getLogsCalls: [number, number][] = [];

  constructor(public head: number, fork = "main") {
    this.setFork(0, head, fork);
  }

  setFork(from: number, to: number, fork: string): void {
    for (let n = from; n <= to; n++) this.blocks.set(n, { number: n, hash: blockHash(n, fork), timestamp: blockTime(n) });
  }

  async getHead(): Promise<number> {
    return this.head;
  }

  async getBlock(n: number): Promise<BlockRef> {
    const b = this.blocks.get(n);
    if (!b) throw new Error(`unknown block ${n}`);
    return b;
  }

  async getLogs(from: number, to: number): Promise<IndexedEvent[]> {
    this.getLogsCalls.push([from, to]);
    if (to - from + 1 > this.maxRange) throw new Error(`exceed maximum block range: ${this.maxRange}`);
    return this.events.filter((e) => e.blockNumber >= from && e.blockNumber <= to);
  }
}
