/**
 * Battle clock. Each tick re-reads on-chain state (the chain is the source of truth, so the
 * loop is idempotent and tolerates another keeper having acted first), then:
 *  - Pending:        primary locks once it holds both sides' bundles + both keepers' receipts.
 *  - Locked/Active:  applies every due checkpoint (batched, with due leg reveals) via advance,
 *                    then settles with both sides' rationale after the last checkpoint.
 *  - Past deadline:  technical closeout via finalizeExpired.
 * The backup runs the same loop but only acts once an action is BACKUP_DELAY_SECONDS overdue.
 */
import type { Hex } from "viem";
import { commitStrategy, MatchStatus, toLegInput, toRationaleInputs, type CommittedStrategy } from "@dna/sdk";
import { preimageFromJson } from "./bundle.js";
import type { Chain, OnchainMatch, RulesetInfo } from "./chain.js";
import type { KeeperConfig } from "./config.js";
import { describeError, type Logger } from "./log.js";
import type { PriceFeed } from "./prices.js";
import type { BundleStore, StoredRecord } from "./store.js";

const TERMINAL = new Set(["Settled", "TechnicalNoContest", "Cancelled", "Expired"]);

export interface MatchState {
  status?: string;
  lastTx: Hex | null;
  lastError: string | null;
  actions: { action: string; tx: Hex; checkpoints?: number[] }[];
}

export class Scheduler {
  private known = 0;
  private readonly tracked = new Set<Hex>();
  readonly state = new Map<Hex, MatchState>();
  private readonly committed = new Map<Hex, [CommittedStrategy, CommittedStrategy]>();
  private running = false;
  private timer?: NodeJS.Timeout;
  private current?: Promise<void>;

  constructor(
    private readonly cfg: KeeperConfig,
    private readonly chain: Chain,
    private readonly store: BundleStore,
    private readonly prices: PriceFeed,
    private readonly log: Logger,
  ) {}

  start() {
    if (this.running) return;
    this.running = true;
    const loop = async () => {
      if (!this.running) return;
      this.current = this.tick().catch((e) => this.log("warn", "tick failed", { error: describeError(e) }));
      await this.current;
      if (this.running) this.timer = setTimeout(loop, this.cfg.tickMs);
    };
    void loop();
  }

