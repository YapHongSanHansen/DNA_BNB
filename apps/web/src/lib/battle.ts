import type { BattleView, CheckpointView, LegView, PositionEventView, RulesetView } from "./types";

/** Pure derivations for the live battle and results views. */

export const perRound = (r: RulesetView) => r.roundDuration / r.checkpointInterval;
export const totalCps = (r: RulesetView) => 3 * perRound(r) + 1;

export type ClockPhase = "pre" | "round" | "post";

export function clockState(t0: number, r: RulesetView, now: number) {
  const end = t0 + 3 * r.roundDuration;
  if (now < t0) return { phase: "pre" as ClockPhase, round: -1, remaining: t0 - now, progress: 0, end };
  if (now >= end) return { phase: "post" as ClockPhase, round: 3, remaining: 0, progress: 1, end };
  const round = Math.floor((now - t0) / r.roundDuration);
  const roundEnd = t0 + (round + 1) * r.roundDuration;
  return { phase: "round" as ClockPhase, round, remaining: roundEnd - now, progress: (now - t0) / (3 * r.roundDuration), end };
}

export function coverage(b: BattleView, r: RulesetView, now: number) {
  const total = totalCps(r);
  const appliedKs = new Set(b.checkpoints.map((c) => c.k));
  const applied = appliedKs.size;
  const nextK = b.checkpoints.length ? Math.max(...b.checkpoints.map((c) => c.k)) + 1 : 0;
  const live = b.status === "Locked" || b.status === "Active";
  const nextDue = nextK < total ? b.t0 + nextK * r.checkpointInterval : null;
  // Expected latency: price window + a few blocks. Beyond this the checkpoint is "late".
  const tolerance = r.priceWindow + 20;
  const overdueBy = live && nextDue !== null ? now - nextDue : 0;
  const late = live && overdueBy > tolerance;
  // Checkpoints that are due but not applied (for the tick strip).
  const dueCount = live ? Math.min(total, Math.max(0, Math.floor((now - b.t0 - tolerance) / r.checkpointInterval) + 1)) : applied;
  return { total, applied, appliedKs, nextK, nextDue, overdueBy, late, dueCount, tolerance };
}

/** Latest verified price for a feed, with its publish time and checkpoint. */
export function latestPrice(cps: CheckpointView[], feedId: string | undefined) {
  if (!feedId) return null;
  for (let i = cps.length - 1; i >= 0; i--) {
    const c = cps[i]!;
    const j = c.feedIds.findIndex((f) => f.toLowerCase() === feedId.toLowerCase());
    if (j >= 0 && c.prices[j] !== undefined) return { price: c.prices[j]!, publishTime: c.publishTimes[j] ?? c.scheduledTime, k: c.k };
  }
  return null;
}

const order = (e: PositionEventView) => (e.event === "opened" ? 1 : 0);

export function sideEvents(b: BattleView, side: 0 | 1) {
  return b.positions.filter((p) => p.side === side).sort((a, c) => a.checkpoint - c.checkpoint || order(a) - order(c));
}

export interface RoundResult {
  round: number;
  leg?: LegView;
  open?: PositionEventView;
  exit?: PositionEventView;
  start: bigint | null;
  end: bigint | null;
  status: "sealed" | "pending" | "open" | "closed" | "liquidated" | "flat-invalid" | "flat-liquidated" | "flat";
}

export function roundResults(b: BattleView, r: RulesetView, side: 0 | 1): RoundResult[] {
  const per = perRound(r);
  const evs = sideEvents(b, side);
  const legs = b.sides[side].legs;
  let liquidatedBefore = false;
  const out: RoundResult[] = [];
  for (let round = 0; round < 3; round++) {
    const leg = legs.find((l) => l.round === round);
    const open = evs.find((e) => e.event === "opened" && Math.floor(e.checkpoint / per) === round);
    let exit: PositionEventView | undefined;
    if (open) {
      exit = evs.find((e) => e.event !== "opened" && (e.checkpoint > open.checkpoint || (e.checkpoint === open.checkpoint && b.status === "TechnicalNoContest")));
    }
    let status: RoundResult["status"];
    if (!leg) status = "sealed";
    else if (open && exit) status = exit.event === "liquidated" ? "liquidated" : "closed";
    else if (open) status = "open";
    else if (liquidatedBefore) status = "flat-liquidated";
    else if (!leg.valid) status = "flat-invalid";
    else status = b.checkpoints.some((c) => c.k === round * per) ? "flat" : "pending";
    out.push({ round, leg, open, exit, start: open?.equity ?? null, end: exit ? exit.equity : null, status });
    if (exit?.event === "liquidated") liquidatedBefore = true;
  }
  return out;
}

/** Realized battle equity: last closed/liquidated balance, else the allocation once locked. */
export function realizedEquity(b: BattleView, r: RulesetView, side: 0 | 1): bigint | null {
  if (b.sides[side].finalEquity !== null) return b.sides[side].finalEquity;
  const evs = sideEvents(b, side).filter((e) => e.event !== "opened");
  if (evs.length) return evs[evs.length - 1]!.equity;
  return b.status === "Locked" || b.status === "Active" ? r.allocation : null;
}

export function indicativeEquity(b: BattleView, side: 0 | 1): { equity: bigint; k: number; time: number } | null {
  const c = b.checkpoints[b.checkpoints.length - 1];
  if (!c) return null;
  return { equity: side === 0 ? c.equityA : c.equityB, k: c.k, time: c.scheduledTime };
}

export function openPosition(b: BattleView, side: 0 | 1) {
  const evs = sideEvents(b, side);
  const last = evs[evs.length - 1];
  return last && last.event === "opened" ? last : null;
}
