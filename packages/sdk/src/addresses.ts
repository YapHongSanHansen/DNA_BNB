import type { Address } from "viem";
import testnet from "../../../contracts/deployments/97.json" with { type: "json" };

export interface Deployment {
  chainId: number;
  startBlock: number;
  mockAgentId: boolean;
  mockPyth: boolean;
  owner: Address;
  primaryKeeper: Address;
  backupKeeper: Address;
  agentId: Address;
  pyth: Address;
  DNAPriceOracle: Address;
  DNATreasury: Address;
  DNAAgentRegistry: Address;
  FundAgent: Address;
  DNAArena: Address;
  rulesetSpec: number;
  rulesetDemo: number;
}

export const deployments: Record<number, Deployment> = {
  97: testnet as Deployment,
};

export function getDeployment(chainId: number): Deployment {
  const d = deployments[chainId];
  if (!d) throw new Error(`No DNA deployment for chain ${chainId}`);
  return d;
}

/** Pyth Core feed ids for the MVP whitelist, in ruleset asset-index order. */
export const ASSETS = [
  { index: 0, symbol: "BTC/USD", feedId: "0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43", binance: "BTCUSDT" },
  { index: 1, symbol: "ETH/USD", feedId: "0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace", binance: "ETHUSDT" },
  { index: 2, symbol: "BNB/USD", feedId: "0x2f95862b045670cd22bee3114c39763a4a08beeb663b145d283c31d7d1101c4f", binance: "BNBUSDT" },
  { index: 3, symbol: "SOL/USD", feedId: "0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d", binance: "SOLUSDT" },
] as const satisfies readonly { index: number; symbol: string; feedId: `0x${string}`; binance: string }[];

export const EXPLORER: Record<number, string> = {
  97: "https://testnet.bscscan.com",
  56: "https://bscscan.com",
};
