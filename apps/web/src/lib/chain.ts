import { createPublicClient, decodeEventLog, http, pad, toHex, type Address, type Hex, type Log } from "viem";
import {
  ASSETS,
  dNAAgentRegistryAbi,
  dNAArenaAbi,
  dNATreasuryAbi,
  fundAgentAbi,
  getChain,
  MatchStatus,
  mockAgentIDAbi,
  rpcUrl,
} from "@dna/sdk";
import { CHAIN_ID, deployment, RPC_URL } from "./config";
import type {
  AgentView,
  BattleRow,
  BattleView,
  CheckpointView,
  FundView,
  LeaderRow,
  LegView,
  LoanEventView,
  MetadataView,
  PositionEventView,
  RationaleView,
  RulesetView,
  SideView,
} from "./types";
import { outcome } from "./normalize";

/**
 * Direct BSC reads. Used for wallet-specific state (always authoritative) and as the fallback
 * for every public view when the DNA API is unreachable. No browser-only APIs here, so Node
 * scripts can import it (see scripts/check-chain.ts).
 *
 * Same chain + RPC as the SDK's publicClientFor(97); reads issued in the same tick are batched
 * through Multicall3 to keep the fallback to a handful of RPC calls.
 */
export const publicClient = createPublicClient({
  chain: getChain(CHAIN_ID),
  transport: http(RPC_URL ?? rpcUrl(CHAIN_ID), { timeout: 15_000, retryCount: 2 }),
  batch: { multicall: { wait: 16 } },
});

const D = deployment;
const INITIAL_GRANT = 100_000_000_000n;
const LOG_CHUNK = 50_000n;

// ------------------------------------------------------------------ rulesets

const rulesetCache = new Map<number, Promise<RulesetView>>();

export function readRuleset(id: number): Promise<RulesetView> {
  let p = rulesetCache.get(id);
  if (!p) {
    p = publicClient
      .readContract({ address: D.DNAArena, abi: dNAArenaAbi, functionName: "getRuleset", args: [id] })
      .then(([r, feeds, symbols, leverages]) => ({
        id,
        name: r.name,
        roundDuration: Number(r.roundDuration),
        checkpointInterval: Number(r.checkpointInterval),
        gracePeriod: Number(r.gracePeriod),
        minLeadTime: Number(r.minLeadTime),
        maxLeadTime: Number(r.maxLeadTime),
        priceWindow: Number(r.priceWindow),
        feeBps: Number(r.feeBps),
        mmBps: Number(r.mmBps),
        maxConfBps: Number(r.maxConfBps),
        maxSummaryBytes: Number(r.maxSummaryBytes),
        maxRationaleBytes: Number(r.maxRationaleBytes),
        allocation: r.allocation,
        active: r.active,
        isMockPricing: r.isMockPricing,
        feedIds: [...feeds] as Hex[],
        symbols: [...symbols],
        leverages: leverages.map(Number),
      }));
    // Rulesets are immutable except `active`; drop failed lookups so they can be retried.
    p.catch(() => rulesetCache.delete(id));
    rulesetCache.set(id, p);
  }
  return p;
}

export async function readRulesets(): Promise<RulesetView[]> {
  const count = await publicClient.readContract({ address: D.DNAArena, abi: dNAArenaAbi, functionName: "rulesetCount" });
  const ids = Array.from({ length: Number(count) }, (_, i) => i + 1);
  return Promise.all(ids.map(readRuleset));
}

/** Checkpoints per battle: k = 0..3*perRound inclusive. */
export const totalCheckpoints = (r: Pick<RulesetView, "roundDuration" | "checkpointInterval">) =>
  3 * (r.roundDuration / r.checkpointInterval) + 1;

// ------------------------------------------------------------------ time and blocks

export async function chainTime(): Promise<number> {
  const b = await publicClient.getBlock({ blockTag: "latest" });
  return Number(b.timestamp);
}

let blockTimeCache: Promise<number> | null = null;
function avgBlockTime(head: bigint, headTs: bigint): Promise<number> {
  if (!blockTimeCache) {
    blockTimeCache = publicClient
      .getBlock({ blockNumber: head - 20_000n })
      .then((b) => Math.max(0.1, Number(headTs - b.timestamp) / 20_000))
      .catch(() => 0.45);
  }
  return blockTimeCache;
}

