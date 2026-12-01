import type { ChainSource, ChainViews } from "./chain.js";
import { isRangeError } from "./chain.js";
import type { Store } from "./store.js";

export interface IndexerOptions {
  startBlock: number;
  confirmations: number;
  maxChunk: number;
  reorgWindow: number;
  intervalMs: number;
  log?: (msg: string) => void;
}

export interface IndexerStatus {
  running: boolean;
  syncing: boolean;
  headBlock: number | null;
  targetBlock: number | null;
  lastSyncAt: string | null;
  lastError: string | null;
  consecutiveErrors: number;
  chunkSize: number;
  rangeErrors: number;
  reorgs: number;
  lastReorgFrom: number | null;
  ledgerMismatches: number;
  chainViewsAt: number | null;
}

/**
 * Pulls DNA logs from `startBlock` to `head - confirmations` in adaptive chunks, stores them
 * idempotently, detects reorgs against stored block hashes and refreshes chain-view account
 * snapshots for touched agents at the indexed block.
 */
export class Indexer {
  readonly status: IndexerStatus;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private readonly log: (msg: string) => void;

  constructor(
    readonly store: Store,
    readonly chain: ChainSource,
    readonly opts: IndexerOptions,
    readonly views?: ChainViews,
  ) {
    this.log = opts.log ?? ((m) => console.log(`[indexer] ${m}`));
    this.status = {
      running: false,
      syncing: false,
      headBlock: null,
      targetBlock: null,
      lastSyncAt: null,
      lastError: null,
      consecutiveErrors: 0,
      chunkSize: opts.maxChunk,
      rangeErrors: 0,
      reorgs: Number(store.getMeta("reorgs") ?? "0"),
      lastReorgFrom: store.getMeta("lastReorgFrom") ? Number(store.getMeta("lastReorgFrom")) : null,
      ledgerMismatches: 0,
      chainViewsAt: null,
    };
  }

  /** Next block to fetch. */
  private nextBlock(): number {
    const cur = this.store.indexedBlock;
    return cur === undefined ? this.opts.startBlock : cur + 1;
  }

  /**
   * Compare stored block hashes with the chain. On mismatch walk back to the newest block
   * that still matches and roll back everything above it. Returns the rollback block or null.
   */
  async checkReorg(): Promise<number | null> {
    const recent = this.store.recentBlocks(this.opts.reorgWindow);
    if (recent.length === 0) return null;
    const latest = await this.chain.getBlock(recent[0].number);
    if (latest.hash.toLowerCase() === recent[0].hash.toLowerCase()) return null;
    let rollbackFrom = recent[recent.length - 1].number; // worst case: oldest checked block
    for (let i = 1; i < recent.length; i++) {
      const b = await this.chain.getBlock(recent[i].number);
      if (b.hash.toLowerCase() === recent[i].hash.toLowerCase()) {
        rollbackFrom = recent[i].number + 1;
        break;
      }
    }
    this.log(`reorg detected at block ${recent[0].number}; rolling back from ${rollbackFrom}`);
    this.store.rollbackFrom(rollbackFrom);
    this.status.reorgs = Number(this.store.getMeta("reorgs") ?? "0");
    this.status.lastReorgFrom = rollbackFrom;
    return rollbackFrom;
  }

  /** One sync pass: reorg check, then index up to head - confirmations. Returns blocks indexed. */
  async syncOnce(): Promise<number> {
    this.status.syncing = true;
    try {
      await this.checkReorg();
      const head = await this.chain.getHead();
      this.status.headBlock = head;
      const target = head - this.opts.confirmations;
      this.status.targetBlock = target;
      let from = this.nextBlock();
      let indexed = 0;
      while (from <= target && !this.stopped) {
        const to = Math.min(target, from + this.status.chunkSize - 1);
        let events;
        try {
          events = await this.chain.getLogs(from, to);
        } catch (e) {
          if (isRangeError(e) && this.status.chunkSize > 1) {
            this.status.rangeErrors++;
            this.status.chunkSize = Math.max(1, Math.floor(this.status.chunkSize / 2));
            this.log(`getLogs ${from}-${to} rejected (${short(e)}); chunk -> ${this.status.chunkSize}`);
            continue;
          }
          throw e;
        }
        // Record the chunk's last block hash so later reorgs at the tip are detectable.
        const tip = await this.chain.getBlock(to);
        const inserted = this.store.ingest(events, to, tip);
        indexed += to - from + 1;
        if (inserted > 0) this.log(`blocks ${from}-${to}: ${inserted} new events`);
        from = to + 1;
        // Grow back toward the maximum after successful pages.
        if (this.status.chunkSize < this.opts.maxChunk) {
          this.status.chunkSize = Math.min(this.opts.maxChunk, this.status.chunkSize * 2);
        }
      }
      this.store.pruneBlocks(this.opts.reorgWindow);
      await this.refreshViews();
      this.status.lastSyncAt = new Date().toISOString();
      this.status.lastError = null;
      this.status.consecutiveErrors = 0;
      return indexed;
    } catch (e) {
      this.status.lastError = short(e);
      this.status.consecutiveErrors++;
      throw e;
    } finally {
      this.status.syncing = false;
    }
  }

