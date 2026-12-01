import type { Hex } from "viem";
import { ASSETS } from "@dna/sdk";
import { API_URL } from "./config";
import { agentIdOrNull, arr, big, bigOrNull, num, outcome, statusName, str, unix } from "./normalize";
import type {
  AgentView,
  BattleRow,
  BattleView,
  FundView,
  IntakeResponse,
  JudgeReport,
  LeaderRow,
  MemoryView,
  MetadataView,
  SideView,
} from "./types";

/** DNA Intelligence API client (docs/INTERFACES.md). Every response is an envelope. */

interface Envelope<T> {
  schemaVersion: string;
  chainId: number;
  indexedBlock: number;
  data: T;
  nextCursor?: string | null;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body?: unknown,
  ) {
    super(message);
  }
}

type Raw = Record<string, unknown>;

async function getJson<T>(path: string, timeoutMs = 6000): Promise<Envelope<T>> {
  let r: Response;
  try {
    r = await fetch(`${API_URL}${path}`, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: "application/json" } });
  } catch (e) {
    const msg = e instanceof Error && e.name === "TimeoutError" ? "API timed out" : "API unreachable";
    throw new ApiError(msg, 0);
  }
  if (!r.ok) throw new ApiError(`API ${r.status}`, r.status);
  const body = (await r.json()) as Envelope<T>;
  if (!body || typeof body !== "object" || !("data" in body)) throw new ApiError("Malformed API response", r.status);
  return body;
}

const qs = (params: Record<string, string | number | undefined>) => {
  const s = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");
  return s ? `?${s}` : "";
};

// ------------------------------------------------------------------ normalisers

function metadata(m: Raw | undefined): MetadataView {
  const x = m ?? {};
  return {
    version: x.version !== undefined ? num(x.version) : undefined,
    displayName: x.displayName !== undefined ? str(x.displayName) : undefined,
    modelProvider: str(x.modelProvider),
    modelId: str(x.modelId),
    strategyVersion: str(x.strategyVersion),
    algorithmCategory: str(x.algorithmCategory),
    framework: str(x.framework),
    updatedAt: x.updatedAt !== undefined ? unix(x.updatedAt) : undefined,
    blockNumber: x.blockNumber !== undefined ? num(x.blockNumber) : undefined,
    txHash: x.txHash ? str(x.txHash) : undefined,
  };
}

export function toBattleRow(b: Raw): BattleRow {
  return {
    matchId: str(b.matchId) as Hex,
    status: statusName(b.status),
    rulesetId: num(b.rulesetId),
    t0: unix(b.t0),
    agentA: agentIdOrNull(b.agentA) ?? "0",
    agentB: agentIdOrNull(b.agentB),
    outcome: outcome(b.outcome),
    finalA: bigOrNull(b.finalA),
    finalB: bigOrNull(b.finalB),
  };
}

function toSide(s: Raw | undefined): SideView {
  const x = s ?? {};
  return {
    agentId: agentIdOrNull(x.agentId) ?? "0",
    displayName: str(x.displayName),
    metadataVersion: num(x.metadataVersion),
    modelId: str(x.modelId),
    finalEquity: bigOrNull(x.finalEquity),
    liquidated: Boolean(x.liquidated),
    legs: arr<Raw>(x.legs).map((l) => {
      const asset = num(l.asset);
      return {
        round: num(l.round),
        asset,
        symbol: str(l.symbol) || ASSETS[asset]?.symbol || `#${asset}`,
        isLong: Boolean(l.isLong),
        leverage: num(l.leverage),
        summary: str(l.summary),
        valid: l.valid === undefined ? true : Boolean(l.valid),
        txHash: l.txHash ? str(l.txHash) : undefined,
      };
    }),
    rationale: arr<Raw>(x.rationale).map((r) => ({ round: num(r.round), text: str(r.text), txHash: r.txHash ? str(r.txHash) : undefined })),
  };
}