  async stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    await this.current;
  }

  /** Make sure a match is watched even before its creation event is discovered. */
  track(matchId: Hex) {
    this.tracked.add(matchId.toLowerCase() as Hex);
  }

  stateOf(matchId: Hex): MatchState {
    const id = matchId.toLowerCase() as Hex;
    let s = this.state.get(id);
    if (!s) this.state.set(id, (s = { lastTx: null, lastError: null, actions: [] }));
    return s;
  }

  async tick() {
    await this.discover();
    const now = await this.chain.now();
    for (const id of [...this.tracked]) {
      if (!this.running) return;
      try {
        await this.handle(id, now);
      } catch (e) {
        this.fail(id, "tick", e);
      }
    }
  }

  private async discover() {
    const count = await this.chain.matchCount();
    for (let i = this.known; i < count; i++) {
      const id = (await this.chain.matchIdAt(i)).toLowerCase() as Hex;
      this.tracked.add(id);
      this.known = i + 1;
    }
    for (const id of this.store.matchIds()) {
      if (!TERMINAL.has(this.state.get(id)?.status ?? "")) this.tracked.add(id);
    }
  }

  private fail(id: Hex, action: string, e: unknown) {
    const s = this.stateOf(id);
    const msg = `${action}: ${describeError(e)}`;
    if (s.lastError !== msg) this.log("warn", "action failed", { matchId: id, action, error: msg });
    s.lastError = msg;
  }

  private ok(id: Hex, action: string, tx: Hex, checkpoints?: number[]) {
    const s = this.stateOf(id);
    s.lastTx = tx;
    s.lastError = null;
    s.actions.push({ action, tx, checkpoints });
    this.log("info", action, { matchId: id, tx, checkpoints });
  }

  /** Both sides' committed strategies, only if they still match the on-chain seats. */
  private strategies(id: Hex, m: OnchainMatch): [CommittedStrategy, CommittedStrategy] | undefined {
    const pair = this.store.pair(id);
    if (!pair || !pair.every((r, s) => recordMatchesSeat(r, m, s))) return undefined;
    let c = this.committed.get(id);
    if (!c) {
      c = pair.map((r) => commitStrategy(this.chain.ctx, preimageFromJson(r.bundle.preimage))) as [CommittedStrategy, CommittedStrategy];
      this.committed.set(id, c);
    }
    return c;
  }

  private async handle(id: Hex, now: number) {
    const m = await this.chain.getMatch(id);
    const status = MatchStatus[m.status] ?? "Unknown";
    const st = this.stateOf(id);
    st.status = status;
    if (TERMINAL.has(status) || status === "None") {
      this.tracked.delete(id);
      return;
    }
    const t0 = Number(m.t0);
    if (status === "Pending") {
      if (now >= t0) this.tracked.delete(id); // can no longer lock
      else if (this.cfg.role === "primary") await this.tryLock(id, m);
      return;
    }

    // Locked or Active.
    const rs = await this.chain.ruleset(m.rulesetId);
    const late = this.cfg.role === "backup" ? this.cfg.backupDelaySeconds : 0;
    const deadline = t0 + 3 * rs.roundDuration + rs.gracePeriod;
    const strategies = this.strategies(id, m);
    const tk = (k: number) => t0 + k * rs.checkpointInterval;

    if (m.nextCheckpoint > rs.lastK) {
      // All checkpoints applied: settle with both sides' rationale.
      if (strategies && now >= tk(rs.lastK) + this.cfg.priceDelaySeconds + late) {
        const rationale = [...toRationaleInputs(0, strategies[0]), ...toRationaleInputs(1, strategies[1])];
        if (await this.run(id, "settle", () => this.chain.send("settle", [id, rationale]))) return;
      }
      // Past the grace period: settle the financial outcome, flagging rationale outstanding.
      if (now > deadline + late) await this.run(id, "finalizeExpired", () => this.chain.send("finalizeExpired", [id]));
      return;
    }
    // Technical closeout: trading could not complete within the grace period.
    if (now > deadline + late) {
      await this.run(id, "finalizeExpired", () => this.chain.send("finalizeExpired", [id]));
      return;
    }
    if (!strategies) return;
    await this.advance(id, m, rs, strategies, now, late);
  }

  private async run(id: Hex, action: string, fn: () => Promise<Hex>, checkpoints?: number[]): Promise<boolean> {
    try {
      this.ok(id, action, await fn(), checkpoints);
      return true;
    } catch (e) {
      this.fail(id, action, e);
      return false;
    }
  }

  private async tryLock(id: Hex, m: OnchainMatch) {
    if (m.sides[1].agentId === 0n) return;
    const pair = this.store.pair(id);
    if (!pair) return;
    if (!pair.every((r, s) => recordMatchesSeat(r, m, s) && r.receipts.primary && r.receipts.backup)) return;
    const sigs = [pair[0].receipts.primary!, pair[0].receipts.backup!, pair[1].receipts.primary!, pair[1].receipts.backup!] as const;
    await this.run(id, "lockMatch", () => this.chain.send("lockMatch", [id, sigs]));
  }

  /** Feeds that may be needed at checkpoint k: outgoing positions plus incoming legs (a superset is harmless). */
  private feedsFor(k: number, rs: RulesetInfo, c: [CommittedStrategy, CommittedStrategy]): Hex[] {
    const out = new Set<Hex>();
    const add = (round: number) => {
      for (const s of c) {
        const a = s.preimage.legs[round]!.asset;
        if (a < rs.feedIds.length) out.add(rs.feedIds[a]!);
      }
    };
    if (k > 0) add(Math.floor((k - 1) / rs.perRound));
    if (k % rs.perRound === 0 && k < rs.lastK) add(k / rs.perRound);
    return [...out];
  }

  private async advance(id: Hex, m: OnchainMatch, rs: RulesetInfo, c: [CommittedStrategy, CommittedStrategy], now: number, late: number) {
    const t0 = Number(m.t0);
    const tk = (k: number) => t0 + k * rs.checkpointInterval;
    const wall = Math.floor(Date.now() / 1000);
    const delay = this.cfg.priceDelaySeconds;
    const k0 = m.nextCheckpoint;
    if (now < tk(k0) + delay + late) return;
    if (this.prices.needsWallClock && wall < tk(k0) + delay) return;

    const ks: number[] = [];
    const updates: Hex[][] = [];
    for (let k = k0; k <= rs.lastK && ks.length < this.cfg.maxCheckpointsPerTx; k++) {
      if (now < tk(k) + delay || (this.prices.needsWallClock && wall < tk(k) + delay)) break;
      try {
        updates.push(await this.prices.updatesAt(this.feedsFor(k, rs, c), tk(k)));
        ks.push(k);
      } catch (e) {
        if (!ks.length) return this.fail(id, `prices@${k}`, e);
        break; // submit what we have; the rest is retried next tick
      }
    }
    if (!ks.length) return;

    const legs: ReturnType<typeof toLegInput>[] = [];
    for (const k of ks) {
      if (k % rs.perRound !== 0 || k >= rs.lastK) continue;
      const round = (k / rs.perRound) as 0 | 1 | 2;
      for (const side of [0, 1] as const) {
        const leg = await this.chain.getLeg(id, side, round);
        if (!leg.revealed) legs.push(toLegInput(side, c[side], round));
      }
    }
    let value = 0n;
    for (const u of updates) if (u.length) value += await this.chain.quoteFee(u);
    await this.run(id, "advance", () => this.chain.send("advance", [id, legs, updates], value), ks);
  }
}

function recordMatchesSeat(r: StoredRecord, m: OnchainMatch, side: number): boolean {
  const seat = m.sides[side]!;
  return (
    r.agentId === seat.agentId.toString() &&
    r.tradeCommits.every((c, i) => c.toLowerCase() === seat.tradeCommits[i]!.toLowerCase())
  );
}
