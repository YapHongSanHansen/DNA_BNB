import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getDeployment, type Deployment } from "@dna/sdk";

/** Repository root: apps/api/src -> ../../.. */
export const REPO_ROOT = resolve(fileURLToPath(new URL("../../../", import.meta.url)));

/** Load `<repo>/.env` into process.env (existing variables win). Silently skipped when absent. */
export function loadDotEnv(): void {
  const file = join(REPO_ROOT, ".env");
  if (!existsSync(file)) return;
  try {
    process.loadEnvFile(file);
  } catch {
    // Malformed .env: ignore, explicit env vars still apply.
  }
}

export interface ApiConfig {
  chainId: number;
  deployment: Deployment;
  dataDir: string;
  dbFile: string;
  confirmations: number;
  indexIntervalMs: number;
  /** Initial and maximum getLogs block range. */
  maxChunk: number;
  /** How many stored block hashes are re-checked when walking back after a hash mismatch. */
  reorgWindow: number;
  port: number;
  keeperUrl: string;
  /** TTL for live chain view reads made by request handlers. */
  viewCacheMs: number;
}

function intEnv(name: string, def: number): number {
  const v = process.env[name];
  if (v === undefined || v === "") return def;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid ${name}: ${v}`);
  return Math.floor(n);
}

export function loadDeployment(chainId: number): Deployment {
  const file = process.env.DEPLOYMENT_FILE;
  if (file) return JSON.parse(readFileSync(file, "utf8")) as Deployment;
  return getDeployment(chainId);
}

export function loadConfig(overrides: Partial<ApiConfig> = {}): ApiConfig {
  const chainId = overrides.chainId ?? intEnv("CHAIN_ID", 97);
  const dataDir = overrides.dataDir ?? resolve(process.env.DNA_DATA_DIR || join(REPO_ROOT, "data"));
  return {
    chainId,
    deployment: overrides.deployment ?? loadDeployment(chainId),
    dataDir,
    dbFile: overrides.dbFile ?? join(dataDir, "api", "index.sqlite"),
    confirmations: overrides.confirmations ?? intEnv("CONFIRMATIONS", 15),
    indexIntervalMs: overrides.indexIntervalMs ?? intEnv("INDEX_INTERVAL_MS", 4000),
    maxChunk: overrides.maxChunk ?? intEnv("INDEX_MAX_CHUNK", 5000),
    reorgWindow: overrides.reorgWindow ?? intEnv("REORG_WINDOW", 128),
    port: overrides.port ?? intEnv("API_PORT", 8788),
    keeperUrl: (overrides.keeperUrl ?? process.env.KEEPER_URL ?? "http://127.0.0.1:8787").replace(/\/+$/, ""),
    viewCacheMs: overrides.viewCacheMs ?? intEnv("VIEW_CACHE_MS", 5000),
  };
}
