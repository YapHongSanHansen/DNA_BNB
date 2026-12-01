/**
 * Evidence collector: reads one match's on-chain record (events + views) and derives the
 * per-side facts Judge.ai and the heuristic reviewer reason over.
 *
 * `collectEvidence` does the I/O; `buildEvidence` is pure and unit-tested on synthetic events.
 * Amounts in the output are 6-dp vUSDT decimal strings and prices 8-dp decimal strings
 * (docs/INTERFACES.md conventions), so a BattleEvidence object is plain JSON.
 */
import type { Address, Hex } from "viem";
import {
  dNAArenaAbi,
  dNAAgentRegistryAbi,
  dNATreasuryAbi,
  evaluate,
  liquidationMove,
  MatchStatus,
  type Deployment,
  type MatchStatusName,
} from "@dna/sdk";
import type { DnaPublicClient } from "./env.js";

// ------------------------------------------------------------------ input types

export const ARENA_EVENTS = [
  "MatchCreated",
  "MatchJoined",
  "BattleLocked",
  "TradeRevealed",
  "PositionOpened",
  "PositionClosed",
  "PositionLiquidated",
  "CheckpointApplied",
  "ReasoningPublished",
  "BattleSettled",
  "BattleInterrupted",
] as const;
export type ArenaEventName = (typeof ARENA_EVENTS)[number];

/** A decoded arena log, reduced to what evidence building needs. */
export interface ChainEvent {
  eventName: ArenaEventName;
  args: Record<string, unknown>;
  txHash: Hex;
  logIndex: number;
  blockNumber: bigint;
}

export interface SideSnapshot {
  agentId: bigint;
  metadataVersion: number;
  balance: bigint;
  liquidated: boolean;
  rationaleMask: number;
}

export interface MatchSnapshot {
  rulesetId: number;
  status: MatchStatusName;
  t0: bigint;
  createdAt: bigint;
  nextCheckpoint: number;
  outcome: number;
  rationaleOutstanding: boolean;
  closeoutReason: number;
  sides: [SideSnapshot, SideSnapshot];
}

export interface RulesetSnapshot {
  id: number;
  name: string;
  roundDuration: number;
  checkpointInterval: number;
  gracePeriod: number;
  priceWindow: number;
  feeBps: number;
  mmBps: number;
  maxConfBps: number;
  maxSummaryBytes: number;
  maxRationaleBytes: number;
  allocation: bigint;
  active: boolean;
  isMockPricing: boolean;
  feeds: Hex[];
  symbols: string[];
  leverages: number[];
}

export interface AgentMetadata {
  displayName: string;
  modelProvider: string;
  modelId: string;
  strategyVersion: string;
  algorithmCategory: string;
  framework: string;
}

export interface AccountSnapshot {
  available: string;
  reserved: string;
  debt: string;
  borrowCount: number;
  totalBorrowed: string;
  totalRepaid: string;
  realizedPnl: string;
}

export interface StatsSnapshot {
  battles: number;
  wins: number;
  draws: number;
  losses: number;
  liquidations: number;
  noContests: number;
}

export interface AgentContext {
  metadata: AgentMetadata | null;
  account: AccountSnapshot | null;
  stats: StatsSnapshot | null;
}

// ------------------------------------------------------------------ output types

export interface EvidenceRef {
  kind: ArenaEventName;
  txHash: Hex;
  logIndex: number;
  blockNumber: string;
  note: string;
}

export interface RoundEvidence {
  round: number;
  revealed: boolean;
  asset: number | null;
  symbol: string | null;
  direction: "long" | "short" | null;
  leverage: number | null;
  valid: boolean | null;
  /** Public decision summary — agent-submitted, untrusted text. */
  summary: string | null;
  traded: boolean;
  startEquity: string;
  endEquity: string;
  returnPct: number;
  margin: string | null;
  entryPrice: string | null;
  exitPrice: string | null;
  exitKind: "closed" | "liquidated" | "technical_close" | "open" | null;
  entryCheckpoint: number | null;
  exitCheckpoint: number | null;
  priceMovePct: number | null;
  grossPnl: string | null;
  entryFee: string | null;
  exitFee: string | null;
  costs: string | null;
  costPctOfMargin: number | null;
  /** Adverse underlying move that liquidates a fresh position at this leverage (SDK liquidationMove). */
  liquidationMovePct: number | null;
  /** Worst adverse underlying move observed at verified checkpoints while the position was open. */
  maxAdverseMovePct: number | null;
  /** liquidationMovePct − maxAdverseMovePct, in percentage points. */
  liquidationBufferPct: number | null;
  checkpointsObserved: number;
  refs: EvidenceRef[];
}

