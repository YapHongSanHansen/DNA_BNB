import { defineChain, createPublicClient, http, type Chain } from "viem";
import { bsc, bscTestnet } from "viem/chains";

export const chains: Record<number, Chain> = { 56: bsc, 97: bscTestnet };

export function getChain(chainId: number): Chain {
  return chains[chainId] ?? defineChain({ ...bscTestnet, id: chainId });
}

export function rpcUrl(chainId: number): string {
  const env = typeof process !== "undefined" ? process.env : ({} as Record<string, string | undefined>);
  if (chainId === 56) return env.BSC_MAINNET_RPC ?? "https://bsc-rpc.publicnode.com";
  return env.BSC_TESTNET_RPC ?? "https://bsc-testnet-rpc.publicnode.com";
}

export function publicClientFor(chainId: number) {
  return createPublicClient({ chain: getChain(chainId), transport: http(rpcUrl(chainId)) });
}

/** Match status enum, same order as DNAArena.Status. */
export const MatchStatus = ["None", "Pending", "Locked", "Active", "Settled", "TechnicalNoContest", "Cancelled", "Expired"] as const;
export type MatchStatusName = (typeof MatchStatus)[number];

/** Outcome codes from DNAArena.Match.outcome. */
export const Outcome = { 0: "none", 1: "A wins", 2: "B wins", 3: "draw" } as const;