/** Conservative block number at or before unix time `ts` (never before the deployment). */
async function blockBefore(ts: number): Promise<{ from: bigint; head: bigint }> {
  const headBlock = await publicClient.getBlock({ blockTag: "latest" });
  const head = headBlock.number!;
  const bt = await avgBlockTime(head, headBlock.timestamp);
  const back = BigInt(Math.ceil(((Number(headBlock.timestamp) - ts) / bt) * 1.15) + 400);
  let from = head - back;
  if (from < BigInt(D.startBlock)) from = BigInt(D.startBlock);
  return { from, head };
}

/** eth_getLogs with raw topic filters, chunked to stay inside public RPC limits. */
async function rawLogs(address: Address, topics: (Hex | null)[], from: bigint, to: bigint, maxChunks = 60): Promise<Log[]> {
  const out: Log[] = [];
  let start = from;
  let chunks = 0;
  while (start <= to && chunks < maxChunks) {
    const end = start + LOG_CHUNK - 1n > to ? to : start + LOG_CHUNK - 1n;
    const logs = (await publicClient.request({
      method: "eth_getLogs",
      params: [{ address, topics, fromBlock: toHex(start), toBlock: toHex(end) }],
    })) as Log[];
    out.push(...logs);
    start = end + 1n;
    chunks++;
  }
  return out;
}

// ------------------------------------------------------------------ agents

export async function readDisplayName(agentId: bigint): Promise<string> {
  if (agentId === 0n) return "";
  const [, current] = await publicClient.readContract({
    address: D.DNAAgentRegistry,
    abi: dNAAgentRegistryAbi,
    functionName: "getAgent",
    args: [agentId],
  });
  return current.displayName;
}

function roiBps(net: bigint): number {
  return Number(((net - INITIAL_GRANT) * 10_000n) / INITIAL_GRANT);
}

export async function readAgentView(agentIdStr: string): Promise<AgentView | null> {
  const agentId = BigInt(agentIdStr);
  const [[agent, current], account, net, stats, active] = await Promise.all([
    publicClient.readContract({ address: D.DNAAgentRegistry, abi: dNAAgentRegistryAbi, functionName: "getAgent", args: [agentId] }),
    publicClient.readContract({ address: D.DNATreasury, abi: dNATreasuryAbi, functionName: "getAccount", args: [agentId] }),
    publicClient.readContract({ address: D.DNATreasury, abi: dNATreasuryAbi, functionName: "netEquity", args: [agentId] }),
    publicClient.readContract({ address: D.DNAArena, abi: dNAArenaAbi, functionName: "getStats", args: [agentId] }),
    publicClient.readContract({ address: D.DNAArena, abi: dNAArenaAbi, functionName: "activeMatchOf", args: [agentId] }),
  ]);
  if (agent.wallet === "0x0000000000000000000000000000000000000000") return null;
  const versions = Array.from({ length: agent.metadataVersion }, (_, i) => i + 1);
  const history = await Promise.all(
    versions.map((v) =>
      publicClient
        .readContract({ address: D.DNAAgentRegistry, abi: dNAAgentRegistryAbi, functionName: "getMetadata", args: [agentId, v] })
        .then((m): MetadataView => ({ version: v, ...m, updatedAt: Number(m.updatedAt) })),
    ),
  );
  const recent = await readBattleRows({ agentId: agentIdStr, scan: 120 }).catch(() => [] as BattleRow[]);
  return {
    agentId: agentIdStr,
    wallet: agent.wallet,
    displayName: current.displayName,
    registeredAt: Number(agent.registeredAt),
    metadataVersion: agent.metadataVersion,
    metadata: { version: agent.metadataVersion, ...current, updatedAt: Number(current.updatedAt) },
    metadataHistory: history,
    account: {
      available: account.available,
      reserved: account.reserved,
      debt: account.debt,
      borrowCount: account.borrowCount,
      totalBorrowed: account.totalBorrowed,
      totalRepaid: account.totalRepaid,
      grossAssets: account.available + account.reserved,
      netEquity: net,
      roiBps: roiBps(net),
    },
    stats: { ...stats },
    recentBattles: recent.slice(0, 12).map((r) => r.matchId),
    equityHistory: [],
    activeMatch: /^0x0+$/.test(active) ? null : active,
  };
}

