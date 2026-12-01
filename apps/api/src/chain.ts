import { createPublicClient, decodeEventLog, http, type Abi, type Address, type Hex, type PublicClient } from "viem";
import {
  dNAAgentRegistryAbi,
  dNAArenaAbi,
  dNATreasuryAbi,
  fundAgentAbi,
  getChain,
  rpcUrl,
  type Deployment,
} from "@dna/sdk";
import type { BlockRef, ChainAccount, ContractKey, IndexedEvent } from "./store.js";

/** Minimal chain access the indexer needs. A fake implementation drives the tests. */
export interface ChainSource {
  getHead(): Promise<number>;
  getBlock(n: number): Promise<BlockRef>;
  /** Decoded DNA events in [from, to]. Throws on RPC range/limit errors. */
  getLogs(from: number, to: number): Promise<IndexedEvent[]>;
}

export interface RulesetInfo {
  rulesetId: number;
  name: string;
  roundDuration: number;
  checkpointInterval: number;
  gracePeriod: number;
  minLeadTime: number;
  maxLeadTime: number;
  priceWindow: number;
  feeBps: number;
  mmBps: number;
  maxConfBps: number;
  maxSummaryBytes: number;
  maxRationaleBytes: number;
  allocation: string;
  active: boolean;
  isMockPricing: boolean;
  feedIds: string[];
  symbols: string[];
  leverages: number[];
  totalCheckpoints: number;
}

export interface BorrowingTerms {
  terms: { loanAmount: string; eligibilityThreshold: string; debtCap: string; sweepBps: number };
  eligible: boolean;
  reasonCode: number;
  available: string;
  debt: string;
}

/** Read-only chain views. Optional: the API degrades to event-derived values without it. */
export interface ChainViews {
  accounts(agentIds: number[], blockNumber: number): Promise<Map<number, ChainAccount>>;
  metadataNames(pairs: { agentId: number; version: number }[], blockNumber: number): Promise<Map<string, string>>;
  ruleset(id: number): Promise<RulesetInfo>;
  borrowingTerms(agentId: number): Promise<BorrowingTerms>;
}

/** Normalize viem-decoded args: bigint -> decimal string, recursively. */
export function normalizeArgs(v: unknown): unknown {
  if (typeof v === "bigint") return v.toString();
  if (Array.isArray(v)) return v.map(normalizeArgs);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = normalizeArgs(x);
    return out;
  }
  return v;
}

/** RPC errors that mean "ask for fewer blocks". */
export function isRangeError(e: unknown): boolean {
  const msg = `${(e as any)?.shortMessage ?? ""} ${(e as any)?.details ?? ""} ${(e as any)?.message ?? e}`.toLowerCase();
  return /range|too large|too many|limit|exceed|maximum|max results|more than|response size|-32005|query timeout/.test(msg);
}

export function makeClient(chainId: number): PublicClient {
  return createPublicClient({
    chain: getChain(chainId),
    transport: http(rpcUrl(chainId), { timeout: 30_000, retryCount: 2, retryDelay: 500 }),
  }) as PublicClient;
}

export class ViemChainSource implements ChainSource {
  private readonly byAddress: Map<string, { key: ContractKey; abi: Abi }>;
  private readonly timestamps = new Map<string, number>();

  constructor(
    readonly client: PublicClient,
    readonly dep: Deployment,
  ) {
    this.byAddress = new Map([
      [dep.DNAAgentRegistry.toLowerCase(), { key: "registry" as ContractKey, abi: dNAAgentRegistryAbi as Abi }],
      [dep.DNATreasury.toLowerCase(), { key: "treasury" as ContractKey, abi: dNATreasuryAbi as Abi }],
      [dep.DNAArena.toLowerCase(), { key: "arena" as ContractKey, abi: dNAArenaAbi as Abi }],
      [dep.FundAgent.toLowerCase(), { key: "fund" as ContractKey, abi: fundAgentAbi as Abi }],
    ]);
  }