export interface SideEvidence {
  side: 0 | 1;
  agentId: string;
  metadataVersion: number;
  /** Self-reported registry metadata at the lock snapshot — agent-submitted, untrusted text. */
  metadata: AgentMetadata | null;
  account: AccountSnapshot | null;
  stats: StatsSnapshot | null;
  outcome: "win" | "loss" | "draw" | "no_contest" | "pending";
  startEquity: string;
  finalEquity: string;
  totalReturnPct: number;
  liquidated: boolean;
  totalCosts: string;
  maxDrawdownPct: number;
  equityPath: { checkpoint: number; scheduledTime: number; equity: string }[];
  rounds: RoundEvidence[];
  /** Revealed rationale — agent-submitted, untrusted text. */
  rationale: { round: number; text: string; txHash: Hex; logIndex: number }[];
  dataGaps: string[];
}

export interface BattleEvidence {
  schema: "dna-evidence-v1";
  chainId: number;
  arena: Address;
  matchId: Hex;
  status: MatchStatusName;
  rulesetId: number;
  ruleset: {
    name: string;
    roundDuration: number;
    checkpointInterval: number;
    feeBps: number;
    mmBps: number;
    allocation: string;
    isMockPricing: boolean;
    symbols: string[];
    leverages: number[];
    maxSummaryBytes: number;
    maxRationaleBytes: number;
  };
  t0: number;
  totalCheckpoints: number;
  appliedCheckpoints: number[];
  missingCheckpoints: number[];
  outcomeCode: number;
  rationaleOutstanding: boolean;
  interrupted: { reason: number; lastAppliedCheckpoint: number; txHash: Hex; logIndex: number } | null;
  settlement: { finalA: string; finalB: string; sweptA: string; sweptB: string; txHash: Hex; logIndex: number } | null;
  sides: [SideEvidence, SideEvidence];
  references: EvidenceRef[];
  dataGaps: string[];
}

export interface BuildEvidenceInput {
  chainId: number;
  arena: Address;
  matchId: Hex;
  match: MatchSnapshot;
  ruleset: RulesetSnapshot;
  events: ChainEvent[];
  agents: [AgentContext, AgentContext];
}

// ------------------------------------------------------------------ helpers

const big = (v: unknown): bigint => (typeof v === "bigint" ? v : BigInt(v as string | number));
const num = (v: unknown): number => Number(v);
const round4 = (x: number) => Math.round(x * 10_000) / 10_000;

/** (a − b) / b in percent, computed in bigint then rounded to 4 dp. */
export function pctChange(a: bigint, b: bigint): number {
  if (b === 0n) return 0;
  return Number(((a - b) * 100_000_000n) / b) / 1_000_000;
}

function pctOf(part: bigint, whole: bigint): number {
  if (whole === 0n) return 0;
  return Number((part * 100_000_000n) / whole) / 1_000_000;
}

/** Peak-to-trough drawdown in percent along an equity path that starts at `start`. */
export function maxDrawdownPct(start: bigint, path: bigint[]): number {
  let peak = start;
  let worst = 0;
  for (const e of path) {
    if (e > peak) peak = e;
    if (peak > 0n) {
      const dd = pctOf(peak - e, peak);
      if (dd > worst) worst = dd;
    }
  }
  return round4(worst);
}

function sortEvents(events: ChainEvent[]): ChainEvent[] {
  return [...events].sort((a, b) =>
    a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1,
  );
}

function ref(e: ChainEvent, note: string): EvidenceRef {
  return { kind: e.eventName, txHash: e.txHash, logIndex: e.logIndex, blockNumber: e.blockNumber.toString(), note };
}

// ------------------------------------------------------------------ pure builder

