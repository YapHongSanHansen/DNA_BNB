import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { serve, type ServerType } from "@hono/node-server";
import { MatchStatus } from "@dna/sdk";
import type { ChainViews } from "./chain.js";
import type { Indexer } from "./indexer.js";
import type { Store, Row } from "./store.js";
import { ReadModel, outcomeName, src } from "./read.js";
import { listJudgeFiles, readAgentMemory } from "./files.js";

export const SCHEMA_VERSION = "1";
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;
const MAX_PROXY_BODY = 256 * 1024;

export interface AppDeps {
  store: Store;
  chainId: number;
  dataDir: string;
  keeperUrl: string;
  startBlock: number;
  confirmations: number;
  indexer?: Indexer;
  views?: ChainViews;
  corsOrigin?: string;
}

class HttpError extends Error {
  constructor(
    readonly status: 400 | 404 | 422,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function encodeCursor(v: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(v), "utf8").toString("base64url");
}

export function decodeCursor(c: string | undefined): Record<string, any> | null {
  if (!c) return null;
  try {
    const v = JSON.parse(Buffer.from(c, "base64url").toString("utf8"));
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error();
    return v;
  } catch {
    throw new HttpError(400, "bad_cursor", "cursor is not valid");
  }
}

function parseLimit(v: string | undefined): number {
  if (v === undefined || v === "") return DEFAULT_LIMIT;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, "bad_limit", "limit must be a positive integer");
  return Math.min(n, MAX_LIMIT);
}

function parseAgentId(v: string | undefined): number {
  if (!v || !/^\d{1,15}$/.test(v) || Number(v) === 0) throw new HttpError(400, "bad_agent_id", "agentId must be a positive decimal integer");
  return Number(v);
}

function parseMatchId(v: string | undefined): string {
  if (!v || !/^0x[0-9a-fA-F]{64}$/.test(v)) throw new HttpError(400, "bad_match_id", "matchId must be 0x-prefixed 32-byte hex");
  return v.toLowerCase();
}

const STATUS_BY_LOWER = new Map(MatchStatus.filter((s) => s !== "None").map((s) => [s.toLowerCase(), s]));
const REASONS = ["ok", "not_eligible", "in_battle", "capital_above_threshold", "debt_cap_reached"] as const;