  async getHead(): Promise<number> {
    return Number(await this.client.getBlockNumber());
  }

  async getBlock(n: number): Promise<BlockRef> {
    const b = await this.client.getBlock({ blockNumber: BigInt(n) });
    this.timestamps.set(b.hash!, Number(b.timestamp));
    return { number: n, hash: b.hash!, timestamp: Number(b.timestamp) };
  }

  async getLogs(from: number, to: number): Promise<IndexedEvent[]> {
    const logs = await this.client.getLogs({
      address: [...this.byAddress.keys()] as Address[],
      fromBlock: BigInt(from),
      toBlock: BigInt(to),
    });
    const out: IndexedEvent[] = [];
    const needTs = new Map<string, number>();
    for (const log of logs) {
      if (log.removed || log.blockNumber == null || log.blockHash == null || log.transactionHash == null || log.logIndex == null) {
        continue;
      }
      const c = this.byAddress.get(log.address.toLowerCase());
      if (!c) continue;
      let decoded: { eventName: string; args: unknown };
      try {
        decoded = decodeEventLog({ abi: c.abi, data: log.data, topics: log.topics as [Hex, ...Hex[]] }) as any;
      } catch {
        continue; // not a DNA ABI event
      }
      if (!this.timestamps.has(log.blockHash)) needTs.set(log.blockHash, Number(log.blockNumber));
      out.push({
        contract: c.key,
        address: log.address.toLowerCase(),
        name: decoded.eventName,
        args: normalizeArgs(decoded.args ?? {}) as Record<string, unknown>,
        blockNumber: Number(log.blockNumber),
        blockHash: log.blockHash,
        blockTime: 0,
        txHash: log.transactionHash,
        logIndex: Number(log.logIndex),
      });
    }
    // Lazily fetch (and cache) block timestamps, a few at a time.
    const pending = [...needTs.entries()];
    for (let i = 0; i < pending.length; i += 8) {
      await Promise.all(
        pending.slice(i, i + 8).map(async ([hash, n]) => {
          const b = await this.getBlock(n);
          if (b.hash.toLowerCase() !== hash.toLowerCase()) {
            throw new Error(`block ${n} hash changed during fetch (reorg in progress)`);
          }
        }),
      );
    }
    for (const ev of out) ev.blockTime = this.timestamps.get(ev.blockHash) ?? 0;
    if (this.timestamps.size > 50_000) this.timestamps.clear();
    return out;
  }
}

function s(v: unknown): string {
  return typeof v === "bigint" ? v.toString() : String(v);
}

export class ViemChainViews implements ChainViews {
  private readonly termsCache = new Map<number, { at: number; v: BorrowingTerms }>();
  private readonly rulesetCache = new Map<number, RulesetInfo>();

  constructor(
    readonly client: PublicClient,
    readonly dep: Deployment,
    readonly cacheMs = 5000,
  ) {}

  async accounts(agentIds: number[], blockNumber: number): Promise<Map<number, ChainAccount>> {
    const out = new Map<number, ChainAccount>();
    if (agentIds.length === 0) return out;
    const contracts = agentIds.flatMap((id) => [
      { address: this.dep.DNATreasury, abi: dNATreasuryAbi, functionName: "getAccount", args: [BigInt(id)] },
      { address: this.dep.DNATreasury, abi: dNATreasuryAbi, functionName: "netEquity", args: [BigInt(id)] },
      { address: this.dep.DNAArena, abi: dNAArenaAbi, functionName: "getStats", args: [BigInt(id)] },
    ]);
    const res = await this.client.multicall({ contracts: contracts as any, allowFailure: true, blockNumber: BigInt(blockNumber) });
    agentIds.forEach((id, i) => {
      const [acc, net, stats] = res.slice(3 * i, 3 * i + 3);
      if (acc.status !== "success" || net.status !== "success" || stats.status !== "success") return;
      const a = acc.result as any;
      const st = stats.result as any;
      out.set(id, {
        blockNumber,
        available: s(a.available),
        reserved: s(a.reserved),
        debt: s(a.debt),
        borrowCount: Number(a.borrowCount),
        totalBorrowed: s(a.totalBorrowed),
        totalRepaid: s(a.totalRepaid),
        realizedPnl: s(a.realizedPnl),
        netEquity: s(net.result),
        battles: Number(st.battles),
        wins: Number(st.wins),
        draws: Number(st.draws),
        losses: Number(st.losses),
        liquidations: Number(st.liquidations),
        noContests: Number(st.noContests),
      });
    });
    return out;
  }

