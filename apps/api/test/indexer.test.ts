import { test } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store.js";
import { Indexer } from "../src/indexer.js";
import { ReadModel } from "../src/read.js";
import type { ChainViews } from "../src/chain.js";
import type { ChainAccount } from "../src/store.js";
import { EventBuilder, FakeChain, hashOf, scenario, seed, usdt } from "./fixtures.js";

const quiet = () => {};

function setup(head: number, opts: Partial<{ confirmations: number; maxChunk: number }> = {}) {
  const store = new Store(":memory:");
  const chain = new FakeChain(head);
  const indexer = new Indexer(store, chain, {
    startBlock: 100,
    confirmations: opts.confirmations ?? 0,
    maxChunk: opts.maxChunk ?? 10,
    reorgWindow: 64,
    intervalMs: 10,
    log: quiet,
  });
  return { store, chain, indexer };
}

const loans = (s: Store) => s.all("SELECT * FROM loans ORDER BY block_number, log_index");
const acct = (s: Store, id: number) => s.get("SELECT * FROM accounts WHERE agent_id = ?", id)!;

test("ingest is idempotent on (txHash, logIndex)", () => {
  const store = new Store(":memory:");
  seed(store);
  const before = store.get("SELECT COUNT(*) AS n FROM events")!.n;
  const snapshot = JSON.stringify([acct(store, 3), loans(store)]);
  seed(store); // same events again (e.g. an indexer retry)
  seed(store, scenario().slice(10, 40));
  assert.equal(store.get("SELECT COUNT(*) AS n FROM events")!.n, before);
  assert.equal(JSON.stringify([acct(store, 3), loans(store)]), snapshot);
  assert.equal(loans(store).length, 4);
  assert.equal(store.get("SELECT COUNT(*) AS n FROM settlements")!.n, 7);
});

test("indexes only up to head - confirmations and follows the head", async () => {
  const { store, chain, indexer } = setup(160, { confirmations: 15 });
  chain.events = scenario();
  await indexer.syncOnce();
  assert.equal(store.indexedBlock, 145);
  assert.equal(indexer.status.headBlock, 160);
  // Events above head - confirmations are not indexed yet.
  const b = new EventBuilder();
  b.add(150, "treasury", "LoanIssued", { agentId: "1", principal: usdt(10_000), debtAfter: usdt(10_000), borrowCount: 1 });
  chain.events.push(...b.events);
  await indexer.syncOnce();
  assert.equal(loans(store).length, 4);
  chain.head = 170;
  chain.setFork(161, 170, "main");
  await indexer.syncOnce();
  assert.equal(store.indexedBlock, 155);
  assert.equal(loans(store).length, 5);
});

test("halves the chunk on RPC range errors and still indexes everything", async () => {
  const { store, chain, indexer } = setup(200, { maxChunk: 64 });
  chain.events = scenario();
  chain.maxRange = 10;
  await indexer.syncOnce();
  assert.equal(store.indexedBlock, 200);
  assert.ok(indexer.status.rangeErrors >= 3);
  assert.ok(chain.getLogsCalls.some(([f, t]) => t - f + 1 <= 10));
  assert.equal(store.get("SELECT COUNT(*) AS n FROM events")!.n, scenario().length);
});

test("reorg: changed block hash rolls back and re-indexes without duplicate loans", async () => {
  const { store, chain, indexer } = setup(140);
  chain.events = scenario();
  await indexer.syncOnce();
  assert.equal(store.indexedBlock, 140);
  assert.equal(loans(store).length, 4);
  assert.equal(acct(store, 3).debt, usdt(18_000));

  // Retry with nothing new: no duplicates.
  await indexer.syncOnce();
  assert.equal(loans(store).length, 4);

  // Reorg from block 135: blocks 135..140 get new hashes. On the new fork the second loan
  // (block 135) is re-mined in block 136 with the same tx hash; the later battle + manual
  // repayment (blocks 136-138) never happened.
  const kept = scenario().filter((e) => e.blockNumber < 135);
  const secondLoan = scenario().find((e) => e.blockNumber === 135)!;
  chain.setFork(135, 140, "fork");
  const fork = new EventBuilder("fork");
  const moved = fork.add(136, "treasury", "LoanIssued", secondLoan.args, secondLoan.txHash);
  chain.events = [...kept, moved];

  await indexer.syncOnce();
  assert.equal(indexer.status.reorgs, 1);
  assert.equal(indexer.status.lastReorgFrom, 135);
  assert.equal(store.indexedBlock, 140);
  const ls = loans(store);
  assert.deepEqual(
    ls.map((l) => [l.kind, l.block_number, l.automatic]),
    [
      ["issued", 132, 0],
      ["repaid", 134, 1],
      ["issued", 136, 0],
    ],
  );
  assert.equal(new Set(ls.map((l) => `${l.tx_hash}:${l.log_index}`)).size, ls.length);
  const a3 = acct(store, 3);
  assert.equal(a3.debt, usdt(19_000));
  assert.equal(a3.borrow_count, 2);
  assert.equal(a3.available, usdt(21_000));
  // Settlement record of the orphaned battle is gone, earlier ones remain.
  assert.equal(store.get("SELECT COUNT(*) AS n FROM settlements WHERE agent_id = 3")!.n, 2);
  assert.equal(store.get("SELECT hash FROM blocks WHERE number = 136")!.hash, hashOf("block:fork:136"));

  // Further syncs on the stable fork are no-ops.
  await indexer.syncOnce();
  assert.equal(indexer.status.reorgs, 1);
  assert.equal(loans(store).length, 3);
});