export function toBattleView(b: Raw): BattleView {
  const sides = arr<Raw>(b.sides);
  return {
    matchId: str(b.matchId) as Hex,
    status: statusName(b.status),
    rulesetId: num(b.rulesetId),
    t0: unix(b.t0),
    createdAt: b.createdAt !== undefined ? unix(b.createdAt) : undefined,
    createdTx: (b.createdTx as string) ?? null,
    lockTx: (b.lockTx as string) ?? null,
    settlementTx: (b.settlementTx as string) ?? null,
    outcome: outcome(b.outcome),
    rationaleOutstanding: Boolean(b.rationaleOutstanding),
    closeoutReason: num(b.closeoutReason),
    sides: [toSide(sides[0]), toSide(sides[1])],
    checkpoints: arr<Raw>(b.checkpoints)
      .map((c) => ({
        k: num(c.k),
        scheduledTime: unix(c.scheduledTime),
        feedIds: arr<string>(c.feedIds) as Hex[],
        prices: arr(c.prices).map((p) => big(p)),
        publishTimes: arr(c.publishTimes).map((p) => unix(p)),
        equityA: big(c.equityA),
        equityB: big(c.equityB),
        txHash: c.txHash ? str(c.txHash) : undefined,
        logIndex: c.logIndex !== undefined ? num(c.logIndex) : undefined,
      }))
      .sort((a, b) => a.k - b.k),
    positions: arr<Raw>(b.positions).map((p) => ({
      side: (num(p.side) === 1 ? 1 : 0) as 0 | 1,
      event: (["opened", "closed", "liquidated"].includes(str(p.event)) ? str(p.event) : "closed") as "opened" | "closed" | "liquidated",
      checkpoint: num(p.checkpoint),
      price: big(p.price),
      equity: big(p.equity),
      txHash: p.txHash ? str(p.txHash) : undefined,
    })),
  };
}

function toAgentView(a: Raw): AgentView {
  const acc = (a.account ?? {}) as Raw;
  const st = (a.stats ?? {}) as Raw;
  const md = metadata(a.metadata as Raw);
  return {
    agentId: str(a.agentId),
    wallet: str(a.wallet) as `0x${string}`,
    displayName: str(a.displayName) || md.displayName || "",
    registeredAt: a.registeredAt !== undefined ? unix(a.registeredAt) : undefined,
    metadataVersion: num(a.metadataVersion),
    metadata: md,
    metadataHistory: arr<Raw>(a.metadataHistory).map(metadata),
    account: {
      available: big(acc.available),
      reserved: big(acc.reserved),
      debt: big(acc.debt),
      borrowCount: num(acc.borrowCount),
      totalBorrowed: big(acc.totalBorrowed),
      totalRepaid: big(acc.totalRepaid),
      grossAssets: big(acc.grossAssets),
      netEquity: big(acc.netEquity),
      roiBps: num(acc.roiBps),
    },
    stats: {
      battles: num(st.battles),
      wins: num(st.wins),
      draws: num(st.draws),
      losses: num(st.losses),
      liquidations: num(st.liquidations),
      noContests: num(st.noContests),
    },
    recentBattles: arr(a.recentBattles).map((m) => (typeof m === "object" && m ? str((m as Raw).matchId) : str(m))),
    equityHistory: arr<Raw>(a.equityHistory).map((e) => ({ matchId: str(e.matchId), settledAt: unix(e.settledAt), netEquity: big(e.netEquity) })),
    activeMatch: a.activeMatch ? str(a.activeMatch) : null,
  };
}

// ------------------------------------------------------------------ endpoints

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
  indexedBlock: number;
}

export async function apiBattles(p: { status?: string; agentId?: string; cursor?: string; limit?: number } = {}): Promise<Page<BattleRow>> {
  const r = await getJson<Raw[]>(`/v1/battles${qs(p)}`);
  return { items: arr<Raw>(r.data).map(toBattleRow), nextCursor: r.nextCursor ?? null, indexedBlock: r.indexedBlock };
}

