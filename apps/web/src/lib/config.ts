import { getDeployment, EXPLORER, type Ctx } from "@dna/sdk";

/**
 * Runtime configuration. Works in the browser (Vite `import.meta.env`) and in Node scripts
 * (tsx, where `import.meta.env` is undefined and `process.env` is used instead).
 */
type Env = Record<string, string | undefined>;
const viteEnv: Env = ((import.meta as unknown as { env?: Env }).env ?? {}) as Env;
const nodeEnv: Env = typeof process !== "undefined" && process.env ? (process.env as Env) : {};
const env = (k: string): string | undefined => viteEnv[k] || nodeEnv[k] || undefined; // empty = unset

export const CHAIN_ID = 97;
export const deployment = getDeployment(CHAIN_ID);
export const ctx: Ctx = { chainId: CHAIN_ID, arena: deployment.DNAArena };

export const API_URL = (env("VITE_API_URL") ?? "http://127.0.0.1:8788").replace(/\/+$/, "");
export const RPC_URL = env("VITE_BSC_TESTNET_RPC");

export const EXPLORER_URL = EXPLORER[CHAIN_ID]!;
export const txUrl = (hash: string) => `${EXPLORER_URL}/tx/${hash}`;
export const addressUrl = (addr: string) => `${EXPLORER_URL}/address/${addr}`;

export const IS_TESTNET = CHAIN_ID === 97;

/** BSC testnet parameters for wallet_addEthereumChain. */
export const ADD_CHAIN_PARAMS = {
  chainId: "0x61",
  chainName: "BNB Smart Chain Testnet",
  nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
  rpcUrls: ["https://bsc-testnet-rpc.publicnode.com", "https://data-seed-prebsc-1-s1.bnbchain.org:8545"],
  blockExplorerUrls: [EXPLORER_URL],
};

/** API polling cadence for live views. */
export const POLL_MS = 4000;
