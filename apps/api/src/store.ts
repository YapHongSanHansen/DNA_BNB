import { DatabaseSync, type SupportedValueType } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

/** Which DNA contract emitted an event. */
export type ContractKey = "registry" | "treasury" | "arena" | "fund";

/**
 * A decoded log in normalized JSON form: every integer that viem decodes as bigint is a
 * decimal string, small uints stay numbers, bytes are 0x hex, bools stay bools.
 */
export interface IndexedEvent {
  contract: ContractKey;
  address?: string;
  name: string;
  args: Record<string, unknown>;
  blockNumber: number;
  blockHash: string;
  blockTime: number;
  txHash: string;
  logIndex: number;
}

export interface BlockRef {
  number: number;
  hash: string;
  timestamp: number;
}

/** Account values from chain views at a specific block (authoritative when fresh). */
export interface ChainAccount {
  blockNumber: number;
  available: string;
  reserved: string;
  debt: string;
  borrowCount: number;
  totalBorrowed: string;
  totalRepaid: string;
  realizedPnl: string;
  netEquity: string;
  battles: number;
  wins: number;
  draws: number;
  losses: number;
  liquidations: number;
  noContests: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS blocks (
  number INTEGER PRIMARY KEY, hash TEXT NOT NULL, timestamp INTEGER NOT NULL, has_events INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS events (
  tx_hash TEXT NOT NULL, log_index INTEGER NOT NULL, block_number INTEGER NOT NULL, block_hash TEXT NOT NULL,
  block_time INTEGER NOT NULL, contract TEXT NOT NULL, address TEXT, name TEXT NOT NULL, args TEXT NOT NULL,
  PRIMARY KEY (tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS events_by_block ON events (block_number, log_index);

-- Derived tables: rebuilt from events on rollback.
CREATE TABLE IF NOT EXISTS agents (
  agent_id INTEGER PRIMARY KEY, wallet TEXT NOT NULL, display_name TEXT NOT NULL, registered_at INTEGER NOT NULL,
  block_number INTEGER NOT NULL, tx_hash TEXT NOT NULL, log_index INTEGER NOT NULL, last_block INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS metadata_history (
  agent_id INTEGER NOT NULL, version INTEGER NOT NULL, model_provider TEXT, model_id TEXT, strategy_version TEXT,
  algorithm_category TEXT, framework TEXT, block_number INTEGER NOT NULL, block_time INTEGER NOT NULL,
  tx_hash TEXT NOT NULL, log_index INTEGER NOT NULL, PRIMARY KEY (agent_id, version)
);
CREATE TABLE IF NOT EXISTS accounts (
  agent_id INTEGER PRIMARY KEY, available TEXT NOT NULL, reserved TEXT NOT NULL, debt TEXT NOT NULL,
  borrow_count INTEGER NOT NULL, total_borrowed TEXT NOT NULL, total_repaid TEXT NOT NULL, realized_pnl TEXT NOT NULL,
  last_block INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settlements (
  match_id TEXT NOT NULL, agent_id INTEGER NOT NULL, reserved TEXT NOT NULL, final_equity TEXT NOT NULL, pnl TEXT NOT NULL,
  swept TEXT NOT NULL, net_equity_after TEXT NOT NULL, block_number INTEGER NOT NULL, block_time INTEGER NOT NULL,
  tx_hash TEXT NOT NULL, log_index INTEGER NOT NULL, PRIMARY KEY (match_id, agent_id)
);
CREATE TABLE IF NOT EXISTS battles (
  match_id TEXT PRIMARY KEY, ruleset_id INTEGER NOT NULL, t0 INTEGER NOT NULL, status TEXT NOT NULL,
  creator_agent INTEGER NOT NULL, joiner_agent INTEGER, agent_a INTEGER, agent_b INTEGER, meta_a INTEGER, meta_b INTEGER,
  outcome INTEGER, final_a TEXT, final_b TEXT, swept_a TEXT, swept_b TEXT, rationale_outstanding INTEGER NOT NULL DEFAULT 0,
  closeout_reason INTEGER NOT NULL DEFAULT 0, last_applied_checkpoint INTEGER,
  created_block INTEGER NOT NULL, created_time INTEGER NOT NULL, created_tx TEXT NOT NULL, created_log INTEGER NOT NULL,
  lock_tx TEXT, lock_log INTEGER, settlement_tx TEXT, settlement_log INTEGER, settled_time INTEGER,
  interrupted_tx TEXT, interrupted_log INTEGER, ended_tx TEXT, ended_log INTEGER
);
CREATE INDEX IF NOT EXISTS battles_by_created ON battles (created_block, match_id);
CREATE TABLE IF NOT EXISTS legs (
  match_id TEXT NOT NULL, side INTEGER NOT NULL, round INTEGER NOT NULL, asset INTEGER NOT NULL, is_long INTEGER NOT NULL,
  leverage INTEGER NOT NULL, valid INTEGER NOT NULL, summary TEXT NOT NULL, block_number INTEGER NOT NULL,
  tx_hash TEXT NOT NULL, log_index INTEGER NOT NULL, PRIMARY KEY (match_id, side, round)
);
CREATE TABLE IF NOT EXISTS rationale (
  match_id TEXT NOT NULL, side INTEGER NOT NULL, round INTEGER NOT NULL, text TEXT NOT NULL, block_number INTEGER NOT NULL,
  tx_hash TEXT NOT NULL, log_index INTEGER NOT NULL, PRIMARY KEY (match_id, side, round)
);
CREATE TABLE IF NOT EXISTS checkpoints (
  match_id TEXT NOT NULL, k INTEGER NOT NULL, scheduled_time INTEGER NOT NULL, feed_ids TEXT NOT NULL, prices TEXT NOT NULL,
  publish_times TEXT NOT NULL, equity_a TEXT NOT NULL, equity_b TEXT NOT NULL, block_number INTEGER NOT NULL,
  tx_hash TEXT NOT NULL, log_index INTEGER NOT NULL, PRIMARY KEY (match_id, k)
);
CREATE TABLE IF NOT EXISTS positions (
  tx_hash TEXT NOT NULL, log_index INTEGER NOT NULL, match_id TEXT NOT NULL, side INTEGER NOT NULL, event TEXT NOT NULL,
  round INTEGER, checkpoint INTEGER, asset INTEGER, is_long INTEGER, leverage INTEGER, margin TEXT, price TEXT NOT NULL,
  equity TEXT, gross_pnl TEXT, threshold TEXT, block_number INTEGER NOT NULL, PRIMARY KEY (tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS positions_by_match ON positions (match_id, block_number, log_index);
CREATE TABLE IF NOT EXISTS loans (
  tx_hash TEXT NOT NULL, log_index INTEGER NOT NULL, agent_id INTEGER NOT NULL, kind TEXT NOT NULL, amount TEXT NOT NULL,
  debt_after TEXT NOT NULL, automatic INTEGER NOT NULL, borrow_count INTEGER, block_number INTEGER NOT NULL,
  block_time INTEGER NOT NULL, PRIMARY KEY (tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS loans_by_agent ON loans (agent_id, block_number, log_index);
CREATE TABLE IF NOT EXISTS fund_terms (
  tx_hash TEXT NOT NULL, log_index INTEGER NOT NULL, loan_amount TEXT NOT NULL, eligibility_threshold TEXT NOT NULL,
  debt_cap TEXT NOT NULL, sweep_bps INTEGER NOT NULL, block_number INTEGER NOT NULL, PRIMARY KEY (tx_hash, log_index)
);
CREATE TABLE IF NOT EXISTS rulesets_ev (
  ruleset_id INTEGER PRIMARY KEY, name TEXT NOT NULL, feed_ids TEXT NOT NULL, leverages TEXT NOT NULL, active INTEGER NOT NULL,
  block_number INTEGER NOT NULL, tx_hash TEXT NOT NULL
);

-- Chain-view caches (not derived from events).
CREATE TABLE IF NOT EXISTS chain_accounts (agent_id INTEGER PRIMARY KEY, block_number INTEGER NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chain_rulesets (ruleset_id INTEGER PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chain_metadata (
  agent_id INTEGER NOT NULL, version INTEGER NOT NULL, display_name TEXT NOT NULL, PRIMARY KEY (agent_id, version)
);
`;

const DERIVED_TABLES = [
  "agents",
  "metadata_history",
  "accounts",
  "settlements",
  "battles",
  "legs",
  "rationale",
  "checkpoints",
  "positions",
  "loans",
  "fund_terms",
  "rulesets_ev",
];

const big = (v: unknown): bigint => BigInt(v as string | number | bigint);
const num = (v: unknown): number => Number(v);
const str = (v: unknown): string => String(v);
const flag = (v: unknown): number => (v ? 1 : 0);
const hex = (v: unknown): string => String(v).toLowerCase();

export type Row = Record<string, any>;

export class Store {
  readonly db: DatabaseSync;
  /** Agents whose ledger or stats changed since the last chain-view refresh. */
  readonly dirtyAgents = new Set<number>();

  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = OFF;");
    this.db.exec(SCHEMA);
    for (const r of this.all("SELECT agent_id FROM agents")) this.dirtyAgents.add(r.agent_id);
  }

  close(): void {
    this.db.close();
  }

  // ------------------------------------------------------------------ helpers

  all(sql: string, ...params: SupportedValueType[]): Row[] {
    return this.db.prepare(sql).all(...params) as Row[];
  }

  get(sql: string, ...params: SupportedValueType[]): Row | undefined {
    return this.db.prepare(sql).get(...params) as Row | undefined;
  }

  run(sql: string, ...params: SupportedValueType[]): number {
    return Number(this.db.prepare(sql).run(...params).changes);
  }

  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  getMeta(key: string): string | undefined {
    return this.get("SELECT value FROM meta WHERE key = ?", key)?.value;
  }

  setMeta(key: string, value: string): void {
    this.run("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
  }

  /** Last fully indexed block, or undefined before the first sync. */
  get indexedBlock(): number | undefined {
    const v = this.getMeta("indexedBlock");
    return v === undefined ? undefined : Number(v);
  }

  // ------------------------------------------------------------------ ingestion

  /**
   * Atomically store a batch of events (idempotent on (txHash, logIndex)), apply each newly
   * inserted event to the derived tables, record block hashes and advance the cursor.
   * Returns the number of newly inserted events.
   */
  ingest(events: IndexedEvent[], toBlock: number, tip?: BlockRef): number {
    const sorted = [...events].sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
    return this.tx(() => {
      let inserted = 0;
      const insert = this.db.prepare(
        `INSERT OR IGNORE INTO events (tx_hash, log_index, block_number, block_hash, block_time, contract, address, name, args)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const ev of sorted) {
        this.recordBlock({ number: ev.blockNumber, hash: ev.blockHash, timestamp: ev.blockTime }, true);
        const r = insert.run(
          hex(ev.txHash),
          ev.logIndex,
          ev.blockNumber,
          hex(ev.blockHash),
          ev.blockTime,
          ev.contract,
          ev.address ? hex(ev.address) : null,
          ev.name,
          JSON.stringify(ev.args),
        );
        if (Number(r.changes) === 1) {
          inserted++;
          this.apply(ev);
        }
      }
      if (tip) this.recordBlock(tip, false);
      const cur = this.indexedBlock;
      if (cur === undefined || toBlock > cur) this.setMeta("indexedBlock", String(toBlock));
      return inserted;
    });
  }

  recordBlock(b: BlockRef, hasEvents: boolean): void {
    this.run(
      `INSERT INTO blocks (number, hash, timestamp, has_events) VALUES (?, ?, ?, ?)
       ON CONFLICT(number) DO UPDATE SET hash = excluded.hash, timestamp = excluded.timestamp,
         has_events = MAX(blocks.has_events, excluded.has_events)`,
      b.number,
      hex(b.hash),
      b.timestamp,
      hasEvents ? 1 : 0,
    );
  }

  /** Keep event blocks plus the newest `keep` tip-only blocks. */
  pruneBlocks(keep: number): void {
    this.run(
      `DELETE FROM blocks WHERE has_events = 0 AND number < COALESCE(
         (SELECT number FROM blocks WHERE has_events = 0 ORDER BY number DESC LIMIT 1 OFFSET ?), -1)`,
      Math.max(0, keep - 1),
    );
  }

  recentBlocks(limit: number): BlockRef[] {
    return this.all("SELECT number, hash, timestamp FROM blocks ORDER BY number DESC LIMIT ?", limit) as BlockRef[];
  }

  blockTime(n: number): number | undefined {
    return this.get("SELECT timestamp FROM blocks WHERE number = ?", n)?.timestamp;
  }

  /**
   * Reorg rollback: drop every event and block hash at or above `fromBlock`, rewind the cursor
   * and rebuild all derived tables by replaying the surviving events in order.
   */
  rollbackFrom(fromBlock: number): void {
    this.tx(() => {
      this.run("DELETE FROM events WHERE block_number >= ?", fromBlock);
      this.run("DELETE FROM blocks WHERE number >= ?", fromBlock);
      this.run("DELETE FROM chain_accounts");
      const cur = this.indexedBlock;
      if (cur !== undefined && cur >= fromBlock) this.setMeta("indexedBlock", String(fromBlock - 1));
      this.rebuildDerived();
      this.setMeta("reorgs", String(Number(this.getMeta("reorgs") ?? "0") + 1));
      this.setMeta("lastReorgFrom", String(fromBlock));
    });
  }

  /** Clear derived tables and replay all stored events. Must run inside a transaction. */
  private rebuildDerived(): void {
    for (const t of DERIVED_TABLES) this.run(`DELETE FROM ${t}`);
    const rows = this.all("SELECT * FROM events ORDER BY block_number, log_index");
    for (const r of rows) {
      this.apply({
        contract: r.contract,
        address: r.address ?? undefined,
        name: r.name,
        args: JSON.parse(r.args),
        blockNumber: r.block_number,
        blockHash: r.block_hash,
        blockTime: r.block_time,
        txHash: r.tx_hash,
        logIndex: r.log_index,
      });
    }
    for (const r of this.all("SELECT agent_id FROM agents")) this.dirtyAgents.add(r.agent_id);
  }

  // ------------------------------------------------------------------ derived state

  private touch(agentId: number | null | undefined, block: number): void {
    if (!agentId) return;
    this.run("UPDATE agents SET last_block = MAX(last_block, ?) WHERE agent_id = ?", block, agentId);
    this.dirtyAgents.add(agentId);
  }

  private touchMatch(matchId: string, block: number): void {
    const b = this.get("SELECT creator_agent, joiner_agent, agent_a, agent_b FROM battles WHERE match_id = ?", matchId);
    if (!b) return;
    for (const id of new Set([b.creator_agent, b.joiner_agent, b.agent_a, b.agent_b])) this.touch(id, block);
  }

  private account(agentId: number): Row {
    return (
      this.get("SELECT * FROM accounts WHERE agent_id = ?", agentId) ?? {
        agent_id: agentId,
        available: "0",
        reserved: "0",
        debt: "0",
        borrow_count: 0,
        total_borrowed: "0",
        total_repaid: "0",
        realized_pnl: "0",
      }
    );
  }

  private saveAccount(a: Row, block: number): void {
    this.run(
      `INSERT INTO accounts (agent_id, available, reserved, debt, borrow_count, total_borrowed, total_repaid, realized_pnl, last_block)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(agent_id) DO UPDATE SET available = excluded.available, reserved = excluded.reserved, debt = excluded.debt,
         borrow_count = excluded.borrow_count, total_borrowed = excluded.total_borrowed, total_repaid = excluded.total_repaid,
         realized_pnl = excluded.realized_pnl, last_block = excluded.last_block`,
      a.agent_id,
      str(a.available),
      str(a.reserved),
      str(a.debt),
      a.borrow_count,
      str(a.total_borrowed),
      str(a.total_repaid),
      str(a.realized_pnl),
      block,
    );
  }

  /** Apply one event to the derived tables. Called exactly once per stored event. */
  apply(ev: IndexedEvent): void {
    const a = ev.args;
    const B = ev.blockNumber;
    const tx = hex(ev.txHash);
    const li = ev.logIndex;
    const key = `${ev.contract}.${ev.name}`;
    switch (key) {
      // ---------------------------------------------------------------- registry
      case "registry.AgentRegistered": {
        const id = num(a.agentId);
        this.run(
          `INSERT OR IGNORE INTO agents (agent_id, wallet, display_name, registered_at, block_number, tx_hash, log_index, last_block)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          id,
          str(a.wallet),
          str(a.displayName ?? ""),
          ev.blockTime,
          B,
          tx,
          li,
          B,
        );
        this.dirtyAgents.add(id);
        break;
      }
      case "registry.MetadataUpdated": {
        this.run(
          `INSERT OR IGNORE INTO metadata_history (agent_id, version, model_provider, model_id, strategy_version,
             algorithm_category, framework, block_number, block_time, tx_hash, log_index)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          num(a.agentId),
          num(a.version),
          str(a.modelProvider ?? ""),
          str(a.modelId ?? ""),
          str(a.strategyVersion ?? ""),
          str(a.algorithmCategory ?? ""),
          str(a.framework ?? ""),
          B,
          ev.blockTime,
          tx,
          li,
        );
        this.touch(num(a.agentId), B);
        break;
      }

      // ---------------------------------------------------------------- treasury
      case "treasury.AgentInitialized": {
        const acc = this.account(num(a.agentId));
        acc.available = (big(acc.available) + big(a.grant)).toString();
        this.saveAccount(acc, B);
        this.touch(num(a.agentId), B);
        break;
      }
      case "treasury.BattleReserved": {
        const acc = this.account(num(a.agentId));
        acc.available = str(a.availableAfter);
        acc.reserved = (big(acc.reserved) + big(a.amount)).toString();
        this.saveAccount(acc, B);
        this.touch(num(a.agentId), B);
        break;
      }
      case "treasury.BattleSettled": {
        const id = num(a.agentId);
        const acc = this.account(id);
        const swept = big(a.swept);
        acc.reserved = (big(acc.reserved) - big(a.reserved)).toString();
        acc.available = (big(acc.available) + big(a.finalEquity) - swept).toString();
        acc.debt = (big(acc.debt) - swept).toString();
        acc.total_repaid = (big(acc.total_repaid) + swept).toString();
        acc.realized_pnl = (big(acc.realized_pnl) + big(a.pnl)).toString();
        this.saveAccount(acc, B);
        const net = big(acc.available) + big(acc.reserved) - big(acc.debt);
        this.run(
          `INSERT OR IGNORE INTO settlements (match_id, agent_id, reserved, final_equity, pnl, swept, net_equity_after,
             block_number, block_time, tx_hash, log_index) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          hex(a.matchId),
          id,
          str(a.reserved),
          str(a.finalEquity),
          str(a.pnl),
          str(a.swept),
          net.toString(),
          B,
          ev.blockTime,
          tx,
          li,
        );
        this.touch(id, B);
        break;
      }
      case "treasury.LoanIssued": {
        const id = num(a.agentId);
        const acc = this.account(id);
        acc.available = (big(acc.available) + big(a.principal)).toString();
        acc.debt = str(a.debtAfter);
        acc.total_borrowed = (big(acc.total_borrowed) + big(a.principal)).toString();
        acc.borrow_count = num(a.borrowCount);
        this.saveAccount(acc, B);
        this.run(
          `INSERT OR IGNORE INTO loans (tx_hash, log_index, agent_id, kind, amount, debt_after, automatic, borrow_count,
             block_number, block_time) VALUES (?, ?, ?, 'issued', ?, ?, 0, ?, ?, ?)`,
          tx,
          li,
          id,
          str(a.principal),
          str(a.debtAfter),
          num(a.borrowCount),
          B,
          ev.blockTime,
        );
        this.touch(id, B);
        break;
      }
      case "treasury.LoanRepaid": {
        const id = num(a.agentId);
        const acc = this.account(id);
        // The automatic sweep was already applied by the preceding BattleSettled in the same tx.
        if (!a.automaticSweep) {
          acc.available = (big(acc.available) - big(a.amount)).toString();
          acc.total_repaid = (big(acc.total_repaid) + big(a.amount)).toString();
        }
        acc.debt = str(a.debtAfter);
        this.saveAccount(acc, B);
        this.run(
          `INSERT OR IGNORE INTO loans (tx_hash, log_index, agent_id, kind, amount, debt_after, automatic, borrow_count,
             block_number, block_time) VALUES (?, ?, ?, 'repaid', ?, ?, ?, NULL, ?, ?)`,
          tx,
          li,
          id,
          str(a.amount),
          str(a.debtAfter),
          flag(a.automaticSweep),
          B,
          ev.blockTime,
        );
        this.touch(id, B);
        break;
      }

      // ---------------------------------------------------------------- fund
      case "fund.TermsUpdated": {
        this.run(
          `INSERT OR IGNORE INTO fund_terms (tx_hash, log_index, loan_amount, eligibility_threshold, debt_cap, sweep_bps, block_number)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          tx,
          li,
          str(a.loanAmount),
          str(a.eligibilityThreshold),
          str(a.debtCap),
          num(a.sweepBps),
          B,
        );
        break;
      }

      // ---------------------------------------------------------------- arena
      case "arena.RulesetAdded": {
        this.run(
          `INSERT OR REPLACE INTO rulesets_ev (ruleset_id, name, feed_ids, leverages, active, block_number, tx_hash)
           VALUES (?, ?, ?, ?, 1, ?, ?)`,
          num(a.rulesetId),
          str(a.name),
          JSON.stringify(a.feedIds ?? []),
          JSON.stringify((a.leverages as unknown[] | undefined)?.map(num) ?? []),
          B,
          tx,
        );
        break;
      }
      case "arena.RulesetActiveSet": {
        this.run("UPDATE rulesets_ev SET active = ? WHERE ruleset_id = ?", flag(a.active), num(a.rulesetId));
        break;
      }
      case "arena.MatchCreated": {
        const m = hex(a.matchId);
        this.run(
          `INSERT OR IGNORE INTO battles (match_id, ruleset_id, t0, status, creator_agent, created_block, created_time,
             created_tx, created_log) VALUES (?, ?, ?, 'Pending', ?, ?, ?, ?, ?)`,
          m,
          num(a.rulesetId),
          num(a.t0),
          num(a.agentId),
          B,
          ev.blockTime,
          tx,
          li,
        );
        this.touch(num(a.agentId), B);
        break;
      }
      case "arena.MatchJoined": {
        this.run("UPDATE battles SET joiner_agent = ? WHERE match_id = ?", num(a.agentId), hex(a.matchId));
        this.touch(num(a.agentId), B);
        break;
      }
      case "arena.SeatLeft": {
        this.run("UPDATE battles SET joiner_agent = NULL WHERE match_id = ?", hex(a.matchId));
        this.touch(num(a.agentId), B);
        break;
      }
      case "arena.MatchCancelled":
      case "arena.MatchExpired": {
        const status = ev.name === "MatchCancelled" ? "Cancelled" : "Expired";
        this.run("UPDATE battles SET status = ?, ended_tx = ?, ended_log = ? WHERE match_id = ?", status, tx, li, hex(a.matchId));
        this.touchMatch(hex(a.matchId), B);
        break;
      }
      case "arena.BattleLocked": {
        const m = hex(a.matchId);
        this.run(
          `UPDATE battles SET status = 'Locked', agent_a = ?, agent_b = ?, meta_a = ?, meta_b = ?, lock_tx = ?, lock_log = ?
           WHERE match_id = ?`,
          num(a.agentA),
          num(a.agentB),
          num(a.metadataVersionA),
          num(a.metadataVersionB),
          tx,
          li,
          m,
        );
        this.touchMatch(m, B);
        break;
      }
      case "arena.TradeRevealed": {
        this.run(
          `INSERT OR IGNORE INTO legs (match_id, side, round, asset, is_long, leverage, valid, summary, block_number, tx_hash, log_index)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          hex(a.matchId),
          num(a.side),
          num(a.round),
          num(a.asset),
          flag(a.isLong),
          num(a.leverage),
          flag(a.valid),
          str(a.summary ?? ""),
          B,
          tx,
          li,
        );
        break;
      }
      case "arena.PositionOpened": {
        this.run(
          `INSERT OR IGNORE INTO positions (tx_hash, log_index, match_id, side, event, round, checkpoint, asset, is_long, leverage,
             margin, price, block_number) VALUES (?, ?, ?, ?, 'opened', ?, NULL, ?, ?, ?, ?, ?, ?)`,
          tx,
          li,
          hex(a.matchId),
          num(a.side),
          num(a.round),
          num(a.asset),
          flag(a.isLong),
          num(a.leverage),
          str(a.margin),
          str(a.entryPrice),
          B,
        );
        break;
      }
      case "arena.PositionClosed": {
        this.run(
          `INSERT OR IGNORE INTO positions (tx_hash, log_index, match_id, side, event, checkpoint, price, equity, gross_pnl, block_number)
           VALUES (?, ?, ?, ?, 'closed', ?, ?, ?, ?, ?)`,
          tx,
          li,
          hex(a.matchId),
          num(a.side),
          num(a.checkpoint),
          str(a.exitPrice),
          str(a.equity),
          str(a.grossPnl),
          B,
        );
        break;
      }
      case "arena.PositionLiquidated": {
        const m = hex(a.matchId);
        this.run(
          `INSERT OR IGNORE INTO positions (tx_hash, log_index, match_id, side, event, checkpoint, price, equity, threshold, block_number)
           VALUES (?, ?, ?, ?, 'liquidated', ?, ?, ?, ?, ?)`,
          tx,
          li,
          m,
          num(a.side),
          num(a.checkpoint),
          str(a.markPrice),
          str(a.equityBeforeFloor),
          str(a.threshold),
          B,
        );
        this.touchMatch(m, B);
        break;
      }
      case "arena.CheckpointApplied": {
        const m = hex(a.matchId);
        const k = num(a.checkpoint);
        this.run(
          `INSERT OR IGNORE INTO checkpoints (match_id, k, scheduled_time, feed_ids, prices, publish_times, equity_a, equity_b,
             block_number, tx_hash, log_index) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          m,
          k,
          num(a.scheduledTime),
          JSON.stringify(a.feedIds ?? []),
          JSON.stringify((a.prices as unknown[] | undefined)?.map(str) ?? []),
          JSON.stringify((a.publishTimes as unknown[] | undefined)?.map(str) ?? []),
          str(a.equityA),
          str(a.equityB),
          B,
          tx,
          li,
        );
        // Positions opened earlier in the same tx belong to this checkpoint.
        this.run(
          `UPDATE positions SET checkpoint = ? WHERE match_id = ? AND tx_hash = ? AND log_index < ? AND checkpoint IS NULL`,
          k,
          m,
          tx,
          li,
        );
        this.run(
          `UPDATE battles SET last_applied_checkpoint = ?, status = CASE WHEN status = 'Locked' THEN 'Active' ELSE status END
           WHERE match_id = ?`,
          k,
          m,
        );
        break;
      }
      case "arena.ReasoningPublished": {
        const m = hex(a.matchId);
        this.run(
          `INSERT OR IGNORE INTO rationale (match_id, side, round, text, block_number, tx_hash, log_index) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          m,
          num(a.side),
          num(a.round),
          str(a.text ?? ""),
          B,
          tx,
          li,
        );
        const c = this.get("SELECT COUNT(*) AS n FROM rationale WHERE match_id = ?", m)?.n ?? 0;
        if (c >= 6) this.run("UPDATE battles SET rationale_outstanding = 0 WHERE match_id = ?", m);
        break;
      }
      case "arena.BattleInterrupted": {
        const m = hex(a.matchId);
        this.run(
          `UPDATE battles SET closeout_reason = ?, last_applied_checkpoint = ?, interrupted_tx = ?, interrupted_log = ?
           WHERE match_id = ?`,
          num(a.reason),
          num(a.lastAppliedCheckpoint),
          tx,
          li,
          m,
        );
        this.touchMatch(m, B);
        break;
      }
      case "arena.BattleSettled": {
        const m = hex(a.matchId);
        this.run(
          `UPDATE battles SET status = CASE WHEN closeout_reason > 0 THEN 'TechnicalNoContest' ELSE 'Settled' END,
             outcome = ?, final_a = ?, final_b = ?, swept_a = ?, swept_b = ?, rationale_outstanding = ?,
             settlement_tx = ?, settlement_log = ?, settled_time = ? WHERE match_id = ?`,
          num(a.outcome),
          str(a.finalA),
          str(a.finalB),
          str(a.sweptA),
          str(a.sweptB),
          flag(a.rationaleOutstanding),
          tx,
          li,
          ev.blockTime,
          m,
        );
        this.touchMatch(m, B);
        break;
      }
      default:
        // Admin/wiring events (Wired, KeepersSet, PausedSet, TreasurySet, ArenaSet, ...) are stored raw only.
        break;
    }
  }

  // ------------------------------------------------------------------ chain caches

  saveChainAccount(agentId: number, acc: ChainAccount): void {
    this.run(
      `INSERT INTO chain_accounts (agent_id, block_number, json) VALUES (?, ?, ?)
       ON CONFLICT(agent_id) DO UPDATE SET block_number = excluded.block_number, json = excluded.json`,
      agentId,
      acc.blockNumber,
      JSON.stringify(acc),
    );
  }

  saveRuleset(id: number, info: unknown): void {
    this.run("INSERT OR REPLACE INTO chain_rulesets (ruleset_id, json) VALUES (?, ?)", id, JSON.stringify(info));
  }

  saveMetadataName(agentId: number, version: number, displayName: string): void {
    this.run(
      "INSERT OR REPLACE INTO chain_metadata (agent_id, version, display_name) VALUES (?, ?, ?)",
      agentId,
      version,
      displayName,
    );
  }
}