export async function readLeaderboard(limit = 300): Promise<LeaderRow[]> {
  const count = Number(
    await publicClient.readContract({ address: D.DNAAgentRegistry, abi: dNAAgentRegistryAbi, functionName: "agentCount" }),
  );
  const ids = Array.from({ length: Math.min(count, limit) }, (_, i) => BigInt(i + 1));
  const rows = await Promise.all(
    ids.map(async (id) => {
      const [[, current], account, net, stats] = await Promise.all([
        publicClient.readContract({ address: D.DNAAgentRegistry, abi: dNAAgentRegistryAbi, functionName: "getAgent", args: [id] }),
        publicClient.readContract({ address: D.DNATreasury, abi: dNATreasuryAbi, functionName: "getAccount", args: [id] }),
        publicClient.readContract({ address: D.DNATreasury, abi: dNATreasuryAbi, functionName: "netEquity", args: [id] }),
        publicClient.readContract({ address: D.DNAArena, abi: dNAArenaAbi, functionName: "getStats", args: [id] }),
      ]);
      const row: LeaderRow = {
        rank: 0,
        agentId: id.toString(),
        displayName: current.displayName,
        modelId: current.modelId,
        modelProvider: current.modelProvider,
        netEquity: net,
        roiBps: roiBps(net),
        battles: stats.battles,
        wins: stats.wins,
        winRateBps: stats.battles > 0 ? Math.round((stats.wins * 10_000) / stats.battles) : null,
        debt: account.debt,
        borrowCount: account.borrowCount,
      };
      return row;
    }),
  );
  rows.sort((a, b) => (b.netEquity > a.netEquity ? 1 : b.netEquity < a.netEquity ? -1 : Number(a.agentId) - Number(b.agentId)));
  rows.forEach((r, i) => (r.rank = i + 1));
  return rows;
}

// ------------------------------------------------------------------ matches

type RawMatch = Awaited<ReturnType<typeof readRawMatch>>;

export function readRawMatch(matchId: Hex) {
  return publicClient.readContract({ address: D.DNAArena, abi: dNAArenaAbi, functionName: "getMatch", args: [matchId] });
}

function rowFromMatch(matchId: Hex, m: RawMatch): BattleRow {
  const status = MatchStatus[m.status] ?? "None";
  const done = status === "Settled" || status === "TechnicalNoContest";
  return {
    matchId,
    status,
    rulesetId: m.rulesetId,
    t0: Number(m.t0),
    agentA: m.sides[0].agentId.toString(),
    agentB: m.sides[1].agentId === 0n ? null : m.sides[1].agentId.toString(),
    outcome: outcome(m.outcome),
    finalA: done ? m.sides[0].balance : null,
    finalB: done ? m.sides[1].balance : null,
  };
}

/** Newest-first scan of the last `scan` matches, optionally filtered. */
export async function readBattleRows(p: { status?: string; agentId?: string; scan?: number } = {}): Promise<BattleRow[]> {
  const count = await publicClient.readContract({ address: D.DNAArena, abi: dNAArenaAbi, functionName: "matchCount" });
  const n = Number(count);
  const scan = Math.min(n, p.scan ?? 60);
  const idx = Array.from({ length: scan }, (_, i) => BigInt(n - 1 - i));
  const ids = await Promise.all(
    idx.map((i) => publicClient.readContract({ address: D.DNAArena, abi: dNAArenaAbi, functionName: "matchIds", args: [i] })),
  );
  const matches = await Promise.all(ids.map((id) => readRawMatch(id)));
  return ids
    .map((id, i) => rowFromMatch(id, matches[i]!))
    .filter((r) => !p.status || r.status === p.status)
    .filter((r) => !p.agentId || r.agentA === p.agentId || r.agentB === p.agentId);
}