  /**
   * Snapshot getAccount/netEquity/getStats at the indexed block for agents touched since the
   * last refresh, and fill metadata display names. Failures leave agents dirty for next time.
   */
  async refreshViews(): Promise<void> {
    const at = this.store.indexedBlock;
    if (!this.views || at === undefined) return;
    try {
      // Rulesets referenced by battles (immutable; fetched once).
      const rids = this.store.all(
        "SELECT DISTINCT ruleset_id AS id FROM battles WHERE ruleset_id NOT IN (SELECT ruleset_id FROM chain_rulesets)",
      );
      for (const r of rids) {
        const info = await this.views.ruleset(r.id);
        if (info.checkpointInterval > 0) this.store.saveRuleset(r.id, info);
      }
      // Display names per metadata version (MetadataUpdated does not carry displayName).
      const missing = this.store.all(
        `SELECT m.agent_id AS agentId, m.version AS version FROM metadata_history m
         LEFT JOIN chain_metadata c ON c.agent_id = m.agent_id AND c.version = m.version WHERE c.agent_id IS NULL LIMIT 200`,
      ) as { agentId: number; version: number }[];
      if (missing.length) {
        const names = await this.views.metadataNames(missing, at);
        for (const p of missing) {
          const n = names.get(`${p.agentId}:${p.version}`);
          if (n !== undefined) this.store.saveMetadataName(p.agentId, p.version, n);
        }
      }
      const ids = [...this.store.dirtyAgents];
      for (let i = 0; i < ids.length; i += 50) {
        const batch = ids.slice(i, i + 50);
        const accs = await this.views.accounts(batch, at);
        for (const id of batch) {
          const acc = accs.get(id);
          if (!acc) continue;
          this.store.saveChainAccount(id, acc);
          this.store.dirtyAgents.delete(id);
          this.compareLedger(id, acc);
        }
      }
      this.status.chainViewsAt = at;
    } catch (e) {
      this.log(`chain view refresh failed (${short(e)}); using event-derived values`);
    }
  }

  /** Cross-check the event-derived ledger against the chain view; mismatches are logged. */
  private compareLedger(agentId: number, acc: { available: string; reserved: string; debt: string; borrowCount: number }): void {
    const d = this.store.get("SELECT * FROM accounts WHERE agent_id = ?", agentId);
    if (!d) return;
    if (d.available !== acc.available || d.reserved !== acc.reserved || d.debt !== acc.debt || d.borrow_count !== acc.borrowCount) {
      this.status.ledgerMismatches++;
      this.log(
        `ledger mismatch for agent ${agentId}: events=${d.available}/${d.reserved}/${d.debt}/${d.borrow_count} ` +
          `chain=${acc.available}/${acc.reserved}/${acc.debt}/${acc.borrowCount}`,
      );
    }
  }

  start(): void {
    if (this.status.running) return;
    this.status.running = true;
    this.stopped = false;
    const loop = async () => {
      if (this.stopped) return;
      try {
        await this.syncOnce();
      } catch (e) {
        this.log(`sync error: ${short(e)}`);
      }
      if (!this.stopped) {
        const backoff = Math.min(60_000, this.opts.intervalMs * 2 ** Math.min(4, this.status.consecutiveErrors));
        this.timer = setTimeout(loop, backoff);
      }
    };
    void loop();
  }

  stop(): void {
    this.stopped = true;
    this.status.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

function short(e: unknown): string {
  const m = (e as any)?.shortMessage ?? (e as any)?.message ?? String(e);
  return String(m).split("\n")[0].slice(0, 300);
}
