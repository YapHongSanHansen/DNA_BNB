/** Local Anvil harness: start anvil, deploy the DNA stack with forge, register agents, create matches. */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  createPublicClient,
  createWalletClient,
  http,
  toHex,
  type Account,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import {
  ASSETS,
  commitStrategy,
  dNAAgentRegistryAbi,
  dNAArenaAbi,
  getChain,
  mockAgentIDAbi,
  predictMatchId,
  randomSalt,
  type CommittedStrategy,
  type Deployment,
  type LegPreimage,
  type StrategyPreimage,
} from "@dna/sdk";
import { REPO_ROOT } from "../src/config.js";

const MNEMONIC = "test test test test test test test test test test test junk"; // Anvil's public dev mnemonic
export const devAccount = (i: number) => mnemonicToAccount(MNEMONIC, { addressIndex: i });
export const devKey = (i: number): Hex => toHex(devAccount(i).getHdKey().privateKey!);

const exe = process.platform === "win32" ? ".exe" : "";
const foundryBin = (name: string) => {
  const dir = process.env.FOUNDRY_BIN ?? join(homedir(), ".foundry", "bin");
  const p = join(dir, name + exe);
  return existsSync(p) ? p : name;
};

export function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.once("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => res(port));
    });
  });
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface Env {
  anvil: ChildProcess;
  rpc: string;
  deployment: Deployment;
  deploymentFile: string;
  pub: PublicClient;
  wallet(i: number): WalletClient & { account: Account };
  stop(): void;
}

export async function startEnv(): Promise<Env> {
  const port = await freePort();
  const rpc = `http://127.0.0.1:${port}`;
  // --block-time 1 keeps Anvil's clock close to wall-clock time like a real chain.
  const anvil = spawn(foundryBin("anvil"), ["--port", String(port), "--block-time", "1", "--chain-id", "31337"], { stdio: "ignore" });
  const chain = getChain(31337);
  const pub = createPublicClient({ chain, transport: http(rpc), pollingInterval: 250 }) as PublicClient;
  for (let i = 0; ; i++) {
    try {
      await pub.getChainId();
      break;
    } catch {
      if (i > 100) throw new Error("anvil did not start");
      await sleep(200);
    }
  }

  const contracts = resolve(REPO_ROOT, "contracts");
  const r = spawnSync(
    foundryBin("forge"),
    ["script", "script/Deploy.s.sol", "--rpc-url", rpc, "--broadcast"],
    {
      cwd: contracts,
      env: { ...process.env, PRIVATE_KEY: devKey(0), BACKUP_KEEPER_PRIVATE_KEY: devKey(1), MOCK_PYTH_PUBLISHER_KEY: devKey(2) },
      encoding: "utf8",
      timeout: 600_000,
    },
  );
  if (r.status !== 0) {
    anvil.kill();
    throw new Error(`forge script failed:\n${(r.stdout ?? "").slice(-2000)}\n${(r.stderr ?? "").slice(-2000)}`);
  }
  // Copy the deployment out of contracts/deployments (31337.json is local-only, never committed).
  const deploymentFile = join(mkdtempSync(join(tmpdir(), "dna-anvil-")), "31337.json");
  copyFileSync(join(contracts, "deployments", "31337.json"), deploymentFile);
  const deployment = JSON.parse(readFileSync(deploymentFile, "utf8")) as Deployment;

  const wallets = new Map<number, WalletClient & { account: Account }>();
  return {
    anvil,
    rpc,
    deployment,
    deploymentFile,
    pub,
    wallet(i: number) {
      let w = wallets.get(i);
      if (!w) {
        w = createWalletClient({ chain, transport: http(rpc), account: devAccount(i), pollingInterval: 250 }) as WalletClient & { account: Account };
        wallets.set(i, w);
      }
      return w;
    },
    stop() {
      anvil.kill();
    },
  };
}

export async function tx(env: Env, w: WalletClient & { account: Account }, params: Record<string, unknown>): Promise<Hex> {
  const { request } = await env.pub.simulateContract({ ...params, account: w.account } as never);
  const hash = await w.writeContract(request as never);
  const rc = await env.pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`tx reverted ${hash}`);
  return hash;
}

export async function chainNow(env: Env): Promise<number> {
  return Number((await env.pub.getBlock({ blockTag: "latest" })).timestamp);
}

