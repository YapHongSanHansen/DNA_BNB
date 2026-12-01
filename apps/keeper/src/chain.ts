/** Chain access shared by intake and scheduler: clients, typed reads, and a safe tx sender. */
import {
  createPublicClient,
  createWalletClient,
  http,
  type Account,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { dNAArenaAbi, dNAAgentRegistryAbi, dNAPriceOracleAbi, getChain, mockPythCoreAbi, type Ctx } from "@dna/sdk";
import type { KeeperConfig } from "./config.js";

/** Arena ABI plus oracle/mock-Pyth errors so reverts bubbling up from the oracle decode by name. */
export const arenaAbi = [
  ...dNAArenaAbi,
  ...dNAPriceOracleAbi.filter((x) => x.type === "error"),
  ...mockPythCoreAbi.filter((x) => x.type === "error"),
] as const;

export type OnchainMatch = Awaited<ReturnType<Chain["getMatch"]>>;
export type OnchainRuleset = Awaited<ReturnType<Chain["getRuleset"]>>;

export interface RulesetInfo {
  id: number;
  roundDuration: number;
  checkpointInterval: number;
  gracePeriod: number;
  maxSummaryBytes: number;
  maxRationaleBytes: number;
  perRound: number;
  /** Index of the final checkpoint; checkpoints run k = 0..lastK (lastK + 1 in total). */
  lastK: number;
  feedIds: Hex[];
  leverages: number[];
}

export class Chain {
  readonly pub: PublicClient;
  readonly wallet: WalletClient;
  readonly account: Account;
  readonly arena: Address;
  readonly registry: Address;
  readonly oracle: Address;
  readonly ctx: Ctx;
  private readonly rulesets = new Map<number, RulesetInfo>();

  constructor(cfg: KeeperConfig) {
    const chain = getChain(cfg.chainId);
    const pollingInterval = cfg.chainId === 31337 ? 250 : 1000;
    this.pub = createPublicClient({ chain, transport: http(cfg.rpcUrl), pollingInterval }) as PublicClient;
    this.account = privateKeyToAccount(cfg.privateKey);
    this.wallet = createWalletClient({ chain, transport: http(cfg.rpcUrl), account: this.account, pollingInterval });
    this.arena = cfg.deployment.DNAArena;
    this.registry = cfg.deployment.DNAAgentRegistry;
    this.oracle = cfg.deployment.DNAPriceOracle;
    this.ctx = { chainId: cfg.chainId, arena: this.arena };
  }

  async now(): Promise<number> {
    const b = await this.pub.getBlock({ blockTag: "latest" });
    return Number(b.timestamp);
  }

  getMatch(matchId: Hex) {
    return this.pub.readContract({ address: this.arena, abi: dNAArenaAbi, functionName: "getMatch", args: [matchId] });
  }

  getLeg(matchId: Hex, side: number, round: number) {
    return this.pub.readContract({ address: this.arena, abi: dNAArenaAbi, functionName: "getLeg", args: [matchId, side, round] });
  }

  getRuleset(id: number) {
    return this.pub.readContract({ address: this.arena, abi: dNAArenaAbi, functionName: "getRuleset", args: [id] });
  }

  /** Rulesets are immutable once added, so they are cached forever. */
  async ruleset(id: number): Promise<RulesetInfo> {
    const hit = this.rulesets.get(id);
    if (hit) return hit;
    const [r, feeds, , levs] = await this.getRuleset(id);
    if (r.checkpointInterval === 0) throw new Error(`ruleset ${id} does not exist`);
    const perRound = r.roundDuration / r.checkpointInterval;
    const info: RulesetInfo = {
      id,
      roundDuration: r.roundDuration,
      checkpointInterval: r.checkpointInterval,
      gracePeriod: r.gracePeriod,
      maxSummaryBytes: r.maxSummaryBytes,
      maxRationaleBytes: r.maxRationaleBytes,
      perRound,
      lastK: 3 * perRound,
      feedIds: [...feeds],
      leverages: [...levs],
    };
    this.rulesets.set(id, info);
    return info;
  }

  async matchCount(): Promise<number> {
    return Number(await this.pub.readContract({ address: this.arena, abi: dNAArenaAbi, functionName: "matchCount" }));
  }

  matchIdAt(i: number) {
    return this.pub.readContract({ address: this.arena, abi: dNAArenaAbi, functionName: "matchIds", args: [BigInt(i)] });
  }

  walletOf(agentId: bigint) {
    return this.pub.readContract({ address: this.registry, abi: dNAAgentRegistryAbi, functionName: "walletOf", args: [agentId] });
  }

  keepers(): Promise<[Address, Address]> {
    return Promise.all([
      this.pub.readContract({ address: this.arena, abi: dNAArenaAbi, functionName: "primaryKeeper" }),
      this.pub.readContract({ address: this.arena, abi: dNAArenaAbi, functionName: "backupKeeper" }),
    ]);
  }

  quoteFee(updates: readonly Hex[]) {
    return this.pub.readContract({ address: this.oracle, abi: dNAPriceOracleAbi, functionName: "quoteUpdateFee", args: [updates] });
  }

  /** Simulate (to surface the revert reason without spending gas), send, and wait for inclusion. */
  async send(functionName: string, args: readonly unknown[], value?: bigint): Promise<Hex> {
    // The function name is dynamic, so viem's literal typing is relaxed here on purpose.
    const { request } = await this.pub.simulateContract({
      address: this.arena,
      abi: arenaAbi,
      functionName,
      args,
      account: this.account,
      value,
    } as never);
    const hash = await this.wallet.writeContract(request as never);
    const rcpt = await this.pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
    if (rcpt.status !== "success") throw new Error(`${functionName} tx ${hash} reverted on-chain`);
    return hash;
  }
}