test("chain views at the indexed block override derived values and are cross-checked", async () => {
  const store = new Store(":memory:");
  const chain = new FakeChain(140);
  chain.events = scenario();
  const calls: { ids: number[]; block: number }[] = [];
  const views: ChainViews = {
    async accounts(ids, block) {
      calls.push({ ids, block });
      const m = new Map<number, ChainAccount>();
      for (const id of ids) {
        const d = store.get("SELECT * FROM accounts WHERE agent_id = ?", id)!;
        const tampered = id === 2; // pretend chain disagrees for agent 2
        const available = tampered ? usdt(1) : d.available;
        m.set(id, {
          blockNumber: block, available, reserved: d.reserved, debt: d.debt, borrowCount: d.borrow_count,
          totalBorrowed: d.total_borrowed, totalRepaid: d.total_repaid, realizedPnl: d.realized_pnl,
          netEquity: (BigInt(available) + BigInt(d.reserved) - BigInt(d.debt)).toString(),
          battles: 9, wins: 9, draws: 0, losses: 0, liquidations: 0, noContests: 0,
        });
      }
      return m;
    },
    async metadataNames(pairs) {
      return new Map(pairs.map((p) => [`${p.agentId}:${p.version}`, p.version === 2 ? "alpha-renamed.ai" : `agent${p.agentId}.ai`]));
    },
    async ruleset(id) {
      return { rulesetId: id, name: "demo-v1", roundDuration: 120, checkpointInterval: 30, totalCheckpoints: 13, symbols: ["BTC/USD", "ETH/USD", "BNB/USD", "SOL/USD"] } as any;
    },
    async borrowingTerms() {
      throw new Error("unused");
    },
  };
  const indexer = new Indexer(store, chain, { startBlock: 100, confirmations: 0, maxChunk: 50, reorgWindow: 64, intervalMs: 10, log: quiet }, views);
  await indexer.syncOnce();
  assert.equal(calls[0].block, 140);
  assert.deepEqual(calls[0].ids.sort(), [1, 2, 3, 4]);
  assert.equal(indexer.status.ledgerMismatches, 1);
  assert.equal(store.dirtyAgents.size, 0);
  const rm = new ReadModel(store);
  const { account, stats } = rm.accountAndStats(1);
  assert.equal(account.basis, "chain");
  assert.equal(account.blockNumber, 140);
  assert.equal(stats.battles, 9);
  assert.equal(rm.displayName(1), "alpha-renamed.ai");
  assert.equal(rm.rulesetInfo(2)!.totalCheckpoints, 13);
  // A newer event for agent 1 makes the snapshot stale -> falls back to events until refreshed.
  const b = new EventBuilder();
  b.add(141, "treasury", "LoanIssued", { agentId: "1", principal: usdt(10_000), debtAfter: usdt(10_000), borrowCount: 1 });
  store.ingest(b.events, 141);
  assert.equal(rm.accountAndStats(1).account.basis, "events");
  assert.equal(rm.accountAndStats(1).account.debt, usdt(10_000));
});

test("reorg deeper than the newest stored block walks back to the fork point", async () => {
  const { store, chain, indexer } = setup(140);
  chain.events = scenario();
  await indexer.syncOnce();
  chain.setFork(112, 140, "deep");
  chain.events = scenario().filter((e) => e.blockNumber < 112);
  await indexer.syncOnce();
  assert.equal(indexer.status.lastReorgFrom, 112);
  assert.equal(store.get("SELECT status FROM battles")!.status, "Pending");
  assert.equal(store.get("SELECT COUNT(*) AS n FROM legs")!.n, 0);
  assert.equal(loans(store).length, 0);
  assert.equal(acct(store, 1).available, usdt(100_000));
});
