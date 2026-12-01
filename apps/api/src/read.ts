import { ASSETS } from "@dna/sdk";
import type { ChainAccount, Row, Store } from "./store.js";

export const INITIAL_GRANT = 100_000_000_000n; // 100,000 vUSDT, 6 decimals

export interface Source {
  txHash: string;
  logIndex: number;
  blockNumber?: number;
}

export const src = (txHash: string | null | undefined, logIndex: number | null | undefined, blockNumber?: number | null): Source | null =>
  txHash ? { txHash, logIndex: logIndex ?? 0, ...(blockNumber != null ? { blockNumber } : {}) } : null;

export const OUTCOME = ["none", "A", "B", "draw"] as const;
export const outcomeName = (o: number | null | undefined) => OUTCOME[o ?? 0] ?? "none";

/** roiBps = (net - 100,000e6) * 10000 / 100,000e6, truncated toward zero. */
export function roiBps(netEquity: bigint): number {
  return Number(((netEquity - INITIAL_GRANT) * 10_000n) / INITIAL_GRANT);
}

export interface Metadata {
  version: number;
  displayName: string;
  modelProvider: string;
  modelId: string;
  strategyVersion: string;
  algorithmCategory: string;
  framework: string;
  selfReported: true;
  blockNumber: number;
  updatedAt: number;
  txHash: string;
  logIndex: number;
}

export interface AccountView {
  available: string;
  reserved: string;
  debt: string;
  borrowCount: number;
  totalBorrowed: string;
  totalRepaid: string;
  realizedPnl: string;
  grossAssets: string;
  netEquity: string;
  roiBps: number;
  /** "chain": treasury views at `blockNumber`; "events": derived from indexed events. */
  basis: "chain" | "events";
  blockNumber: number | null;
}

export interface StatsView {
  battles: number;
  wins: number;
  draws: number;
  losses: number;
  liquidations: number;
  noContests: number;
  winRateBps: number | null;
  /** Denominator of winRateBps: settled battles, technical no-contests excluded. */
  sampleSize: number;
}

export class ReadModel {
  constructor(readonly store: Store) {}

  get indexedBlock(): number {
    return this.store.indexedBlock ?? 0;
  }

  // ------------------------------------------------------------------ agents

  agentRow(agentId: number): Row | undefined {
    return this.store.get("SELECT * FROM agents WHERE agent_id = ?", agentId);
  }

  metadataHistory(agentId: number): Metadata[] {
    const rows = this.store.all(
      `SELECT m.*, c.display_name AS chain_name FROM metadata_history m
       LEFT JOIN chain_metadata c ON c.agent_id = m.agent_id AND c.version = m.version
       WHERE m.agent_id = ? ORDER BY m.version`,
      agentId,
    );
    const reg = this.agentRow(agentId);
    let lastName = reg?.display_name ?? "";
    return rows.map((r) => {
      lastName = r.chain_name ?? lastName;
      return {
        version: r.version,
        displayName: lastName,
        modelProvider: r.model_provider,
        modelId: r.model_id,
        strategyVersion: r.strategy_version,
        algorithmCategory: r.algorithm_category,
        framework: r.framework,
        selfReported: true as const,
        blockNumber: r.block_number,
        updatedAt: r.block_time,
        txHash: r.tx_hash,
        logIndex: r.log_index,
      };
    });
  }

  metadataAt(agentId: number, version: number | null | undefined): Metadata | undefined {
    const h = this.metadataHistory(agentId);
    if (version == null) return h[h.length - 1];
    return h.find((m) => m.version === version);
  }

  displayName(agentId: number | null | undefined): string | null {
    if (!agentId) return null;
    const cur = this.metadataAt(agentId, null);
    return cur?.displayName || this.agentRow(agentId)?.display_name || null;
  }

  derivedStats(agentId: number): Omit<StatsView, "winRateBps" | "sampleSize"> {
    const r = this.store.get(
      `SELECT
         COALESCE(SUM(status = 'Settled'), 0) AS battles,
         COALESCE(SUM(status = 'Settled' AND ((agent_a = ?1 AND outcome = 1) OR (agent_b = ?1 AND outcome = 2))), 0) AS wins,
         COALESCE(SUM(status = 'Settled' AND outcome = 3), 0) AS draws,
         COALESCE(SUM(status = 'Settled' AND ((agent_a = ?1 AND outcome = 2) OR (agent_b = ?1 AND outcome = 1))), 0) AS losses,
         COALESCE(SUM(status = 'TechnicalNoContest'), 0) AS noContests
       FROM battles WHERE agent_a = ?1 OR agent_b = ?1`,
      agentId,
    )!;
    const liq = this.store.get(
      `SELECT COUNT(*) AS n FROM positions p JOIN battles b ON b.match_id = p.match_id
       WHERE p.event = 'liquidated' AND ((p.side = 0 AND b.agent_a = ?1) OR (p.side = 1 AND b.agent_b = ?1))`,
      agentId,
    )!;
    return {
      battles: Number(r.battles),
      wins: Number(r.wins),
      draws: Number(r.draws),
      losses: Number(r.losses),
      liquidations: Number(liq.n),
      noContests: Number(r.noContests),
    };
  }

