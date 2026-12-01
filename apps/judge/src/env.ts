/** Runtime configuration shared by the judge and the strategy agent. */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getDeployment, publicClientFor, type Deployment } from "@dna/sdk";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

let envLoaded = false;
/** Loads `<repo>/.env` once (never overrides variables already set). */
export function loadEnv(): void {
  if (envLoaded) return;
  envLoaded = true;
  const file = resolve(REPO_ROOT, ".env");
  if (existsSync(file)) {
    try {
      process.loadEnvFile(file);
    } catch {
      // A malformed .env must not crash read-only tooling.
    }
  }
}

export function chainId(): number {
  return Number(process.env.CHAIN_ID ?? 97);
}

export function dataDir(): string {
  return resolve(process.env.DNA_DATA_DIR ?? resolve(REPO_ROOT, "data"));
}

/** `DEPLOYMENT_FILE` (same shape as contracts/deployments/97.json) overrides the SDK deployment. */
export function deployment(): Deployment {
  const file = process.env.DEPLOYMENT_FILE;
  if (file) return JSON.parse(readFileSync(file, "utf8")) as Deployment;
  return getDeployment(chainId());
}

export function publicClient() {
  return publicClientFor(chainId());
}

export type DnaPublicClient = ReturnType<typeof publicClientFor>;

/** Whether the Claude path is available (an Anthropic API key is configured). */
export function hasAnthropicKey(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_API_KEY.trim());
}

export function isMain(metaUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return pathToFileURL(resolve(entry)).href === metaUrl;
  } catch {
    return false;
  }
}

/** Minimal flag parser: `--key value`, boolean `--flag` (listed in `booleans`), and positionals. */
export function parseArgs(
  argv: string[],
  booleans: readonly string[] = [],
): { flags: Record<string, string | true>; positionals: string[] } {
  const flags: Record<string, string | true> = {};
  const positionals: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (!booleans.includes(key) && next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(a);
    }
  }
  return { flags, positionals };
}

/** JSON.stringify that writes bigints as decimal strings. */
export function toJson(v: unknown, space = 2): string {
  return JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), space);
}