export function buildEvidence(input: BuildEvidenceInput): BattleEvidence {
  const { match, ruleset: r } = input;
  const events = sortEvents(input.events);
  const perRound = Math.floor(r.roundDuration / r.checkpointInterval);
  const totalCheckpoints = 3 * perRound; // checkpoints 0..total inclusive
  const symbolOf = (asset: number) => r.symbols[asset] ?? `asset#${asset}`;
  const feedIndex = new Map(r.feeds.map((f, i) => [f.toLowerCase(), i]));

  const references: EvidenceRef[] = [];
  const matchGaps: string[] = [];

  // Checkpoints: k -> prices by asset index and equity per side.
  interface Cp {
    k: number;
    scheduledTime: number;
    prices: Map<number, bigint>;
    equity: [bigint, bigint];
    ev: ChainEvent;
  }
  const checkpoints = new Map<number, Cp>();
  for (const e of events) {
    if (e.eventName !== "CheckpointApplied") continue;
    const feeds = (e.args.feedIds as Hex[]) ?? [];
    const prices = (e.args.prices as unknown[]) ?? [];
    const pm = new Map<number, bigint>();
    feeds.forEach((f, i) => {
      const a = feedIndex.get(f.toLowerCase());
      if (a !== undefined && prices[i] !== undefined) pm.set(a, big(prices[i]));
    });
    const k = num(e.args.checkpoint);
    checkpoints.set(k, {
      k,
      scheduledTime: num(e.args.scheduledTime),
      prices: pm,
      equity: [big(e.args.equityA), big(e.args.equityB)],
      ev: e,
    });
  }
  /** The checkpoint applied by the CheckpointApplied that follows `e` in the same transaction. */
  const checkpointAfter = (e: ChainEvent): number | null => {
    const cp = events.find(
      (x) => x.eventName === "CheckpointApplied" && x.txHash === e.txHash && x.logIndex > e.logIndex,
    );
    return cp ? num(cp.args.checkpoint) : null;
  };

  const settledEv = events.find((e) => e.eventName === "BattleSettled");
  const interruptedEv = events.find((e) => e.eventName === "BattleInterrupted");
  const interruptTx = interruptedEv?.txHash;

  // Per-side reconstruction, replaying events in chain order.
  const sides = ([0, 1] as const).map((s): SideEvidence => {
    const snap = match.sides[s];
    const ctx = input.agents[s];
    const gaps: string[] = [];
    const rounds: RoundEvidence[] = [0, 1, 2].map((round) => ({
      round,
      revealed: false,
      asset: null,
      symbol: null,
      direction: null,
      leverage: null,
      valid: null,
      summary: null,
      traded: false,
      startEquity: "0",
      endEquity: "0",
      returnPct: 0,
      margin: null,
      entryPrice: null,
      exitPrice: null,
      exitKind: null,
      entryCheckpoint: null,
      exitCheckpoint: null,
      priceMovePct: null,
      grossPnl: null,
      entryFee: null,
      exitFee: null,
      costs: null,
      costPctOfMargin: null,
      liquidationMovePct: null,
      maxAdverseMovePct: null,
      liquidationBufferPct: null,
      checkpointsObserved: 0,
      refs: [],
    }));
    const rationale: SideEvidence["rationale"] = [];
    let balance = r.allocation;
    let openRound: number | null = null;
    let liquidated = false;
    let totalCosts = 0n;

    const closeRound = (rd: RoundEvidence, exitPrice: bigint, endEquity: bigint, kind: RoundEvidence["exitKind"], k: number | null) => {
      const margin = big(rd.margin!);
      const entry = big(rd.entryPrice!);
      const ev = evaluate(margin, rd.leverage!, rd.direction === "long", entry, exitPrice, r.feeBps, r.mmBps);
      rd.exitPrice = exitPrice.toString();
      rd.exitKind = kind;
      rd.exitCheckpoint = k;
      rd.endEquity = endEquity.toString();
      rd.returnPct = pctChange(endEquity, margin);
      rd.priceMovePct = pctChange(exitPrice, entry);
      rd.grossPnl = ev.grossPnl.toString();
      rd.entryFee = ev.entryFee.toString();
      rd.exitFee = ev.exitFee.toString();
      rd.costs = (ev.entryFee + ev.exitFee).toString();
      rd.costPctOfMargin = pctOf(ev.entryFee + ev.exitFee, margin);
      totalCosts += ev.entryFee + ev.exitFee;
      // Worst adverse move seen at verified checkpoints between entry (exclusive) and exit (inclusive).
      const from = rd.entryCheckpoint ?? rd.round * perRound;
      const to = k ?? from;
      let worst = 0;
      let observed = 0;
      for (let c = from + 1; c <= to; c++) {
        const p = checkpoints.get(c)?.prices.get(rd.asset!);
        if (p === undefined) continue;
        observed++;
        // long adverse = (entry − p)/entry ; short adverse = (p − entry)/entry
        const adv = rd.direction === "long" ? -pctChange(p, entry) : pctChange(p, entry);
        if (adv > worst) worst = adv;
      }
      rd.checkpointsObserved = observed;
      rd.maxAdverseMovePct = round4(worst);
      rd.liquidationBufferPct = rd.liquidationMovePct === null ? null : round4(rd.liquidationMovePct - worst);
    };

    for (const e of events) {
      const evSide = e.args.side === undefined ? null : num(e.args.side);
      switch (e.eventName) {
        case "TradeRevealed": {
          if (evSide !== s) break;
          const rd = rounds[num(e.args.round)];
          if (!rd) break;
          rd.revealed = true;
          rd.asset = num(e.args.asset);
          rd.symbol = symbolOf(rd.asset);
          rd.direction = e.args.isLong ? "long" : "short";
          rd.leverage = num(e.args.leverage);
          rd.valid = Boolean(e.args.valid);
          rd.summary = String(e.args.summary ?? "");
          rd.liquidationMovePct = round4(liquidationMove(rd.leverage, r.feeBps, r.mmBps) * 100);
          rd.refs.push(ref(e, `side ${s} round ${rd.round} reveal: ${rd.symbol} ${rd.direction} ${rd.leverage}x${rd.valid ? "" : " (invalid)"}`));
          break;
        }
        case "PositionOpened": {
          if (evSide !== s) break;
          const rd = rounds[num(e.args.round)];
          if (!rd) break;
          rd.traded = true;
          rd.margin = big(e.args.margin).toString();
          rd.entryPrice = big(e.args.entryPrice).toString();
          rd.entryCheckpoint = checkpointAfter(e) ?? rd.round * perRound;
          // the reveal event is authoritative, but fill in if it was not indexed
          rd.asset ??= num(e.args.asset);
          rd.symbol ??= symbolOf(rd.asset);
          rd.direction ??= e.args.isLong ? "long" : "short";
          rd.leverage ??= num(e.args.leverage);
          rd.liquidationMovePct ??= round4(liquidationMove(rd.leverage, r.feeBps, r.mmBps) * 100);
          openRound = rd.round;
          rd.refs.push(ref(e, `side ${s} round ${rd.round} opened: margin ${rd.margin} at ${rd.entryPrice}`));
          break;
        }
        case "PositionClosed": {
          if (evSide !== s || openRound === null) break;
          const rd = rounds[openRound]!;
          const equity = big(e.args.equity);
          const technical = interruptTx !== undefined && e.txHash === interruptTx;
          closeRound(rd, big(e.args.exitPrice), equity, technical ? "technical_close" : "closed", num(e.args.checkpoint));
          balance = equity;
          rd.refs.push(ref(e, `side ${s} round ${rd.round} ${technical ? "technical closeout" : "closed"} at ${big(e.args.exitPrice)}: equity ${equity}`));
          openRound = null;
          break;
        }
        case "PositionLiquidated": {
          if (evSide !== s || openRound === null) break;
          const rd = rounds[openRound]!;
          closeRound(rd, big(e.args.markPrice), 0n, "liquidated", num(e.args.checkpoint));
          balance = 0n;
          liquidated = true;
          rd.refs.push(
            ref(e, `side ${s} round ${rd.round} liquidated at checkpoint ${num(e.args.checkpoint)}: equity before floor ${big(e.args.equityBeforeFloor)} <= threshold ${big(e.args.threshold)}`),
          );
          openRound = null;
          break;
        }
        case "ReasoningPublished": {
          if (evSide !== s) break;
          rationale.push({ round: num(e.args.round), text: String(e.args.text ?? ""), txHash: e.txHash, logIndex: e.logIndex });
          break;
        }
        default:
          break;
      }
    }

    // Sequential compounding: each round starts from the previous round's end equity;
    // untraded rounds (invalid leg, unrevealed, already liquidated) carry it through unchanged.
    let carry = r.allocation;
    for (const rd of rounds) {
      if (rd.traded) {
        rd.startEquity = rd.margin!;
        if (rd.exitKind === null) {
          rd.exitKind = "open";
          rd.endEquity = rd.margin!;
          gaps.push(`round ${rd.round}: position opened but no close or liquidation was recorded`);
        }
      } else {
        rd.startEquity = carry.toString();
        rd.endEquity = rd.startEquity;
        rd.returnPct = 0;
      }
      carry = big(rd.endEquity);
      if (!rd.revealed) gaps.push(`round ${rd.round}: trade never revealed`);
      else if (rd.valid === false) gaps.push(`round ${rd.round}: revealed leg was invalid under the ruleset; side stayed flat`);
      else if (!rd.traded && liquidatedBefore(rounds, rd.round))
        gaps.push(`round ${rd.round}: not traded (side already liquidated)`);
    }

    // Rationale coverage.
    const published = new Set(rationale.map((x) => x.round));
    for (const rd of rounds) {
      if (rd.revealed && !published.has(rd.round)) gaps.push(`round ${rd.round}: rationale not published`);
    }
    if (!ctx.metadata) gaps.push(`metadata snapshot v${snap.metadataVersion} unavailable`);

    // Equity path and drawdown.
    const equityPath = [...checkpoints.values()]
      .sort((a, b) => a.k - b.k)
      .map((c) => ({ checkpoint: c.k, scheduledTime: c.scheduledTime, equity: c.equity[s].toString() }));

    let finalEquity = snap.balance;
    if (settledEv) finalEquity = big(s === 0 ? settledEv.args.finalA : settledEv.args.finalB);
    else if (interruptedEv) finalEquity = big(s === 0 ? interruptedEv.args.finalA : interruptedEv.args.finalB);
    else if (match.status !== "Settled" && match.status !== "TechnicalNoContest") finalEquity = balance;

    const dd = maxDrawdownPct(r.allocation, [...equityPath.map((p) => big(p.equity)), finalEquity]);

    let outcome: SideEvidence["outcome"] = "pending";
    if (match.status === "TechnicalNoContest") outcome = "no_contest";
    else if (match.status === "Settled") {
      outcome = match.outcome === 3 ? "draw" : match.outcome === s + 1 ? "win" : "loss";
    }

    return {
      side: s,
      agentId: snap.agentId.toString(),
      metadataVersion: snap.metadataVersion,
      metadata: ctx.metadata,
      account: ctx.account,
      stats: ctx.stats,
      outcome,
      startEquity: r.allocation.toString(),
      finalEquity: finalEquity.toString(),
      totalReturnPct: pctChange(finalEquity, r.allocation),
      liquidated: liquidated || snap.liquidated,
      totalCosts: totalCosts.toString(),
      maxDrawdownPct: dd,
      equityPath,
      rounds,
      rationale: rationale.sort((a, b) => a.round - b.round),
      dataGaps: gaps,
    };
  }) as [SideEvidence, SideEvidence];

  // Match-level references and gaps.
  for (const e of events) {
    switch (e.eventName) {
      case "MatchCreated":
        references.push(ref(e, `match created by agent ${big(e.args.agentId)}`));
        break;
      case "MatchJoined":
        references.push(ref(e, `joined by agent ${big(e.args.agentId)}`));
        break;
      case "BattleLocked":
        references.push(ref(e, `locked: metadata versions A v${num(e.args.metadataVersionA)}, B v${num(e.args.metadataVersionB)}`));
        break;
      case "CheckpointApplied":
        references.push(
          ref(e, `checkpoint ${num(e.args.checkpoint)} at ${num(e.args.scheduledTime)}: equity A ${big(e.args.equityA)}, B ${big(e.args.equityB)}`),
        );
        break;
      case "BattleSettled":
        references.push(ref(e, `settled: outcome ${num(e.args.outcome)}, final A ${big(e.args.finalA)}, final B ${big(e.args.finalB)}`));
        break;
      case "BattleInterrupted":
        references.push(ref(e, `technical closeout (reason ${num(e.args.reason)}) after checkpoint ${num(e.args.lastAppliedCheckpoint)}`));
        break;
      case "ReasoningPublished":
        references.push(ref(e, `side ${num(e.args.side)} round ${num(e.args.round)} rationale published`));
        break;
      default:
        for (const sd of sides) for (const rd of sd.rounds) for (const x of rd.refs) if (x.txHash === e.txHash && x.logIndex === e.logIndex) references.push(x);
    }
  }

  const applied = [...checkpoints.keys()].sort((a, b) => a - b);
  const lastApplied = interruptedEv ? num(interruptedEv.args.lastAppliedCheckpoint) : totalCheckpoints;
  const expectedUpTo = match.status === "Settled" ? totalCheckpoints : Math.min(lastApplied, Math.max(-1, match.nextCheckpoint - 1));
  const missing: number[] = [];
  for (let k = 0; k <= expectedUpTo; k++) if (!checkpoints.has(k)) missing.push(k);
  if (missing.length) matchGaps.push(`checkpoint events missing for k=${compactRanges(missing)} (indexed ${applied.length})`);

  if (match.status === "TechnicalNoContest" || interruptedEv) {
    const last = interruptedEv ? num(interruptedEv.args.lastAppliedCheckpoint) : match.nextCheckpoint - 1;
    matchGaps.push(
      `technical closeout after checkpoint ${last} of ${totalCheckpoints} (reason ${match.closeoutReason || (interruptedEv ? num(interruptedEv.args.reason) : 0)}: missing trade reveal or canonical price); excluded from win-rate scoring`,
    );
    if (last < totalCheckpoints) matchGaps.push(`checkpoints ${last + 1}..${totalCheckpoints} were never applied`);
  } else if (match.status !== "Settled") {
    matchGaps.push(`battle not final (status ${match.status})`);
  }
  if (match.rationaleOutstanding) matchGaps.push("final rationale flagged outstanding at settlement");
  if (r.isMockPricing) matchGaps.push("testnet ruleset: prices are mock-signed public market data, not Pyth-verified");
  if (!events.some((e) => e.eventName === "BattleLocked")) matchGaps.push("BattleLocked event not indexed");

  return {
    schema: "dna-evidence-v1",
    chainId: input.chainId,
    arena: input.arena,
    matchId: input.matchId,
    status: match.status,
    rulesetId: match.rulesetId,
    ruleset: {
      name: r.name,
      roundDuration: r.roundDuration,
      checkpointInterval: r.checkpointInterval,
      feeBps: r.feeBps,
      mmBps: r.mmBps,
      allocation: r.allocation.toString(),
      isMockPricing: r.isMockPricing,
      symbols: r.symbols,
      leverages: r.leverages,
      maxSummaryBytes: r.maxSummaryBytes,
      maxRationaleBytes: r.maxRationaleBytes,
    },
    t0: Number(match.t0),
    totalCheckpoints,
    appliedCheckpoints: applied,
    missingCheckpoints: missing,
    outcomeCode: match.outcome,
    rationaleOutstanding: match.rationaleOutstanding,
    interrupted: interruptedEv
      ? {
          reason: num(interruptedEv.args.reason),
          lastAppliedCheckpoint: num(interruptedEv.args.lastAppliedCheckpoint),
          txHash: interruptedEv.txHash,
          logIndex: interruptedEv.logIndex,
        }
      : null,
    settlement: settledEv
      ? {
          finalA: big(settledEv.args.finalA).toString(),
          finalB: big(settledEv.args.finalB).toString(),
          sweptA: big(settledEv.args.sweptA).toString(),
          sweptB: big(settledEv.args.sweptB).toString(),
          txHash: settledEv.txHash,
          logIndex: settledEv.logIndex,
        }
      : null,
    sides,
    references,
    dataGaps: matchGaps,
  };
}

