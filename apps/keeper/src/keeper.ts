/**
 * Keeper service: HTTP API (docs/INTERFACES.md "Keeper HTTP API") + battle scheduler.
 * createKeeper() is used both by main.ts and in-process by the e2e tests.
 */
import { serve, type ServerType } from "@hono/node-server";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { keccak256, recoverMessageAddress, toBytes, type Address, type Hex } from "viem";
import { MatchStatus } from "@dna/sdk";
import type { IntakeBundle } from "./bundle.js";
import { Chain } from "./chain.js";
import type { KeeperConfig } from "./config.js";
import { verifyBundle } from "./intake.js";
import { describeError, makeLogger, type Logger } from "./log.js";
import { PriceFeed } from "./prices.js";
import { Scheduler } from "./scheduler.js";
import { BundleStore, parseStorageKey, type StoredRecord } from "./store.js";

export interface Keeper {
  cfg: KeeperConfig;
  address: Address;
  app: Hono;
  chain: Chain;
  store: BundleStore;
  scheduler: Scheduler;
  /** Start the HTTP server and the scheduler loop. */
  start(): Promise<void>;
  /** Stop both (simulates a crashed keeper in tests). */
  stop(): Promise<void>;
}

const HEX32 = /^0x[0-9a-fA-F]{64}$/;

