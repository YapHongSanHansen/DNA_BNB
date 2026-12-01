import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Hex } from "viem";
import { getDeployment, rpcUrl, type Deployment } from "@dna/sdk";

export type Role = "primary" | "backup";
export type PriceSource = "hermes" | "mock-public" | "synthetic";

export interface KeeperConfig {
  role: Role;
  privateKey: Hex;
  chainId: number;
  rpcUrl: string;
  deployment: Deployment;
  port: number;
  host: string;
  backupUrl: string;
  dataDir: string; // the keeper's own directory (DNA_DATA_DIR/keeper-<role>)
  storageKey: string; // hex
  priceDelaySeconds: number;
  backupDelaySeconds: number;
  priceSource: PriceSource;
  mockPublisherKey?: Hex;
  pythApiKey?: string;
  tickMs: number;
  maxCheckpointsPerTx: number;
  /** Silence the JSON-line logger (tests). */
  quiet?: boolean;
}

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const num = (v: string | undefined, d: number) => (v === undefined || v === "" ? d : Number(v));

export function loadDeployment(chainId: number, file?: string): Deployment {
  if (file) {
    const d = JSON.parse(readFileSync(file, "utf8")) as Deployment;
    if (Number(d.chainId) !== chainId) throw new Error(`DEPLOYMENT_FILE chainId ${d.chainId} != CHAIN_ID ${chainId}`);
    return d;
  }
  return getDeployment(chainId);
}

export function choosePriceSource(chainId: number, requested?: string): PriceSource {
  if (requested === "synthetic") {
    if (chainId !== 31337) throw new Error("PRICE_SOURCE=synthetic is only allowed on a local Anvil chain (31337)");
    return "synthetic";
  }
  if (requested && requested !== "auto") throw new Error(`unknown PRICE_SOURCE ${requested}`);
  return chainId === 56 ? "hermes" : "mock-public";
}

/** Load the repo-root .env (if present) without overriding variables already set. */
export function loadDotEnv(path = resolve(REPO_ROOT, ".env")) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || process.env[m[1]!] !== undefined) continue;
    process.env[m[1]!] = m[2]!.replace(/^(['"])(.*)\1$/, "$2");
  }
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): KeeperConfig {
  const role = (env.KEEPER_ROLE ?? "primary") as Role;
  if (role !== "primary" && role !== "backup") throw new Error("KEEPER_ROLE must be primary or backup");
  const privateKey = (role === "primary" ? env.PRIVATE_KEY : env.BACKUP_KEEPER_PRIVATE_KEY) as Hex | undefined;
  if (!privateKey) throw new Error(`${role === "primary" ? "PRIVATE_KEY" : "BACKUP_KEEPER_PRIVATE_KEY"} is required`);
  const chainId = num(env.CHAIN_ID, 97);
  const priceSource = choosePriceSource(chainId, env.PRICE_SOURCE);
  const dataRoot = env.DNA_DATA_DIR ? resolve(env.DNA_DATA_DIR) : resolve(REPO_ROOT, "data");
  const key = (k: string | undefined) => (k ? ((k.startsWith("0x") ? k : `0x${k}`) as Hex) : undefined);
  return {
    role,
    privateKey: key(privateKey)!,
    chainId,
    rpcUrl: rpcUrl(chainId),
    deployment: loadDeployment(chainId, env.DEPLOYMENT_FILE),
    port: num(env.KEEPER_PORT, role === "primary" ? 8787 : 8789),
    host: env.KEEPER_HOST ?? "127.0.0.1",
    backupUrl: env.BACKUP_KEEPER_URL ?? "http://127.0.0.1:8789",
    dataDir: resolve(dataRoot, `keeper-${role}`),
    storageKey: env.KEEPER_STORAGE_KEY ?? "",
    priceDelaySeconds: num(env.PRICE_DELAY_SECONDS, 3),
    backupDelaySeconds: num(env.BACKUP_DELAY_SECONDS, 20),
    priceSource,
    mockPublisherKey: key(env.MOCK_PYTH_PUBLISHER_KEY),
    pythApiKey: env.PYTH_API_KEY || undefined,
    tickMs: num(env.KEEPER_TICK_MS, 1000),
    maxCheckpointsPerTx: num(env.MAX_CHECKPOINTS_PER_TX, 8),
  };
}