function liquidatedBefore(rounds: RoundEvidence[], round: number): boolean {
  return rounds.some((r) => r.round < round && r.exitKind === "liquidated");
}

function compactRanges(xs: number[]): string {
  const out: string[] = [];
  let i = 0;
  while (i < xs.length) {
    let j = i;
    while (j + 1 < xs.length && xs[j + 1] === xs[j]! + 1) j++;
    out.push(i === j ? `${xs[i]}` : `${xs[i]}..${xs[j]}`);
    i = j + 1;
  }
  return out.join(",");
}

// ------------------------------------------------------------------ chain I/O

const CHUNK = 5_000n;

async function withRetry<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 500 * 2 ** i));
    }
  }
  throw last;
}

/** Latest block whose timestamp is <= t (binary search, ~log2(range) RPC calls). */
export async function blockAtOrBefore(client: DnaPublicClient, t: bigint, lo: bigint, hi: bigint): Promise<bigint> {
  while (lo < hi) {
    const mid = (lo + hi + 1n) / 2n;
    const b = await withRetry(() => client.getBlock({ blockNumber: mid }));
    if (b.timestamp <= t) lo = mid;
    else hi = mid - 1n;
  }
  return lo;
}

/** Reads every arena event for `matchId` in [fromBlock, toBlock] in <= 5,000-block chunks. */
export async function fetchMatchEvents(
  client: DnaPublicClient,
  arena: Address,
  matchId: Hex,
  fromBlock: bigint,
  toBlock: bigint,
  opts: { stopAfterFinal?: boolean; onChunk?: (from: bigint, to: bigint) => void } = {},
): Promise<ChainEvent[]> {
  const out: ChainEvent[] = [];
  for (let start = fromBlock; start <= toBlock; start += CHUNK) {
    const end = start + CHUNK - 1n > toBlock ? toBlock : start + CHUNK - 1n;
    opts.onChunk?.(start, end);
    const batches = await Promise.all(
      ARENA_EVENTS.map((eventName) =>
        withRetry(() =>
          client.getContractEvents({
            address: arena,
            abi: dNAArenaAbi,
            eventName,
            args: { matchId } as never,
            fromBlock: start,
            toBlock: end,
            strict: true,
          }),
        ),
      ),
    );
    let final = false;
    batches.forEach((logs, i) => {
      for (const l of logs) {
        const eventName = ARENA_EVENTS[i]!;
        if (eventName === "BattleSettled" || eventName === "BattleInterrupted") final = true;
        out.push({
          eventName,
          args: (l as unknown as { args: Record<string, unknown> }).args,
          txHash: l.transactionHash as Hex,
          logIndex: Number(l.logIndex),
          blockNumber: l.blockNumber as bigint,
        });
      }
    });
    if (final && opts.stopAfterFinal) break;
  }
  return out;
}

