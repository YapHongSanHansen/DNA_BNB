import type { Address, Hex } from "viem";
import type { MatchStatusName } from "@dna/sdk";

/**
 * Internal view models. API responses (decimal strings) and direct chain reads (bigints)
 * are both normalised into these shapes, so pages render one model regardless of source.
 * Amounts are 6-dp vUSDT bigints, prices 8-dp bigints, times unix seconds.
 */

export type Source = "api" | "chain";

export interface Loaded<T> {
  data: T;
  source: Source;
  indexedBlock?: number;
  /** Why the API was not used, when source is "chain". */
  apiError?: string;
}

export interface RulesetView {
  id: number;
  name: string;
  roundDuration: number;
  checkpointInterval: number;
  gracePeriod: number;
  minLeadTime: number;
  maxLeadTime: number;
  priceWindow: number;
  feeBps: number;
  mmBps: number;
  maxConfBps: number;
  maxSummaryBytes: number;
  maxRationaleBytes: number;
  allocation: bigint;
  active: boolean;
  isMockPricing: boolean;
  feedIds: Hex[];
  symbols: string[];
  leverages: number[];
}

export interface MetadataView {
  version?: number;
  displayName?: string;
  modelProvider: string;
  modelId: string;
  strategyVersion: string;
  algorithmCategory: string;
  framework: string;
  updatedAt?: number;
  blockNumber?: number;
  txHash?: string;
}

export interface AccountView {
  available: bigint;
  reserved: bigint;
  debt: bigint;
  borrowCount: number;
  totalBorrowed: bigint;
  totalRepaid: bigint;
  grossAssets: bigint;
  netEquity: bigint;
  roiBps: number;
}

export interface StatsView {
  battles: number; // settled battles counted for win rate (no-contests excluded)
  wins: number;
  draws: number;
  losses: number;
  liquidations: number;
  noContests: number;
}

export interface EquityPoint {
  matchId: string;
  settledAt: number;
  netEquity: bigint;
}

export interface AgentView {
  agentId: string;
  wallet: Address;
  displayName: string;
  registeredAt?: number;
  metadataVersion: number;
  metadata: MetadataView;
  metadataHistory: MetadataView[];
  account: AccountView;
  stats: StatsView;
  recentBattles: string[];
  equityHistory: EquityPoint[];
  activeMatch?: string | null;
}

export interface LeaderRow {
  rank: number;
  agentId: string;
  displayName: string;
  modelId: string;
  modelProvider?: string;
  netEquity: bigint;
  roiBps: number;
  battles: number;
  wins?: number;
  winRateBps: number | null;
  debt: bigint;
  borrowCount: number;
}

export type OutcomeView = "none" | "A" | "B" | "draw";

export interface BattleRow {
  matchId: Hex;
  status: MatchStatusName;
  rulesetId: number;
  t0: number;
  agentA: string;
  agentB: string | null;
  outcome: OutcomeView;
  finalA: bigint | null;
  finalB: bigint | null;
}

export interface LegView {
  round: number;
  asset: number;
  symbol: string;
  isLong: boolean;
  leverage: number;
  summary: string;
  valid: boolean;
  txHash?: string;
}

export interface RationaleView {
  round: number;
  text: string;
  txHash?: string;
}

export interface SideView {
  agentId: string;
  displayName: string;
  metadataVersion: number;
  modelId: string;
  finalEquity: bigint | null;
  liquidated: boolean;
  legs: LegView[];
  rationale: RationaleView[];
}

export interface CheckpointView {
  k: number;
  scheduledTime: number;
  feedIds: Hex[];
  prices: bigint[];
  publishTimes: number[];
  equityA: bigint;
  equityB: bigint;
  txHash?: string;
  logIndex?: number;
}

export interface PositionEventView {
  side: 0 | 1;
  event: "opened" | "closed" | "liquidated";
  checkpoint: number;
  price: bigint;
  equity: bigint;
  txHash?: string;
}

export interface BattleView {
  matchId: Hex;
  status: MatchStatusName;
  rulesetId: number;
  t0: number;
  createdAt?: number;
  createdTx?: string | null;
  lockTx?: string | null;
  settlementTx?: string | null;
  outcome: OutcomeView;
  rationaleOutstanding: boolean;
  closeoutReason: number;
  sides: [SideView, SideView];
  checkpoints: CheckpointView[];
  positions: PositionEventView[];
}

export interface JudgeRound {
  round: number;
  asset: string;
  direction: string;
  leverage: number;
  returnPct: number;
  observations?: string[];
  risks?: string[];
}

/** Judge.ai output (docs/INTERFACES.md) — passed through from the API as-is. */
export interface JudgeReport {
  judgeVersion: string;
  status: "complete" | "heuristic" | "incomplete" | string;
  model: string;
  generatedAt: string;
  matchId: string;
  side: number;
  agentId: string;
  metadataVersion?: number;
  modelId?: string;
  strategyVersion?: string;
  outcome?: string;
  finalEquity?: string;
  dataGaps?: string[];
  evidence?: { kind: string; txHash?: string; logIndex?: number; note?: string }[];
  rounds?: JudgeRound[];
  summary?: string;
  proposedChange?: string;
  measurableFollowUp?: { metric: string; baseline: string; target: string; sampleSize?: number };
}

export interface StrategyVersionView {
  version: string;
  createdAt?: string;
  hypothesis?: string;
  basedOnReports?: string[];
  params?: Record<string, unknown>;
}

export interface MemoryView {
  decisions: { matchId: string; version?: string; legs?: { round: number; asset: number; isLong: boolean; leverage: number; summary?: string }[] }[];
  judgeReports: JudgeReport[];
  strategyVersions: StrategyVersionView[];
}

export interface FundTermsView {
  loanAmount: bigint;
  eligibilityThreshold: bigint;
  debtCap: bigint;
  sweepBps: number;
}

export interface LoanEventView {
  kind: "issued" | "repaid";
  amount: bigint;
  automatic: boolean;
  txHash?: string;
  blockNumber?: number;
}

export interface FundView {
  terms: FundTermsView;
  eligible: boolean;
  reason: number;
  available: bigint;
  debt: bigint;
  loans: LoanEventView[] | null; // null when history is unavailable
}

export interface IntakeResponse {
  status: "ready" | "invalid" | "conflict" | "backup_unavailable" | string;
  errors?: string[];
  receipts?: { primary?: string; backup?: string };
  strategyCommit?: string;
}