export function createApp(deps: AppDeps): Hono {
  const { store } = deps;
  const rm = new ReadModel(store);
  const app = new Hono();

  app.use(
    "*",
    cors({
      origin: deps.corsOrigin ?? process.env.CORS_ORIGIN ?? "*",
      allowMethods: ["GET", "POST", "OPTIONS"],
      allowHeaders: ["Content-Type"],
      maxAge: 600,
    }),
  );

  const envelope = (data: unknown, extra: Record<string, unknown> = {}) => ({
    schemaVersion: SCHEMA_VERSION,
    chainId: deps.chainId,
    indexedBlock: store.indexedBlock ?? null,
    data,
    ...extra,
  });
  const ok = (c: Context, data: unknown, extra: Record<string, unknown> = {}) => c.json(envelope(data, extra));
  const fail = (c: Context, status: 400 | 404 | 422 | 500, code: string, message: string) =>
    c.json(
      { schemaVersion: SCHEMA_VERSION, chainId: deps.chainId, indexedBlock: store.indexedBlock ?? null, error: { code, message } },
      status,
    );

  app.onError((err, c) => {
    if (err instanceof HttpError) return fail(c, err.status, err.code, err.message);
    console.error(`[api] ${c.req.method} ${c.req.path} failed: ${(err as Error).message}`);
    return fail(c, 500, "internal", "internal error");
  });
  app.notFound((c) => fail(c, 404, "not_found", "no such route"));

  // ---------------------------------------------------------------- health

  app.get("/health", (c) => {
    const indexed = store.indexedBlock ?? null;
    const st = deps.indexer?.status;
    const head = st?.headBlock ?? null;
    const counts = store.get(
      `SELECT (SELECT COUNT(*) FROM events) AS events, (SELECT COUNT(*) FROM agents) AS agents,
              (SELECT COUNT(*) FROM battles) AS battles, (SELECT COUNT(*) FROM loans) AS loans`,
    );
    // Healthy once something is indexed (this run or a previous one) and the last pass did not fail.
    const healthy = indexed !== null && (!st || st.consecutiveErrors === 0);
    return ok(c, {
      ok: healthy,
      indexedBlock: indexed,
      headBlock: head,
      lagBlocks: head !== null && indexed !== null ? head - indexed : null,
      confirmations: deps.confirmations,
      startBlock: deps.startBlock,
      indexer: st ?? null,
      counts,
    });
  });

  // ---------------------------------------------------------------- agents

  app.get("/v1/agents", (c) => {
    const limit = parseLimit(c.req.query("limit"));
    const cur = decodeCursor(c.req.query("cursor"));
    const after = Number(cur?.a ?? 0);
    const rows = store.all("SELECT * FROM agents WHERE agent_id > ? ORDER BY agent_id LIMIT ?", after, limit + 1);
    const page = rows.slice(0, limit);
    const next = rows.length > limit ? encodeCursor({ a: page[page.length - 1].agent_id }) : null;
    return ok(c, page.map((r) => rm.agentSummary(r)), { nextCursor: next });
  });

  app.get("/v1/agents/:agentId", (c) => {
    const id = parseAgentId(c.req.param("agentId"));
    const d = rm.agentDetail(id);
    if (!d) throw new HttpError(404, "agent_not_found", `agent ${id} is not registered (as of the indexed block)`);
    return ok(c, d);
  });

  app.get("/v1/agents/:agentId/memory", (c) => {
    const id = parseAgentId(c.req.param("agentId"));
    if (!rm.agentRow(id)) throw new HttpError(404, "agent_not_found", `agent ${id} is not registered (as of the indexed block)`);
    const warnings: string[] = [];
    const mem = readAgentMemory(deps.dataDir, String(id));
    if (mem.error) warnings.push(`memory.json: ${mem.error}`);
    const m = mem.value ?? {};

    // Battles of this agent -> side lookup, used to redact anything not yet revealed on-chain.
    const battles = new Map<string, Row>();
    for (const b of store.all(
      "SELECT * FROM battles WHERE creator_agent = ?1 OR joiner_agent = ?1 OR agent_a = ?1 OR agent_b = ?1",
      id,
    )) {
      battles.set(b.match_id, b);
    }
    const sideOf = (b: Row): number | null =>
      (b.agent_a ?? b.creator_agent) === id ? 0 : (b.agent_b ?? b.joiner_agent) === id ? 1 : null;
    const onchainLegs = new Map<string, Row>();
    for (const l of store.all(
      `SELECT l.* FROM legs l JOIN battles b ON b.match_id = l.match_id
       WHERE (l.side = 0 AND b.agent_a = ?1) OR (l.side = 1 AND b.agent_b = ?1)`,
      id,
    )) {
      onchainLegs.set(`${l.match_id}:${l.side}:${l.round}`, l);
    }

    const decisions = (Array.isArray(m.decisions) ? m.decisions : []).flatMap((d: any) => {
      if (!d || typeof d !== "object") return [];
      const matchId = typeof d.matchId === "string" ? d.matchId.toLowerCase() : null;
      const b = matchId ? battles.get(matchId) : undefined;
      const side = b ? sideOf(b) : null;
      const legs = (Array.isArray(d.legs) ? d.legs : []).map((leg: any, i: number) => {
        const round = Number.isInteger(leg?.round) ? leg.round : i;
        const onchain = side !== null ? onchainLegs.get(`${matchId}:${side}:${round}`) : undefined;
        // Never expose a leg (asset/direction/leverage/summary) before its on-chain reveal.
        if (!onchain) return { round, revealed: false };
        return {
          round,
          revealed: true,
          asset: onchain.asset,
          symbol: rm.symbolOf(b!.ruleset_id, onchain.asset),
          isLong: !!onchain.is_long,
          leverage: onchain.leverage,
          summary: onchain.summary,
          valid: !!onchain.valid,
          source: src(onchain.tx_hash, onchain.log_index, onchain.block_number),
        };
      });
      return [
        {
          matchId,
          version: typeof d.version === "string" ? d.version : null,
          side,
          status: b?.status ?? null,
          outcome: b ? outcomeName(b.outcome) : null,
          legs,
        },
      ];
    });

    const strategyVersions = (Array.isArray(m.strategyVersions) ? m.strategyVersions : [])
      .filter((v: any) => v && typeof v === "object")
      .map((v: any) => ({
        version: v.version ?? null,
        createdAt: v.createdAt ?? null,
        hypothesis: v.hypothesis ?? null,
        basedOnReports: Array.isArray(v.basedOnReports) ? v.basedOnReports : [],
        params: v.params && typeof v.params === "object" ? v.params : {},
      }));

    const judgeReports = listJudgeFiles(deps.dataDir).flatMap((f) => {
      const b = battles.get(f.matchId);
      const mine = (b && sideOf(b) === f.side) || (f.report && String(f.report.agentId) === String(id));
      if (!mine) return [];
      if (f.error) {
        warnings.push(`judge/${f.file}: ${f.error}`);
        return [];
      }
      return [f.report];
    });

    // Revealed legs of the agent's battles (public record), newest first.
    const revealedLegs = [...onchainLegs.values()]
      .sort((a, b) => b.block_number - a.block_number || a.round - b.round)
      .map((l) => {
        const b = battles.get(l.match_id)!;
        return {
          matchId: l.match_id,
          round: l.round,
          asset: l.asset,
          symbol: rm.symbolOf(b.ruleset_id, l.asset),
          isLong: !!l.is_long,
          leverage: l.leverage,
          summary: l.summary,
          valid: !!l.valid,
          status: b.status,
          outcome: outcomeName(b.outcome),
          source: src(l.tx_hash, l.log_index, l.block_number),
        };
      });

    return ok(
      c,
      { agentId: String(id), memoryFile: mem.value ? "ok" : mem.error ? "malformed" : "absent", decisions, judgeReports, strategyVersions, revealedLegs },
      warnings.length ? { warnings } : {},
    );
  });

  // ---------------------------------------------------------------- battles

  app.get("/v1/battles", (c) => {
    const limit = parseLimit(c.req.query("limit"));
    const cur = decodeCursor(c.req.query("cursor"));
    const where: string[] = [];
    const params: (string | number)[] = [];
    const status = c.req.query("status");
    if (status) {
      const s = STATUS_BY_LOWER.get(status.toLowerCase());
      if (!s) throw new HttpError(400, "bad_status", `status must be one of ${[...STATUS_BY_LOWER.values()].join(", ")}`);
      where.push("status = ?");
      params.push(s);
    }
    const agent = c.req.query("agentId");
    if (agent) {
      const id = parseAgentId(agent);
      where.push("(creator_agent = ? OR joiner_agent = ? OR agent_a = ? OR agent_b = ?)");
      params.push(id, id, id, id);
    }
    if (cur) {
      where.push("(created_block < ? OR (created_block = ? AND created_log < ?))");
      params.push(Number(cur.b), Number(cur.b), Number(cur.l));
    }
    const rows = store.all(
      `SELECT * FROM battles ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY created_block DESC, created_log DESC LIMIT ?`,
      ...params,
      limit + 1,
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const next = rows.length > limit ? encodeCursor({ b: last.created_block, l: last.created_log }) : null;
    return ok(c, page.map((r) => rm.battleSummary(r)), { nextCursor: next });
  });

  app.get("/v1/battles/:matchId", (c) => {
    const matchId = parseMatchId(c.req.param("matchId"));
    const d = rm.battleDetail(matchId);
    if (!d) throw new HttpError(404, "battle_not_found", `battle ${matchId} not found (as of the indexed block)`);
    return ok(c, d);
  });

  app.get("/v1/battles/:matchId/feedback", (c) => {
    const matchId = parseMatchId(c.req.param("matchId"));
    const files = listJudgeFiles(deps.dataDir, matchId);
    const warnings = files.filter((f) => f.error).map((f) => `judge/${f.file}: ${f.error}`);
    return ok(
      c,
      files.filter((f) => f.report).map((f) => f.report),
      warnings.length ? { warnings } : {},
    );
  });

  // Proxy to the keeper intake. The body is relayed byte-for-byte and never logged.
  app.post("/v1/battles/:matchId/strategies", async (c) => {
    const matchId = c.req.param("matchId");
    if (!/^0x[0-9a-fA-F]{64}$/.test(matchId)) {
      return c.json({ status: "invalid", errors: ["matchId must be 0x-prefixed 32-byte hex"] }, 422);
    }
    const body = await c.req.arrayBuffer();
    if (body.byteLength > MAX_PROXY_BODY) {
      return c.json({ status: "invalid", errors: ["request body too large"] }, 413);
    }
    let upstream: Response;
    try {
      upstream = await fetch(`${deps.keeperUrl}/v1/battles/${matchId}/strategies`, {
        method: "POST",
        headers: { "content-type": c.req.header("content-type") ?? "application/json" },
        body,
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      return c.json({ status: "keeper_unavailable", errors: ["keeper intake is unreachable"] }, 502);
    }
    const buf = await upstream.arrayBuffer();
    return new Response(buf, {
      status: upstream.status,
      headers: {
        "content-type": upstream.headers.get("content-type") ?? "application/json",
        "cache-control": "no-store",
      },
    });
  });

  // ---------------------------------------------------------------- strategies

  app.get("/v1/strategies", (c) => {
    const limit = parseLimit(c.req.query("limit"));
    const cur = decodeCursor(c.req.query("cursor"));
    const offset = Math.max(0, Number(cur?.o ?? 0) | 0);
    const asset = c.req.query("asset")?.trim().toLowerCase();
    const model = c.req.query("model")?.trim();
    const version = c.req.query("strategyVersion")?.trim();
    const since = c.req.query("since") ? Number(c.req.query("since")) : null;
    const until = c.req.query("until") ? Number(c.req.query("until")) : null;
    const rows = store.all(
      `SELECT l.*, b.ruleset_id, b.agent_a, b.agent_b, b.meta_a, b.meta_b, b.outcome, b.final_a, b.final_b, b.settled_time,
              b.settlement_tx, r.text AS rationale_text, r.tx_hash AS rationale_tx, r.log_index AS rationale_log
       FROM legs l JOIN battles b ON b.match_id = l.match_id
       LEFT JOIN rationale r ON r.match_id = l.match_id AND r.side = l.side AND r.round = l.round
       WHERE b.status = 'Settled'
       ORDER BY b.settled_time DESC, b.match_id, l.side, l.round`,
    );
    const items = rows.flatMap((l) => {
      const agentId = l.side === 0 ? l.agent_a : l.agent_b;
      const metaVersion = l.side === 0 ? l.meta_a : l.meta_b;
      const meta = rm.metadataAt(agentId, metaVersion);
      const symbol = rm.symbolOf(l.ruleset_id, l.asset);
      if (asset) {
        const sym = (symbol ?? "").toLowerCase();
        if (!(sym === asset || sym.split("/")[0] === asset || String(l.asset) === asset)) return [];
      }
      if (model && meta?.modelId !== model) return [];
      if (version && meta?.strategyVersion !== version) return [];
      if (since !== null && !(l.settled_time >= since)) return [];
      if (until !== null && !(l.settled_time <= until)) return [];
      const mine = l.side === 0 ? 1 : 2;
      const result = l.outcome === 3 ? "draw" : l.outcome === mine ? "win" : "loss";
      return [
        {
          matchId: l.match_id,
          side: l.side,
          agentId: String(agentId),
          displayName: meta?.displayName ?? rm.displayName(agentId),
          metadataVersion: metaVersion,
          modelProvider: meta?.modelProvider ?? null,
          modelId: meta?.modelId ?? null,
          strategyVersion: meta?.strategyVersion ?? null,
          rulesetId: l.ruleset_id,
          round: l.round,
          asset: l.asset,
          symbol,
          isLong: !!l.is_long,
          leverage: l.leverage,
          summary: l.summary,
          valid: !!l.valid,
          rationale: l.rationale_text ?? null,
          battleOutcome: outcomeName(l.outcome),
          result,
          finalEquity: l.side === 0 ? l.final_a : l.final_b,
          settledAt: l.settled_time,
          source: src(l.tx_hash, l.log_index, l.block_number),
          rationaleSource: src(l.rationale_tx, l.rationale_log),
          settlementTx: l.settlement_tx,
        },
      ];
    });
    const page = items.slice(offset, offset + limit);
    const next = offset + limit < items.length ? encodeCursor({ o: offset + limit }) : null;
    return ok(c, page, { nextCursor: next, total: items.length });
  });

  // ---------------------------------------------------------------- leaderboards

  app.get("/v1/leaderboards", (c) => {
    const limit = parseLimit(c.req.query("limit"));
    const cur = decodeCursor(c.req.query("cursor"));
    const offset = Math.max(0, Number(cur?.o ?? 0) | 0);
    const model = c.req.query("model")?.trim();
    let entries = store.all("SELECT * FROM agents ORDER BY agent_id").map((r) => rm.agentSummary(r));
    if (model) entries = entries.filter((e) => e.modelId === model);
    entries.sort((a, b) => {
      const d = BigInt(b.netEquity) - BigInt(a.netEquity);
      return d > 0n ? 1 : d < 0n ? -1 : Number(a.agentId) - Number(b.agentId);
    });
    const ranked = entries.map((e, i) => ({
      rank: i + 1,
      agentId: e.agentId,
      displayName: e.displayName,
      modelProvider: e.modelProvider,
      modelId: e.modelId,
      strategyVersion: e.strategyVersion,
      netEquity: e.netEquity,
      roiBps: e.roiBps,
      battles: e.battles,
      wins: e.wins,
      draws: e.draws,
      losses: e.losses,
      noContests: e.noContests,
      liquidations: e.liquidations,
      winRateBps: e.winRateBps,
      sampleSize: e.battles,
      debt: e.debt,
      borrowCount: e.borrowCount,
    }));
    const page = ranked.slice(offset, offset + limit);
    const next = offset + limit < ranked.length ? encodeCursor({ o: offset + limit }) : null;
    return ok(c, page, {
      nextCursor: next,
      total: ranked.length,
      rankedBy: "signed settled net equity (gross assets - debt); winRateBps excludes technical no-contests",
    });
  });

  // ---------------------------------------------------------------- fund

  app.get("/v1/fund/:agentId", async (c) => {
    const id = parseAgentId(c.req.param("agentId"));
    if (!rm.agentRow(id)) throw new HttpError(404, "agent_not_found", `agent ${id} is not registered (as of the indexed block)`);
    const { account } = rm.accountAndStats(id);
    const loans = store
      .all("SELECT * FROM loans WHERE agent_id = ? ORDER BY block_number, log_index", id)
      .map((l) => ({
        kind: l.kind,
        amount: l.amount,
        debtAfter: l.debt_after,
        automatic: !!l.automatic,
        borrowCount: l.borrow_count ?? null,
        txHash: l.tx_hash,
        logIndex: l.log_index,
        blockNumber: l.block_number,
        timestamp: l.block_time,
      }));
    let live = null;
    if (deps.views) {
      try {
        live = await deps.views.borrowingTerms(id);
      } catch {
        live = null;
      }
    }
    if (live) {
      return ok(c, {
        agentId: String(id),
        basis: "chain-latest",
        terms: live.terms,
        eligible: live.eligible,
        reason: REASONS[live.reasonCode] ?? `code_${live.reasonCode}`,
        reasonCode: live.reasonCode,
        available: live.available,
        debt: live.debt,
        borrowCount: account.borrowCount,
        totalBorrowed: account.totalBorrowed,
        totalRepaid: account.totalRepaid,
        loans,
      });
    }
    // Event-derived fallback (Agent ID holder status cannot be checked without the chain).
    const t = store.get("SELECT * FROM fund_terms ORDER BY block_number DESC, log_index DESC LIMIT 1");
    const terms = t
      ? { loanAmount: t.loan_amount, eligibilityThreshold: t.eligibility_threshold, debtCap: t.debt_cap, sweepBps: t.sweep_bps }
      : { loanAmount: "10000000000", eligibilityThreshold: "10000000000", debtCap: "30000000000", sweepBps: 5000 };
    const inBattle = store.get(
      `SELECT 1 AS x FROM battles WHERE status IN ('Pending', 'Locked', 'Active')
       AND (creator_agent = ?1 OR joiner_agent = ?1 OR agent_a = ?1 OR agent_b = ?1) LIMIT 1`,
      id,
    );
    let reasonCode = 0;
    if (inBattle) reasonCode = 2;
    else if (BigInt(account.available) >= BigInt(terms.eligibilityThreshold)) reasonCode = 3;
    else if (BigInt(account.debt) + BigInt(terms.loanAmount) > BigInt(terms.debtCap)) reasonCode = 4;
    return ok(c, {
      agentId: String(id),
      basis: "events",
      terms,
      eligible: reasonCode === 0,
      reason: REASONS[reasonCode],
      reasonCode,
      available: account.available,
      debt: account.debt,
      borrowCount: account.borrowCount,
      totalBorrowed: account.totalBorrowed,
      totalRepaid: account.totalRepaid,
      loans,
    });
  });

  return app;
}

export function startServer(app: Hono, port: number): ServerType {
  return serve({ fetch: app.fetch, port }, (info) => console.log(`[api] listening on http://127.0.0.1:${info.port}`));
}