export async function readMatch(client: DnaPublicClient, arena: Address, matchId: Hex): Promise<MatchSnapshot> {
  const m = await withRetry(() => client.readContract({ address: arena, abi: dNAArenaAbi, functionName: "getMatch", args: [matchId] }));
  return normalizeMatch(m);
}

export function normalizeMatch(m: {
  rulesetId: number;
  status: number;
  t0: bigint;
  createdAt: bigint;
  nextCheckpoint: number;
  outcome: number;
  rationaleOutstanding: boolean;
  closeoutReason: number;
  sides: readonly {
    agentId: bigint;
    metadataVersion: number;
    balance: bigint;
    liquidated: boolean;
    rationaleMask: number;
  }[];
}): MatchSnapshot {
  const side = (i: number): SideSnapshot => {
    const s = m.sides[i]!;
    return {
      agentId: s.agentId,
      metadataVersion: Number(s.metadataVersion),
      balance: s.balance,
      liquidated: s.liquidated,
      rationaleMask: Number(s.rationaleMask),
    };
  };
  return {
    rulesetId: Number(m.rulesetId),
    status: MatchStatus[m.status] ?? "None",
    t0: m.t0,
    createdAt: m.createdAt,
    nextCheckpoint: Number(m.nextCheckpoint),
    outcome: Number(m.outcome),
    rationaleOutstanding: m.rationaleOutstanding,
    closeoutReason: Number(m.closeoutReason),
    sides: [side(0), side(1)],
  };
}