  /** Chain-view snapshot when it is at least as new as the agent's last indexed change. */
  freshChain(agentId: number): ChainAccount | undefined {
    const c = this.store.get("SELECT block_number, json FROM chain_accounts WHERE agent_id = ?", agentId);
    if (!c) return undefined;
    const a = this.agentRow(agentId);
    const d = this.store.get("SELECT last_block FROM accounts WHERE agent_id = ?", agentId);
    const last = Math.max(a?.last_block ?? 0, d?.last_block ?? 0);
    return c.block_number >= last ? (JSON.parse(c.json) as ChainAccount) : undefined;
  }

  accountAndStats(agentId: number): { account: AccountView; stats: StatsView } {
    const chain = this.freshChain(agentId);
    let account: AccountView;
    let s: Omit<StatsView, "winRateBps" | "sampleSize">;
    if (chain) {
      const gross = BigInt(chain.available) + BigInt(chain.reserved);
      account = {
        available: chain.available,
        reserved: chain.reserved,
        debt: chain.debt,
        borrowCount: chain.borrowCount,
        totalBorrowed: chain.totalBorrowed,
        totalRepaid: chain.totalRepaid,
        realizedPnl: chain.realizedPnl,
        grossAssets: gross.toString(),
        netEquity: chain.netEquity,
        roiBps: roiBps(BigInt(chain.netEquity)),
        basis: "chain",
        blockNumber: chain.blockNumber,
      };
      s = chain;
    } else {
      const d = this.store.get("SELECT * FROM accounts WHERE agent_id = ?", agentId);
      const available = BigInt(d?.available ?? "0");
      const reserved = BigInt(d?.reserved ?? "0");
      const debt = BigInt(d?.debt ?? "0");
      const net = available + reserved - debt;
      account = {
        available: available.toString(),
        reserved: reserved.toString(),
        debt: debt.toString(),
        borrowCount: d?.borrow_count ?? 0,
        totalBorrowed: d?.total_borrowed ?? "0",
        totalRepaid: d?.total_repaid ?? "0",
        realizedPnl: d?.realized_pnl ?? "0",
        grossAssets: (available + reserved).toString(),
        netEquity: net.toString(),
        roiBps: roiBps(net),
        basis: "events",
        blockNumber: this.store.indexedBlock ?? null,
      };
      s = this.derivedStats(agentId);
    }
    const stats: StatsView = {
      battles: s.battles,
      wins: s.wins,
      draws: s.draws,
      losses: s.losses,
      liquidations: s.liquidations,
      noContests: s.noContests,
      winRateBps: s.battles > 0 ? Math.floor((s.wins * 10_000) / s.battles) : null,
      sampleSize: s.battles,
    };
    return { account, stats };
  }

  agentSummary(row: Row) {
    const id = row.agent_id as number;
    const meta = this.metadataAt(id, null);
    const { account, stats } = this.accountAndStats(id);
    return {
      agentId: String(id),
      wallet: row.wallet,
      displayName: meta?.displayName || row.display_name,
      modelProvider: meta?.modelProvider ?? null,
      modelId: meta?.modelId ?? null,
      strategyVersion: meta?.strategyVersion ?? null,
      metadataVersion: meta?.version ?? 0,
      netEquity: account.netEquity,
      roiBps: account.roiBps,
      debt: account.debt,
      borrowCount: account.borrowCount,
      battles: stats.battles,
      wins: stats.wins,
      draws: stats.draws,
      losses: stats.losses,
      liquidations: stats.liquidations,
      noContests: stats.noContests,
      winRateBps: stats.winRateBps,
      registeredAt: row.registered_at,
      source: src(row.tx_hash, row.log_index, row.block_number),
    };
  }