export function createKeeper(cfg: KeeperConfig, log: Logger = makeLogger(cfg.role, cfg.quiet)): Keeper {
  const chain = new Chain(cfg);
  const store = new BundleStore(cfg.dataDir, parseStorageKey(cfg.storageKey), (m) => log("error", m));
  const prices = new PriceFeed(cfg.priceSource, chain.pub, cfg.deployment.pyth, cfg.mockPublisherKey, cfg.pythApiKey);
  const scheduler = new Scheduler(cfg, chain, store, prices, log);
  const address = chain.account.address;

  let keeperCache: { at: number; v: [Address, Address] } | undefined;
  const onchainKeepers = async (fresh = false) => {
    if (fresh || !keeperCache || Date.now() - keeperCache.at > 60_000) keeperCache = { at: Date.now(), v: await chain.keepers() };
    return keeperCache.v;
  };

  const sign = (digest: Hex) => chain.account.signMessage!({ message: { raw: digest } });
  const record = (bundle: IntakeBundle, matchId: Hex, tradeCommits: readonly Hex[], strategyCommit: Hex, receipts: StoredRecord["receipts"]): StoredRecord => ({
    matchId,
    side: bundle.side,
    agentId: bundle.agentId,
    strategyCommit,
    tradeCommits: [...tradeCommits] as [Hex, Hex, Hex],
    bundle,
    receipts,
    storedAt: new Date().toISOString(),
  });

  const app = new Hono();
  app.use("/v1/*", bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ status: "invalid", errors: ["body too large"] }, 413) }));

  const readJson = async (c: Context): Promise<unknown> => {
    try {
      return await c.req.json();
    } catch {
      return undefined;
    }
  };

  app.get("/health", (c) => c.json({ ok: true, role: cfg.role, address, chainId: cfg.chainId }));

  app.post("/v1/battles/:matchId/strategies", async (c) => {
    if (cfg.role !== "primary") {
      return c.json({ status: "conflict", errors: ["this is the backup keeper; submit strategies to the primary keeper"] }, 409);
    }
    const body = await readJson(c);
    if (body === undefined) return c.json({ status: "invalid", errors: ["body must be JSON"] }, 422);
    let v;
    try {
      v = await verifyBundle(chain, c.req.param("matchId"), body);
    } catch (e) {
      log("error", "intake verification failed", { error: describeError(e) });
      return c.json({ status: "unavailable", errors: ["keeper could not read the chain to verify the bundle; retry"] }, 503);
    }
    if (!v.ok) {
      log("info", "intake rejected", { matchId: c.req.param("matchId"), code: v.code, errors: v.errors });
      return c.json({ status: v.status, errors: v.errors }, v.code);
    }
    const { bundle, committed, matchId, digest } = v;
    const primaryReceipt = await sign(digest);
    store.put(record(bundle, matchId, committed.tradeCommits, committed.strategyCommit, { primary: primaryReceipt }));
    scheduler.track(matchId);

    // Replicate to the backup and collect its readiness receipt.
    let backupReceipt: Hex;
    try {
      const primarySignature = await sign(keccak256(toBytes(JSON.stringify(bundle))));
      const r = await fetch(`${cfg.backupUrl.replace(/\/$/, "")}/v1/internal/replicate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bundle, primarySignature }),
        signal: AbortSignal.timeout(15_000),
      });
      const rb = (await r.json().catch(() => ({}))) as { receipt?: Hex; errors?: string[] };
      if (!r.ok || !rb.receipt) throw new Error(`backup replied ${r.status}${rb.errors ? `: ${rb.errors.join("; ")}` : ""}`);
      const [, backupKeeper] = await onchainKeepers();
      const signer = await recoverMessageAddress({ message: { raw: digest }, signature: rb.receipt });
      if (signer.toLowerCase() !== backupKeeper.toLowerCase()) throw new Error("backup receipt is not signed by the on-chain backup keeper");
      backupReceipt = rb.receipt;
    } catch (e) {
      log("warn", "replication failed", { matchId, side: bundle.side, error: describeError(e) });
      return c.json({ status: "backup_unavailable", errors: [`backup keeper did not acknowledge: ${describeError(e)}`] }, 503);
    }
    store.put(record(bundle, matchId, committed.tradeCommits, committed.strategyCommit, { primary: primaryReceipt, backup: backupReceipt }));
    log("info", "strategy ready", { matchId, side: bundle.side, agentId: bundle.agentId });
    return c.json({
      status: "ready",
      matchId,
      agentId: bundle.agentId,
      side: bundle.side,
      strategyCommit: committed.strategyCommit,
      receipts: { primary: primaryReceipt, backup: backupReceipt },
    });
  });

  app.post("/v1/internal/replicate", async (c) => {
    if (cfg.role !== "backup") return c.json({ errors: ["not a backup keeper"] }, 404);
    const body = (await readJson(c)) as { bundle?: unknown; primarySignature?: unknown } | undefined;
    if (!body || typeof body !== "object" || typeof body.primarySignature !== "string" || typeof body.bundle !== "object" || body.bundle === null) {
      return c.json({ errors: ["body must be { bundle, primarySignature }"] }, 400);
    }
    let signer: Address;
    try {
      signer = await recoverMessageAddress({
        message: { raw: keccak256(toBytes(JSON.stringify(body.bundle))) },
        signature: body.primarySignature as Hex,
      });
    } catch {
      return c.json({ errors: ["primarySignature is malformed"] }, 401);
    }
    let [primaryKeeper] = await onchainKeepers();
    if (signer.toLowerCase() !== primaryKeeper.toLowerCase()) [primaryKeeper] = await onchainKeepers(true);
    if (signer.toLowerCase() !== primaryKeeper.toLowerCase()) return c.json({ errors: ["not signed by the on-chain primary keeper"] }, 401);

    const matchId = String((body.bundle as { preimage?: { matchId?: unknown } }).preimage?.matchId ?? "");
    let v;
    try {
      v = await verifyBundle(chain, matchId, body.bundle);
    } catch (e) {
      log("error", "replicate verification failed", { error: describeError(e) });
      return c.json({ errors: ["backup could not verify the bundle against the chain"] }, 503);
    }
    if (!v.ok) return c.json({ status: v.status, errors: v.errors }, v.code);
    const receipt = await sign(v.digest);
    store.put(record(v.bundle, v.matchId, v.committed.tradeCommits, v.committed.strategyCommit, { backup: receipt }));
    scheduler.track(v.matchId);
    log("info", "replica stored", { matchId: v.matchId, side: v.bundle.side, agentId: v.bundle.agentId });
    return c.json({ receipt });
  });

  app.get("/v1/battles/:matchId", async (c) => {
    const raw = c.req.param("matchId");
    if (!HEX32.test(raw)) return c.json({ errors: ["matchId must be bytes32 hex"] }, 400);
    const matchId = raw.toLowerCase() as Hex;
    try {
      const m = await chain.getMatch(matchId);
      const status = MatchStatus[m.status] ?? "Unknown";
      const total = status === "None" ? 0 : (await chain.ruleset(m.rulesetId)).lastK + 1;
      const ready = (s: number) => {
        const r = store.get(matchId, s);
        if (!r || r.agentId !== m.sides[s]!.agentId.toString()) return false;
        return cfg.role === "primary" ? !!(r.receipts.primary && r.receipts.backup) : !!r.receipts.backup;
      };
      const st = scheduler.state.get(matchId);
      return c.json({
        matchId,
        status,
        sidesReady: [ready(0), ready(1)],
        locked: ["Locked", "Active", "Settled", "TechnicalNoContest"].includes(status),
        nextCheckpoint: m.nextCheckpoint,
        totalCheckpoints: total,
        lastTx: st?.lastTx ?? null,
        lastError: st?.lastError ?? null,
      });
    } catch (e) {
      return c.json({ errors: [describeError(e)] }, 502);
    }
  });

  let server: ServerType | undefined;
  return {
    cfg,
    address,
    app,
    chain,
    store,
    scheduler,
    async start() {
      const [p, b] = await chain.keepers().catch(() => ["", ""] as const);
      const expected = cfg.role === "primary" ? p : b;
      if (expected && expected.toLowerCase() !== address.toLowerCase()) {
        log("warn", "keeper key does not match the on-chain keeper address for this role", { address, expected });
      }
      await new Promise<void>((resolve) => {
        server = serve({ fetch: app.fetch, port: cfg.port, hostname: cfg.host }, () => resolve());
      });
      scheduler.start();
      log("info", "keeper started", { address, chainId: cfg.chainId, port: cfg.port, priceSource: cfg.priceSource, arena: chain.arena });
    },
    async stop() {
      await scheduler.stop();
      const s = server as (ServerType & { closeAllConnections?: () => void }) | undefined;
      if (s) {
        await new Promise<void>((resolve) => {
          s.close(() => resolve());
          s.closeAllConnections?.();
        });
      }
    },
  };
}