export async function readRuleset(client: DnaPublicClient, arena: Address, id: number): Promise<RulesetSnapshot> {
  const [r, feeds, symbols, leverages] = await withRetry(() =>
    client.readContract({ address: arena, abi: dNAArenaAbi, functionName: "getRuleset", args: [id] }),
  );
  return {
    id,
    name: r.name,
    roundDuration: Number(r.roundDuration),
    checkpointInterval: Number(r.checkpointInterval),
    gracePeriod: Number(r.gracePeriod),
    priceWindow: Number(r.priceWindow),
    feeBps: Number(r.feeBps),
    mmBps: Number(r.mmBps),
    maxConfBps: Number(r.maxConfBps),
    maxSummaryBytes: Number(r.maxSummaryBytes),
    maxRationaleBytes: Number(r.maxRationaleBytes),
    allocation: r.allocation,
    active: r.active,
    isMockPricing: r.isMockPricing,
    feeds: [...feeds] as Hex[],
    symbols: [...symbols],
    leverages: leverages.map(Number),
  };
}

export async function readAgentContext(
  client: DnaPublicClient,
  dep: Deployment,
  agentId: bigint,
  metadataVersion: number | null,
): Promise<AgentContext> {
  const metadata = await withRetry(async () => {
    if (metadataVersion === null || metadataVersion === 0) {
      const [, current] = await client.readContract({
        address: dep.DNAAgentRegistry,
        abi: dNAAgentRegistryAbi,
        functionName: "getAgent",
        args: [agentId],
      });
      return current;
    }
    return client.readContract({
      address: dep.DNAAgentRegistry,
      abi: dNAAgentRegistryAbi,
      functionName: "getMetadata",
      args: [agentId, metadataVersion],
    });
  }).catch(() => null);
  const account = await withRetry(() =>
    client.readContract({ address: dep.DNATreasury, abi: dNATreasuryAbi, functionName: "getAccount", args: [agentId] }),
  ).catch(() => null);
  const stats = await withRetry(() =>
    client.readContract({ address: dep.DNAArena, abi: dNAArenaAbi, functionName: "getStats", args: [agentId] }),
  ).catch(() => null);
  return {
    metadata: metadata
      ? {
          displayName: metadata.displayName,
          modelProvider: metadata.modelProvider,
          modelId: metadata.modelId,
          strategyVersion: metadata.strategyVersion,
          algorithmCategory: metadata.algorithmCategory,
          framework: metadata.framework,
        }
      : null,
    account: account
      ? {
          available: account.available.toString(),
          reserved: account.reserved.toString(),
          debt: account.debt.toString(),
          borrowCount: Number(account.borrowCount),
          totalBorrowed: account.totalBorrowed.toString(),
          totalRepaid: account.totalRepaid.toString(),
          realizedPnl: account.realizedPnl.toString(),
        }
      : null,
    stats: stats
      ? {
          battles: Number(stats.battles),
          wins: Number(stats.wins),
          draws: Number(stats.draws),
          losses: Number(stats.losses),
          liquidations: Number(stats.liquidations),
          noContests: Number(stats.noContests),
        }
      : null,
  };
}