  agentDetail(agentId: number) {
    const row = this.agentRow(agentId);
    if (!row) return undefined;
    const history = this.metadataHistory(agentId);
    const cur = history[history.length - 1];
    const { account, stats } = this.accountAndStats(agentId);
    const recent = this.store.all(
      `SELECT match_id FROM battles WHERE creator_agent = ?1 OR joiner_agent = ?1 OR agent_a = ?1 OR agent_b = ?1
       ORDER BY created_block DESC, created_log DESC LIMIT 20`,
      agentId,
    );
    const equity = this.store.all(
      "SELECT * FROM settlements WHERE agent_id = ? ORDER BY block_number, log_index",
      agentId,
    );
    return {
      agentId: String(agentId),
      wallet: row.wallet,
      displayName: cur?.displayName || row.display_name,
      registeredAt: row.registered_at,
      metadataVersion: cur?.version ?? 0,
      metadata: cur
        ? {
            modelProvider: cur.modelProvider,
            modelId: cur.modelId,
            strategyVersion: cur.strategyVersion,
            algorithmCategory: cur.algorithmCategory,
            framework: cur.framework,
            selfReported: true,
          }
        : null,
      metadataHistory: history.map((m) => ({
        version: m.version,
        displayName: m.displayName,
        modelProvider: m.modelProvider,
        modelId: m.modelId,
        strategyVersion: m.strategyVersion,
        algorithmCategory: m.algorithmCategory,
        framework: m.framework,
        selfReported: true,
        updatedAt: m.updatedAt,
        blockNumber: m.blockNumber,
        txHash: m.txHash,
        source: src(m.txHash, m.logIndex, m.blockNumber),
      })),
      account,
      stats,
      recentBattles: recent.map((r) => r.match_id),
      equityHistory: [
        { matchId: null, settledAt: row.registered_at, netEquity: INITIAL_GRANT.toString(), source: src(row.tx_hash, row.log_index, row.block_number) },
        ...equity.map((e) => ({
          matchId: e.match_id,
          settledAt: e.block_time,
          netEquity: e.net_equity_after,
          finalEquity: e.final_equity,
          pnl: e.pnl,
          swept: e.swept,
          source: src(e.tx_hash, e.log_index, e.block_number),
        })),
      ],
      source: src(row.tx_hash, row.log_index, row.block_number),
    };
  }

  // ------------------------------------------------------------------ battles

  rulesetInfo(id: number): Record<string, any> | null {
    const c = this.store.get("SELECT json FROM chain_rulesets WHERE ruleset_id = ?", id);
    if (c) return JSON.parse(c.json);
    const e = this.store.get("SELECT * FROM rulesets_ev WHERE ruleset_id = ?", id);
    if (e) return { rulesetId: id, name: e.name, feedIds: JSON.parse(e.feed_ids), leverages: JSON.parse(e.leverages), active: !!e.active };
    return null;
  }

  symbolOf(rulesetId: number, asset: number): string | null {
    const r = this.rulesetInfo(rulesetId);
    const fromRuleset = r?.symbols?.[asset];
    if (fromRuleset) return fromRuleset;
    const feed = r?.feedIds?.[asset]?.toLowerCase();
    const byFeed = feed ? ASSETS.find((a) => a.feedId.toLowerCase() === feed) : undefined;
    return byFeed?.symbol ?? ASSETS.find((a) => a.index === asset)?.symbol ?? null;
  }

  battleSummary(b: Row) {
    const a = b.agent_a ?? b.creator_agent;
    const bb = b.agent_b ?? b.joiner_agent;
    return {
      matchId: b.match_id,
      status: b.status,
      rulesetId: b.ruleset_id,
      t0: b.t0,
      agentA: a ? String(a) : null,
      agentB: bb ? String(bb) : null,
      outcome: outcomeName(b.outcome),
      noContest: b.status === "TechnicalNoContest",
      finalA: b.final_a ?? null,
      finalB: b.final_b ?? null,
      createdAt: b.created_time,
      settledAt: b.settled_time ?? null,
      source: src(b.created_tx, b.created_log, b.created_block),
    };
  }