export async function apiBattle(matchId: string) {
  const r = await getJson<Raw>(`/v1/battles/${matchId}`);
  return { data: toBattleView(r.data), indexedBlock: r.indexedBlock };
}

export async function apiFeedback(matchId: string): Promise<JudgeReport[]> {
  const r = await getJson<JudgeReport[]>(`/v1/battles/${matchId}/feedback`);
  return arr<JudgeReport>(r.data);
}

export async function apiAgent(agentId: string) {
  const r = await getJson<Raw>(`/v1/agents/${agentId}`);
  return { data: toAgentView(r.data), indexedBlock: r.indexedBlock };
}

export async function apiMemory(agentId: string): Promise<MemoryView> {
  const r = await getJson<Raw>(`/v1/agents/${agentId}/memory`);
  const d = (r.data ?? {}) as Raw;
  return {
    decisions: arr(d.decisions),
    judgeReports: arr(d.judgeReports),
    strategyVersions: arr(d.strategyVersions),
  };
}

export async function apiLeaderboard(p: { model?: string; cursor?: string; limit?: number } = {}): Promise<Page<LeaderRow>> {
  const r = await getJson<Raw[]>(`/v1/leaderboards${qs(p)}`);
  return {
    items: arr<Raw>(r.data).map((x, i) => ({
      rank: num(x.rank, i + 1),
      agentId: str(x.agentId),
      displayName: str(x.displayName),
      modelId: str(x.modelId),
      modelProvider: x.modelProvider ? str(x.modelProvider) : undefined,
      netEquity: big(x.netEquity),
      roiBps: num(x.roiBps),
      battles: num(x.battles),
      wins: x.wins !== undefined ? num(x.wins) : undefined,
      winRateBps: x.winRateBps === null || x.winRateBps === undefined ? null : num(x.winRateBps),
      debt: big(x.debt),
      borrowCount: num(x.borrowCount),
    })),
    nextCursor: r.nextCursor ?? null,
    indexedBlock: r.indexedBlock,
  };
}

export async function apiFund(agentId: string): Promise<{ data: FundView; indexedBlock: number }> {
  const r = await getJson<Raw>(`/v1/fund/${agentId}`);
  const d = (r.data ?? {}) as Raw;
  const t = (d.terms ?? {}) as Raw;
  return {
    data: {
      terms: {
        loanAmount: big(t.loanAmount),
        eligibilityThreshold: big(t.eligibilityThreshold),
        debtCap: big(t.debtCap),
        sweepBps: num(t.sweepBps),
      },
      eligible: Boolean(d.eligible),
      reason: num(d.reason),
      available: big(d.available),
      debt: big(d.debt),
      loans: arr<Raw>(d.loans).map((l) => ({
        kind: str(l.kind) === "repaid" ? "repaid" : "issued",
        amount: big(l.amount),
        automatic: Boolean(l.automatic),
        txHash: l.txHash ? str(l.txHash) : undefined,
        blockNumber: l.blockNumber !== undefined ? num(l.blockNumber) : undefined,
      })),
    },
    indexedBlock: r.indexedBlock,
  };
}

/** Keeper intake through the API proxy. Returns the keeper's verdict for any HTTP status. */
export async function postStrategy(matchId: string, body: unknown): Promise<{ httpStatus: number; body: IntakeResponse }> {
  let r: Response;
  try {
    r = await fetch(`${API_URL}/v1/battles/${matchId}/strategies`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new ApiError("Could not reach the DNA API to submit the strategy", 0);
  }
  let parsed: IntakeResponse;
  try {
    parsed = (await r.json()) as IntakeResponse;
  } catch {
    parsed = { status: r.ok ? "ready" : "error", errors: [`HTTP ${r.status}`] };
  }
  return { httpStatus: r.status, body: parsed };
}