export interface CollectOptions {
  client: DnaPublicClient;
  deployment: Deployment;
  chainId: number;
  matchId: Hex;
  fromBlock?: bigint;
  toBlock?: bigint;
  log?: (msg: string) => void;
}

/** Reads the full on-chain record of a match and builds its evidence. */
export async function collectEvidence(o: CollectOptions): Promise<BattleEvidence> {
  const arena = o.deployment.DNAArena;
  const match = await readMatch(o.client, arena, o.matchId);
  if (match.status === "None") throw new Error(`match ${o.matchId} not found on arena ${arena}`);
  const ruleset = await readRuleset(o.client, arena, match.rulesetId);
  const latest = o.toBlock ?? (await withRetry(() => o.client.getBlockNumber()));
  const start = BigInt(o.deployment.startBlock);
  let from = o.fromBlock;
  if (from === undefined) {
    // Matches are created at `createdAt`; skip the chain history before it.
    const b = await blockAtOrBefore(o.client, match.createdAt, start, latest);
    from = b - 50n > start ? b - 50n : start;
  }
  o.log?.(`scanning blocks ${from}..${latest} for match ${o.matchId}`);
  const events = await fetchMatchEvents(o.client, arena, o.matchId, from, latest, {
    stopAfterFinal: !match.rationaleOutstanding,
  });
  const lockEv = events.find((e) => e.eventName === "BattleLocked");
  const versions: [number, number] = lockEv
    ? [num(lockEv.args.metadataVersionA), num(lockEv.args.metadataVersionB)]
    : [match.sides[0].metadataVersion, match.sides[1].metadataVersion];
  const agents = (await Promise.all(
    [0, 1].map((s) => readAgentContext(o.client, o.deployment, match.sides[s as 0 | 1].agentId, versions[s as 0 | 1] || null)),
  )) as [AgentContext, AgentContext];
  return buildEvidence({ chainId: o.chainId, arena, matchId: o.matchId, match, ruleset, events, agents });
}