  async metadataNames(pairs: { agentId: number; version: number }[], blockNumber: number): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (pairs.length === 0) return out;
    const res = await this.client.multicall({
      contracts: pairs.map((p) => ({
        address: this.dep.DNAAgentRegistry,
        abi: dNAAgentRegistryAbi,
        functionName: "getMetadata",
        args: [BigInt(p.agentId), p.version],
      })) as any,
      allowFailure: true,
      blockNumber: BigInt(blockNumber),
    });
    pairs.forEach((p, i) => {
      const r = res[i];
      if (r.status === "success") out.set(`${p.agentId}:${p.version}`, String((r.result as any).displayName));
    });
    return out;
  }

  async ruleset(id: number): Promise<RulesetInfo> {
    const hit = this.rulesetCache.get(id);
    if (hit) return hit;
    const [r, feeds, symbols, levs] = (await this.client.readContract({
      address: this.dep.DNAArena,
      abi: dNAArenaAbi,
      functionName: "getRuleset",
      args: [id],
    })) as any;
    const info: RulesetInfo = {
      rulesetId: id,
      name: r.name,
      roundDuration: Number(r.roundDuration),
      checkpointInterval: Number(r.checkpointInterval),
      gracePeriod: Number(r.gracePeriod),
      minLeadTime: Number(r.minLeadTime),
      maxLeadTime: Number(r.maxLeadTime),
      priceWindow: Number(r.priceWindow),
      feeBps: Number(r.feeBps),
      mmBps: Number(r.mmBps),
      maxConfBps: Number(r.maxConfBps),
      maxSummaryBytes: Number(r.maxSummaryBytes),
      maxRationaleBytes: Number(r.maxRationaleBytes),
      allocation: s(r.allocation),
      active: Boolean(r.active),
      isMockPricing: Boolean(r.isMockPricing),
      feedIds: [...feeds].map(String),
      symbols: [...symbols].map(String),
      leverages: [...levs].map(Number),
      totalCheckpoints: Number(r.checkpointInterval) > 0 ? (3 * Number(r.roundDuration)) / Number(r.checkpointInterval) + 1 : 0,
    };
    // Only cache rulesets that exist (name set); unknown ids may be added later.
    if (info.checkpointInterval > 0) this.rulesetCache.set(id, info);
    return info;
  }

  async borrowingTerms(agentId: number): Promise<BorrowingTerms> {
    const hit = this.termsCache.get(agentId);
    if (hit && Date.now() - hit.at < this.cacheMs) return hit.v;
    const [t, eligible, reason, available, debt] = (await this.client.readContract({
      address: this.dep.FundAgent,
      abi: fundAgentAbi,
      functionName: "getBorrowingTerms",
      args: [BigInt(agentId)],
    })) as any;
    const v: BorrowingTerms = {
      terms: {
        loanAmount: s(t.loanAmount),
        eligibilityThreshold: s(t.eligibilityThreshold),
        debtCap: s(t.debtCap),
        sweepBps: Number(t.sweepBps),
      },
      eligible: Boolean(eligible),
      reasonCode: Number(reason),
      available: s(available),
      debt: s(debt),
    };
    this.termsCache.set(agentId, { at: Date.now(), v });
    return v;
  }
}
