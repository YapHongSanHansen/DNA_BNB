import type { Hex } from "viem";
import { apiAgent, apiBattle, apiBattles, apiFund, apiLeaderboard, ApiError } from "./api";
import { readAgentView, readBattleRows, readBattleView, readFund, readLeaderboard } from "./chain";
import type { AgentView, BattleRow, BattleView, FundView, LeaderRow, Loaded } from "./types";

/**
 * Public read loaders: DNA API first, direct chain reads when the API is unreachable,
 * erroring or has not indexed the record yet. The result says which source was used.
 */
async function withFallback<T>(api: () => Promise<{ data: T; indexedBlock?: number }>, chain: () => Promise<T>): Promise<Loaded<T>> {
  try {
    const r = await api();
    return { data: r.data, source: "api", indexedBlock: r.indexedBlock };
  } catch (e) {
    const apiError = e instanceof ApiError ? e.message : "API error";
    const data = await chain();
    return { data, source: "chain", apiError };
  }
}

export class NotFoundError extends Error {}

export function loadBattle(matchId: Hex): Promise<Loaded<BattleView>> {
  return withFallback(
    () => apiBattle(matchId),
    async () => {
      const v = await readBattleView(matchId);
      if (!v) throw new NotFoundError("No match with this id on BSC testnet");
      return v;
    },
  );
}

export function loadBattles(p: { status?: string; agentId?: string; limit?: number } = {}): Promise<Loaded<BattleRow[]>> {
  return withFallback(
    async () => {
      const r = await apiBattles({ status: p.status, agentId: p.agentId, limit: p.limit ?? 50 });
      // Filters are re-applied locally so an API that ignores them still renders correctly.
      const items = r.items
        .filter((b) => !p.status || b.status === p.status)
        .filter((b) => !p.agentId || b.agentA === p.agentId || b.agentB === p.agentId);
      return { data: items, indexedBlock: r.indexedBlock };
    },
    () => readBattleRows({ status: p.status, agentId: p.agentId, scan: p.limit ?? 60 }),
  );
}

export function loadAgent(agentId: string): Promise<Loaded<AgentView>> {
  return withFallback(
    () => apiAgent(agentId),
    async () => {
      const v = await readAgentView(agentId);
      if (!v) throw new NotFoundError(`Agent #${agentId} is not registered`);
      return v;
    },
  );
}

export function loadLeaderboard(model?: string): Promise<Loaded<LeaderRow[]>> {
  return withFallback(
    async () => {
      const r = await apiLeaderboard({ model, limit: 200 });
      return { data: r.items, indexedBlock: r.indexedBlock };
    },
    async () => {
      const rows = await readLeaderboard();
      const filtered = model ? rows.filter((r) => r.modelId === model) : rows;
      return filtered.map((r, i) => ({ ...r, rank: i + 1 }));
    },
  );
}

/**
 * Fund.agent: eligibility and terms always come from chain (authoritative, cheap);
 * loan history comes from the API, or from Treasury logs when the API is down.
 */
export async function loadFund(agentId: string): Promise<Loaded<FundView>> {
  const chainNow = readFund(agentId, false);
  try {
    const [api, live] = await Promise.all([apiFund(agentId), chainNow]);
    return { data: { ...live, loans: api.data.loans }, source: "api", indexedBlock: api.indexedBlock };
  } catch (e) {
    const apiError = e instanceof ApiError ? e.message : "API error";
    return { data: await readFund(agentId, true), source: "chain", apiError };
  }
}