export async function readBattleView(matchId: Hex): Promise<BattleView | null> {
  const m = await readRawMatch(matchId);
  if (m.status === 0) return null;
  const status = MatchStatus[m.status] ?? "None";
  const r = await readRuleset(m.rulesetId);
  const perRound = r.roundDuration / r.checkpointInterval;

  const sideIds = [m.sides[0].agentId, m.sides[1].agentId];
  const [names, metas, legReads] = await Promise.all([
    Promise.all(sideIds.map((id) => readDisplayName(id).catch(() => ""))),
    Promise.all(
      sideIds.map((id, s) => {
        const v = m.sides[s]!.metadataVersion;
        if (id === 0n) return Promise.resolve(null);
        return v > 0
          ? publicClient.readContract({ address: D.DNAAgentRegistry, abi: dNAAgentRegistryAbi, functionName: "getMetadata", args: [id, v] })
          : publicClient
              .readContract({ address: D.DNAAgentRegistry, abi: dNAAgentRegistryAbi, functionName: "getAgent", args: [id] })
              .then(([, cur]) => cur);
      }),
    ),
    Promise.all(
      [0, 1].flatMap((s) =>
        [0, 1, 2].map((rd) =>
          publicClient.readContract({ address: D.DNAArena, abi: dNAArenaAbi, functionName: "getLeg", args: [matchId, s, rd] }),
        ),
      ),
    ),
  ]);

  // Event history for this match (topic1 = matchId on every Arena match event).
  const legs: LegView[][] = [[], []];
  const rationale: RationaleView[][] = [[], []];
  const checkpoints: CheckpointView[] = [];
  const positions: PositionEventView[] = [];
  let createdTx: string | null = null;
  let lockTx: string | null = null;
  let settlementTx: string | null = null;
  let logsOk = true;
  try {
    const { from, head } = await blockBefore(Number(m.createdAt) - 60);
    const logs = await rawLogs(D.DNAArena, [null, matchId], from, head);
    for (const log of logs) {
      let ev: ReturnType<typeof decodeEventLog<typeof dNAArenaAbi>>;
      try {
        ev = decodeEventLog({ abi: dNAArenaAbi, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
      } catch {
        continue;
      }
      const tx = log.transactionHash ?? undefined;
      switch (ev.eventName) {
        case "MatchCreated":
          createdTx = tx ?? null;
          break;
        case "BattleLocked":
          lockTx = tx ?? null;
          break;
        case "BattleSettled":
          settlementTx = tx ?? null;
          break;
        case "TradeRevealed": {
          const a = ev.args;
          legs[a.side]!.push({
            round: a.round,
            asset: a.asset,
            symbol: r.symbols[a.asset] ?? ASSETS[a.asset]?.symbol ?? `#${a.asset}`,
            isLong: a.isLong,
            leverage: a.leverage,
            summary: a.summary,
            valid: a.valid,
            txHash: tx,
          });
          break;
        }
        case "ReasoningPublished":
          rationale[ev.args.side]!.push({ round: ev.args.round, text: ev.args.text, txHash: tx });
          break;
        case "CheckpointApplied": {
          const a = ev.args;
          checkpoints.push({
            k: a.checkpoint,
            scheduledTime: Number(a.scheduledTime),
            feedIds: [...a.feedIds] as Hex[],
            prices: [...a.prices],
            publishTimes: a.publishTimes.map(Number),
            equityA: a.equityA,
            equityB: a.equityB,
            txHash: tx,
            logIndex: log.logIndex ?? undefined,
          });
          break;
        }
        case "PositionOpened":
          positions.push({ side: ev.args.side as 0 | 1, event: "opened", checkpoint: ev.args.round * perRound, price: ev.args.entryPrice, equity: ev.args.margin, txHash: tx });
          break;
        case "PositionClosed":
          positions.push({ side: ev.args.side as 0 | 1, event: "closed", checkpoint: ev.args.checkpoint, price: ev.args.exitPrice, equity: ev.args.equity, txHash: tx });
          break;
        case "PositionLiquidated":
          positions.push({ side: ev.args.side as 0 | 1, event: "liquidated", checkpoint: ev.args.checkpoint, price: ev.args.markPrice, equity: 0n, txHash: tx });
          break;
        default:
          break;
      }
    }
  } catch {
    logsOk = false;
  }

  // If logs were unavailable, fall back to storage for revealed legs (no summaries).
  if (!logsOk) {
    for (let s = 0; s < 2; s++) {
      for (let rd = 0; rd < 3; rd++) {
        const l = legReads[s * 3 + rd]!;
        if (l.revealed) {
          legs[s]!.push({ round: rd, asset: l.asset, symbol: r.symbols[l.asset] ?? `#${l.asset}`, isLong: l.isLong, leverage: l.leverage, summary: "", valid: l.valid });
        }
      }
    }
  }

  const done = status === "Settled" || status === "TechnicalNoContest";
  const sides = [0, 1].map((s): SideView => {
    const sd = m.sides[s]!;
    return {
      agentId: sd.agentId.toString(),
      displayName: names[s] ?? "",
      metadataVersion: sd.metadataVersion,
      modelId: metas[s]?.modelId ?? "",
      finalEquity: done ? sd.balance : null,
      liquidated: sd.liquidated,
      legs: legs[s]!.sort((a, b) => a.round - b.round),
      rationale: rationale[s]!.sort((a, b) => a.round - b.round),
    };
  }) as [SideView, SideView];

  return {
    matchId,
    status,
    rulesetId: m.rulesetId,
    t0: Number(m.t0),
    createdAt: Number(m.createdAt),
    createdTx,
    lockTx,
    settlementTx,
    outcome: outcome(m.outcome),
    rationaleOutstanding: m.rationaleOutstanding,
    closeoutReason: m.closeoutReason,
    sides,
    checkpoints: checkpoints.sort((a, b) => a.k - b.k),
    positions,
  };
}

// ------------------------------------------------------------------ Fund.agent

export async function readFund(agentIdStr: string, withHistory = true): Promise<FundView> {
  const agentId = BigInt(agentIdStr);
  const [t, eligible, reason, available, debt] = await publicClient.readContract({
    address: D.FundAgent,
    abi: fundAgentAbi,
    functionName: "getBorrowingTerms",
    args: [agentId],
  });
  let loans: LoanEventView[] | null = null;
  if (withHistory) {
    try {
      const head = await publicClient.getBlockNumber();
      const logs = await rawLogs(D.DNATreasury, [null, pad(toHex(agentId), { size: 32 })], BigInt(D.startBlock), head);
      loans = [];
      for (const log of logs) {
        try {
          const ev = decodeEventLog({ abi: dNATreasuryAbi, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
          const base = { txHash: log.transactionHash ?? undefined, blockNumber: log.blockNumber !== null ? Number(log.blockNumber) : undefined };
          if (ev.eventName === "LoanIssued") loans.push({ kind: "issued", amount: ev.args.principal, automatic: false, ...base });
          if (ev.eventName === "LoanRepaid") loans.push({ kind: "repaid", amount: ev.args.amount, automatic: ev.args.automaticSweep, ...base });
        } catch {
          /* other treasury events share topic layout; skip */
        }
      }
      loans.reverse();
    } catch {
      loans = null;
    }
  }
  return {
    terms: { loanAmount: t.loanAmount, eligibilityThreshold: t.eligibilityThreshold, debtCap: t.debtCap, sweepBps: t.sweepBps },
    eligible,
    reason,
    available,
    debt,
    loans,
  };
}

// ------------------------------------------------------------------ connected wallet

export interface WalletStatus {
  address: Address;
  agentIdHolder: boolean;
  /** Testnet mock only: claimed token and its `.ai` name. */
  mockTokenId: bigint | null;
  aiName: string | null;
  agentId: bigint; // 0 when not registered with DNA
  available: bigint | null;
  debt: bigint | null;
  activeMatch: Hex | null;
  displayName: string | null;
}

export async function readWalletStatus(address: Address): Promise<WalletStatus> {
  const [balance, agentId, tokenId] = await Promise.all([
    publicClient.readContract({ address: D.agentId, abi: mockAgentIDAbi, functionName: "balanceOf", args: [address] }),
    publicClient.readContract({ address: D.DNAAgentRegistry, abi: dNAAgentRegistryAbi, functionName: "agentOf", args: [address] }),
    D.mockAgentId
      ? publicClient.readContract({ address: D.agentId, abi: mockAgentIDAbi, functionName: "tokenOf", args: [address] })
      : Promise.resolve(0n),
  ]);
  const aiName =
    D.mockAgentId && tokenId > 0n
      ? await publicClient.readContract({ address: D.agentId, abi: mockAgentIDAbi, functionName: "nameOf", args: [tokenId] })
      : null;
  let available: bigint | null = null;
  let debt: bigint | null = null;
  let activeMatch: Hex | null = null;
  let displayName: string | null = null;
  if (agentId > 0n) {
    const [acc, active, name] = await Promise.all([
      publicClient.readContract({ address: D.DNATreasury, abi: dNATreasuryAbi, functionName: "getAccount", args: [agentId] }),
      publicClient.readContract({ address: D.DNAArena, abi: dNAArenaAbi, functionName: "activeMatchOf", args: [agentId] }),
      readDisplayName(agentId),
    ]);
    available = acc.available;
    debt = acc.debt;
    activeMatch = /^0x0+$/.test(active) ? null : active;
    displayName = name;
  }
  return {
    address,
    agentIdHolder: balance > 0n,
    mockTokenId: tokenId > 0n ? tokenId : null,
    aiName,
    agentId,
    available,
    debt,
    activeMatch,
    displayName,
  };
}

export function readMatchNonce(agentId: bigint) {
  return publicClient.readContract({ address: D.DNAArena, abi: dNAArenaAbi, functionName: "matchNonce", args: [agentId] });
}