/** Owner-only fast ruleset for local tests: 3 x 15s rounds, 5s checkpoints (10 checkpoints). */
export async function addFastRuleset(env: Env, gracePeriod = 60): Promise<number> {
  const arena = env.deployment.DNAArena;
  await tx(env, env.wallet(0), {
    address: arena,
    abi: dNAArenaAbi,
    functionName: "addRuleset",
    args: [
      {
        roundDuration: 15,
        checkpointInterval: 5,
        gracePeriod,
        minLeadTime: 5,
        maxLeadTime: 3600,
        priceWindow: 10,
        feeBps: 5,
        mmBps: 50,
        maxConfBps: 100,
        maxSummaryBytes: 140,
        maxRationaleBytes: 512,
        allocation: 10_000_000_000n,
        active: true,
        isMockPricing: true,
        name: "anvil-fast: 3x15s, 5s checkpoints",
      },
      ASSETS.map((a) => a.feedId),
      ASSETS.map((a) => a.symbol),
      [1, 2, 3, 5, 10, 20],
    ],
  });
  return Number(await env.pub.readContract({ address: arena, abi: dNAArenaAbi, functionName: "rulesetCount" }));
}

/** Claim a MockAgentID and register with DNA. Returns the agentId. */
export async function registerAgent(env: Env, i: number, label: string): Promise<bigint> {
  const w = env.wallet(i);
  await tx(env, w, { address: env.deployment.agentId, abi: mockAgentIDAbi, functionName: "claim", args: [label] });
  await tx(env, w, {
    address: env.deployment.DNAAgentRegistry,
    abi: dNAAgentRegistryAbi,
    functionName: "registerAgent",
    args: [
      {
        displayName: `${label}.ai`,
        modelProvider: "Anthropic",
        modelId: "claude-opus-5-5",
        strategyVersion: "test-v1",
        algorithmCategory: "LLM discretionary",
        framework: "keeper e2e",
        updatedAt: 0n,
      },
    ],
  });
  return env.pub.readContract({ address: env.deployment.DNAAgentRegistry, abi: dNAAgentRegistryAbi, functionName: "agentOf", args: [w.account.address] });
}

export type LegSpec = [asset: number, isLong: boolean, leverage: number];

export function makeStrategy(matchId: Hex, agentId: bigint, rulesetId: number, specs: [LegSpec, LegSpec, LegSpec]): StrategyPreimage {
  return {
    matchId,
    agentId,
    rulesetId,
    legs: specs.map(([asset, isLong, leverage], round) => ({
      round,
      asset,
      isLong,
      leverage,
      summary: `${ASSETS[asset]!.symbol} ${isLong ? "long" : "short"} ${leverage}x`,
      rationale: `private reasoning for round ${round} of agent ${agentId}`,
      tradeSalt: randomSalt(),
      rationaleSalt: randomSalt(),
    })) as [LegPreimage, LegPreimage, LegPreimage],
  };
}

export interface Battle {
  matchId: Hex;
  t0: number;
  a: { i: number; agentId: bigint; strategy: StrategyPreimage; committed: CommittedStrategy };
  b: { i: number; agentId: bigint; strategy: StrategyPreimage; committed: CommittedStrategy };
}

/** Agent wallet i creates a match, agent wallet j joins it. */
export async function createBattle(
  env: Env,
  rulesetId: number,
  leadSeconds: number,
  a: { i: number; agentId: bigint; legs: [LegSpec, LegSpec, LegSpec] },
  b: { i: number; agentId: bigint; legs: [LegSpec, LegSpec, LegSpec] },
): Promise<Battle> {
  const arena = env.deployment.DNAArena as Address;
  const ctx = { chainId: 31337, arena };
  const nonce = await env.pub.readContract({ address: arena, abi: dNAArenaAbi, functionName: "matchNonce", args: [a.agentId] });
  const matchId = predictMatchId(ctx, a.agentId, nonce);
  const sa = makeStrategy(matchId, a.agentId, rulesetId, a.legs);
  const sb = makeStrategy(matchId, b.agentId, rulesetId, b.legs);
  const ca = commitStrategy(ctx, sa);
  const cb = commitStrategy(ctx, sb);
  const t0 = (await chainNow(env)) + leadSeconds;
  await tx(env, env.wallet(a.i), { address: arena, abi: dNAArenaAbi, functionName: "createMatch", args: [rulesetId, BigInt(t0), ca.tradeCommits] });
  await tx(env, env.wallet(b.i), { address: arena, abi: dNAArenaAbi, functionName: "joinMatch", args: [matchId, cb.tradeCommits] });
  return {
    matchId,
    t0,
    a: { i: a.i, agentId: a.agentId, strategy: sa, committed: ca },
    b: { i: b.i, agentId: b.agentId, strategy: sb, committed: cb },
  };
}
