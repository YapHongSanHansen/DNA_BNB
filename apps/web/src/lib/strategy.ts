import type { Hex } from "viem";
import { commitStrategy, randomSalt, validateStrategy, type CommittedStrategy, type LegPreimage, type StrategyPreimage } from "@dna/sdk";
import { ctx } from "./config";
import type { RulesetView } from "./types";

export interface LegDraft {
  asset: number | null;
  isLong: boolean;
  leverage: number;
  summary: string;
  rationale: string;
}

export const emptyLeg = (leverage: number): LegDraft => ({ asset: null, isLong: true, leverage, summary: "", rationale: "" });

/** Builds the preimage with fresh 32-byte salts per trade and per rationale commitment. */
export function buildCommitted(matchId: Hex, agentId: bigint, rulesetId: number, legs: LegDraft[]): CommittedStrategy {
  const preimage: StrategyPreimage = {
    matchId: matchId.toLowerCase() as Hex,
    agentId,
    rulesetId,
    legs: legs.map(
      (l, i): LegPreimage => ({
        round: i as 0 | 1 | 2,
        asset: l.asset ?? -1,
        isLong: l.isLong,
        leverage: l.leverage,
        summary: l.summary,
        rationale: l.rationale,
        tradeSalt: randomSalt(),
        rationaleSalt: randomSalt(),
      }),
    ) as [LegPreimage, LegPreimage, LegPreimage],
  };
  return commitStrategy(ctx, preimage);
}

export function validate(legs: LegDraft[], r: RulesetView): string[] {
  const placeholder: StrategyPreimage = {
    matchId: `0x${"0".repeat(64)}`,
    agentId: 0n,
    rulesetId: r.id,
    legs: legs.map((l, i) => ({
      round: i as 0 | 1 | 2,
      asset: l.asset ?? -1,
      isLong: l.isLong,
      leverage: l.leverage,
      summary: l.summary,
      rationale: l.rationale,
      tradeSalt: `0x${"1".repeat(64)}`,
      rationaleSalt: `0x${"1".repeat(64)}`,
    })) as StrategyPreimage["legs"],
  };
  const errs = validateStrategy(placeholder, {
    assetCount: r.feedIds.length,
    leverages: r.leverages,
    maxSummaryBytes: r.maxSummaryBytes,
    maxRationaleBytes: r.maxRationaleBytes,
  })
    .filter((e) => !/duplicate asset -1$/.test(e)) // unpicked assets are reported once as "pick an asset"
    .map((e) =>
      e
        .replace(/^leg (\d)/, (_, d) => `Round ${Number(d) + 1}`)
        .replace(/asset -1 not whitelisted/, "pick an asset")
        .replace(/duplicate asset (\d+)/, (_, a) => `${r.symbols[Number(a)] ?? "asset"} is already used in an earlier round`),
    );
  legs.forEach((l, i) => {
    if (!l.summary.trim()) errs.push(`Round ${i + 1}: public summary is empty`);
  });
  return errs;
}

/** The exact EIP-191 message the keeper verifies (docs/INTERFACES.md). */
export function intakeMessage(matchId: Hex, agentId: bigint, strategyCommit: Hex): string {
  return [
    "DNA strategy intake",
    `chain:${ctx.chainId}`,
    `arena:${ctx.arena.toLowerCase()}`,
    `match:${matchId.toLowerCase()}`,
    `agent:${agentId.toString()}`,
    `strategy:${strategyCommit}`,
  ].join("\n");
}

export function preimageJson(p: StrategyPreimage) {
  return {
    matchId: p.matchId,
    agentId: p.agentId.toString(),
    rulesetId: p.rulesetId,
    legs: p.legs.map((l) => ({ ...l })),
  };
}

export function intakeBody(side: 0 | 1, s: CommittedStrategy, signature: Hex) {
  return { agentId: s.preimage.agentId.toString(), side, preimage: preimageJson(s.preimage), signature };
}

// ------------------------------------------------------------------ local recovery copy

export interface SavedStrategy {
  version: 1;
  savedAt: string;
  chainId: number;
  arena: string;
  action: "create" | "join";
  side: 0 | 1;
  matchId: Hex;
  agentId: string;
  rulesetId: number;
  t0?: number;
  txHash?: string;
  intakeStatus?: string;
  tradeCommits: Hex[];
  rationaleCommits: Hex[];
  strategyCommit: Hex;
  preimage: ReturnType<typeof preimageJson>;
}

const PREFIX = "dna.strategy.v1.";
const key = (matchId: string, agentId: string) => `${PREFIX}${ctx.chainId}.${matchId.toLowerCase()}.${agentId}`;

export function toSaved(s: CommittedStrategy, action: "create" | "join", side: 0 | 1, t0?: number): SavedStrategy {
  return {
    version: 1,
    savedAt: new Date().toISOString(),
    chainId: ctx.chainId,
    arena: ctx.arena,
    action,
    side,
    matchId: s.preimage.matchId,
    agentId: s.preimage.agentId.toString(),
    rulesetId: s.preimage.rulesetId,
    t0,
    tradeCommits: s.tradeCommits,
    rationaleCommits: s.rationaleCommits,
    strategyCommit: s.strategyCommit,
    preimage: preimageJson(s.preimage),
  };
}

export function fromSaved(x: SavedStrategy): CommittedStrategy {
  const preimage: StrategyPreimage = {
    matchId: x.preimage.matchId,
    agentId: BigInt(x.preimage.agentId),
    rulesetId: x.preimage.rulesetId,
    legs: x.preimage.legs as StrategyPreimage["legs"],
  };
  return commitStrategy(ctx, preimage);
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function saveLocal(s: SavedStrategy): boolean {
  try {
    safeStorage()?.setItem(key(s.matchId, s.agentId), JSON.stringify(s));
    return Boolean(safeStorage());
  } catch {
    return false;
  }
}

export function updateLocal(matchId: string, agentId: string, patch: Partial<SavedStrategy>) {
  const cur = loadLocal(matchId, agentId);
  if (cur) saveLocal({ ...cur, ...patch });
}

export function loadLocal(matchId: string, agentId: string): SavedStrategy | null {
  try {
    const raw = safeStorage()?.getItem(key(matchId, agentId));
    return raw ? (JSON.parse(raw) as SavedStrategy) : null;
  } catch {
    return null;
  }
}

export function listLocal(): SavedStrategy[] {
  const st = safeStorage();
  if (!st) return [];
  const out: SavedStrategy[] = [];
  try {
    for (let i = 0; i < st.length; i++) {
      const k = st.key(i);
      if (!k?.startsWith(`${PREFIX}${ctx.chainId}.`)) continue;
      try {
        out.push(JSON.parse(st.getItem(k)!) as SavedStrategy);
      } catch {
        /* skip corrupt entry */
      }
    }
  } catch {
    return out;
  }
  return out.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

export function deleteLocal(matchId: string, agentId: string) {
  try {
    safeStorage()?.removeItem(key(matchId, agentId));
  } catch {
    /* ignore */
  }
}

export function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const backupFilename = (s: Pick<SavedStrategy, "matchId" | "agentId">) =>
  `dna-strategy-${s.matchId.slice(0, 10)}-agent${s.agentId}.json`;