  battleDetail(matchId: string) {
    const b = this.store.get("SELECT * FROM battles WHERE match_id = ?", matchId.toLowerCase());
    if (!b) return undefined;
    const ruleset = this.rulesetInfo(b.ruleset_id);
    const legs = this.store.all("SELECT * FROM legs WHERE match_id = ? ORDER BY side, round", b.match_id);
    const rationale = this.store.all("SELECT * FROM rationale WHERE match_id = ? ORDER BY side, round", b.match_id);
    const positions = this.store.all("SELECT * FROM positions WHERE match_id = ? ORDER BY block_number, log_index", b.match_id);
    const cps = this.store.all("SELECT * FROM checkpoints WHERE match_id = ? ORDER BY k", b.match_id);
    const agents = [b.agent_a ?? b.creator_agent, b.agent_b ?? b.joiner_agent];
    const metaVersions = [b.meta_a, b.meta_b];
    const finals = [b.final_a, b.final_b];
    const sides = [0, 1].map((side) => {
      const id = agents[side] as number | null;
      const meta = id ? this.metadataAt(id, metaVersions[side] ?? null) : undefined;
      return {
        side,
        agentId: id ? String(id) : null,
        displayName: this.displayName(id),
        metadataVersion: metaVersions[side] ?? null,
        modelProvider: metaVersions[side] != null ? meta?.modelProvider ?? null : null,
        modelId: metaVersions[side] != null ? meta?.modelId ?? null : null,
        strategyVersion: metaVersions[side] != null ? meta?.strategyVersion ?? null : null,
        finalEquity: finals[side] ?? null,
        liquidated: positions.some((p) => p.side === side && p.event === "liquidated"),
        // Only data emitted on-chain (TradeRevealed / ReasoningPublished) is ever exposed here.
        legs: legs
          .filter((l) => l.side === side)
          .map((l) => ({
            round: l.round,
            asset: l.asset,
            symbol: this.symbolOf(b.ruleset_id, l.asset),
            isLong: !!l.is_long,
            leverage: l.leverage,
            summary: l.summary,
            valid: !!l.valid,
            txHash: l.tx_hash,
            logIndex: l.log_index,
            blockNumber: l.block_number,
          })),
        rationale: rationale
          .filter((r) => r.side === side)
          .map((r) => ({ round: r.round, text: r.text, txHash: r.tx_hash, logIndex: r.log_index, blockNumber: r.block_number })),
      };
    });
    const total = ruleset?.totalCheckpoints ?? null;
    return {
      matchId: b.match_id,
      status: b.status,
      rulesetId: b.ruleset_id,
      ruleset,
      t0: b.t0,
      createdAt: b.created_time,
      settledAt: b.settled_time ?? null,
      createdTx: b.created_tx,
      lockTx: b.lock_tx ?? null,
      settlementTx: b.settlement_tx ?? null,
      interruptedTx: b.interrupted_tx ?? null,
      sources: {
        created: src(b.created_tx, b.created_log, b.created_block),
        lock: src(b.lock_tx, b.lock_log),
        settlement: src(b.settlement_tx, b.settlement_log),
        interrupted: src(b.interrupted_tx, b.interrupted_log),
        ended: src(b.ended_tx, b.ended_log),
      },
      outcome: outcomeName(b.outcome),
      noContest: b.status === "TechnicalNoContest",
      rationaleOutstanding: !!b.rationale_outstanding,
      closeoutReason: b.closeout_reason,
      nextCheckpoint: b.last_applied_checkpoint == null ? 0 : b.last_applied_checkpoint + 1,
      totalCheckpoints: total,
      swept: [b.swept_a ?? null, b.swept_b ?? null],
      sides,
      checkpoints: cps.map((c) => ({
        k: c.k,
        scheduledTime: c.scheduled_time,
        feedIds: JSON.parse(c.feed_ids),
        prices: JSON.parse(c.prices),
        publishTimes: JSON.parse(c.publish_times),
        equityA: c.equity_a,
        equityB: c.equity_b,
        txHash: c.tx_hash,
        logIndex: c.log_index,
        blockNumber: c.block_number,
      })),
      positions: positions.map((p) => ({
        side: p.side,
        event: p.event,
        checkpoint: p.checkpoint,
        round: p.round ?? null,
        asset: p.asset ?? null,
        symbol: p.asset != null ? this.symbolOf(b.ruleset_id, p.asset) : null,
        isLong: p.is_long == null ? null : !!p.is_long,
        leverage: p.leverage ?? null,
        margin: p.margin ?? null,
        price: p.price,
        equity: p.equity ?? null,
        grossPnl: p.gross_pnl ?? null,
        threshold: p.threshold ?? null,
        txHash: p.tx_hash,
        logIndex: p.log_index,
        blockNumber: p.block_number,
      })),
    };
  }

  /** Revealed legs keyed by "matchId:side:round" (for memory redaction). */
  revealedLegKeys(matchIds: string[]): Set<string> {
    const out = new Set<string>();
    for (const m of matchIds) {
      for (const l of this.store.all("SELECT side, round FROM legs WHERE match_id = ?", m.toLowerCase())) {
        out.add(`${m.toLowerCase()}:${l.side}:${l.round}`);
      }
    }
    return out;
  }
}
