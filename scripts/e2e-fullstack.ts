/**
 * Full-stack live check on BSC testnet. Requires the services to be running:
 *   KEEPER_ROLE=backup  npm run start -w @dna/keeper   (8789)
 *   KEEPER_ROLE=primary npm run start -w @dna/keeper   (8787)
 *   npm run start -w @dna/api                          (8788)
 *
 *   npx tsx scripts/e2e-fullstack.ts [--ruleset 2]
 *
 * Flow: strategy agent proposes (Claude Opus 5.5 if ANTHROPIC_API_KEY, else labelled heuristic) ->
 * agent wallets commit on-chain -> preimages go through the API proxy to the primary keeper,
 * which replicates to the backup -> keepers lock, advance every checkpoint, settle -> Judge.ai
 * reviews -> agent A proposes its next strategy version from the feedback.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  dNAArenaAbi,
  dNAAgentRegistryAbi,
  getDeployment,
  getChain,
  rpcUrl,
  publicClientFor,
  commitStrategy,
  formatUsdt,
  EXPLORER,
  type StrategyPreimage,
} from "../packages/sdk/src/index.js";
import { submitStrategy } from "../apps/keeper/src/client.js";

const root = resolve(import.meta.dirname, "..");
for (const line of readFileSync(resolve(root, ".env"), "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !process.env[m[1]!]) process.env[m[1]!] = m[2]!;
}
const API = process.env.API_URL ?? "http://127.0.0.1:8788";
const KEEPER = process.env.KEEPER_URL ?? "http://127.0.0.1:8787";
const rulesetId = Number(process.argv.includes("--ruleset") ? process.argv[process.argv.indexOf("--ruleset") + 1] : 2);
const CHAIN_ID = 97;
const dep = getDeployment(CHAIN_ID);
const chain = getChain(CHAIN_ID);
const pub = publicClientFor(CHAIN_ID);
const ctx = { chainId: CHAIN_ID, arena: dep.DNAArena };
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const wallet = (k: string) =>
  createWalletClient({ account: privateKeyToAccount(process.env[k] as Hex), chain, transport: http(rpcUrl(CHAIN_ID)) });
const A = wallet("E2E_AGENT_A_KEY");
const B = wallet("E2E_AGENT_B_KEY");
const tsxCli = resolve(root, "node_modules/tsx/dist/cli.mjs");

function judgeCli(args: string[]): string {
  return execFileSync(process.execPath, [tsxCli, ...args], { cwd: resolve(root, "apps/judge"), encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}

function propose(agentId: bigint, matchId?: Hex): { view: any; preimage: StrategyPreimage } {
  const out = judgeCli(["src/agent.ts", "--agent", agentId.toString(), "--ruleset", String(rulesetId), ...(matchId ? ["--match", matchId] : [])]);
  const view = JSON.parse(out);
  const raw = JSON.parse(readFileSync(resolve(root, "data/agents", agentId.toString(), "preimages", `${view.matchId.toLowerCase()}.json`), "utf8"));
  return { view, preimage: { ...raw, agentId: BigInt(raw.agentId) } };
}

async function send(label: string, w: typeof A, req: object) {
  const { request } = await pub.simulateContract({ ...req, account: w.account } as never);
  const hash = await w.writeContract(request as never);
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${label} reverted`);
  log(`✓ ${label} ${EXPLORER[CHAIN_ID]}/tx/${hash}`);
}

async function getJson(url: string) {
  const r = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  return { status: r.status, body: (await r.json()) as any };
}

async function main() {
  const health = await Promise.all([getJson(`${KEEPER}/health`), getJson(`http://127.0.0.1:8789/health`), getJson(`${API}/health`)]);
  log("services:", health.map((h) => `${h.status}`).join(" "), `keeper=${health[0].body.address} backup=${health[1].body.address} api.indexedBlock=${health[2].body.indexedBlock}`);

  const agentA = await pub.readContract({ address: dep.DNAAgentRegistry, abi: dNAAgentRegistryAbi, functionName: "agentOf", args: [A.account.address] });
  const agentB = await pub.readContract({ address: dep.DNAAgentRegistry, abi: dNAAgentRegistryAbi, functionName: "agentOf", args: [B.account.address] });
  if (!agentA || !agentB) throw new Error("run scripts/e2e-battle.ts once first to register the agents");

  // 1. Strategy agent proposals
  const pa = propose(agentA);
  log(`A #${agentA} ${pa.view.mode}/${pa.view.model} ${pa.view.strategyVersion}: ${pa.view.legs.map((l: any) => `${l.symbol} ${l.isLong ? "L" : "S"}${l.leverage}x`).join(", ")}`);
  const matchId = pa.preimage.matchId;
  const pb = propose(agentB, matchId);
  log(`B #${agentB} ${pb.view.mode}/${pb.view.model} ${pb.view.strategyVersion}: ${pb.view.legs.map((l: any) => `${l.symbol} ${l.isLong ? "L" : "S"}${l.leverage}x`).join(", ")}`);

  // 2. Commit on-chain
  const [r] = await pub.readContract({ address: dep.DNAArena, abi: dNAArenaAbi, functionName: "getRuleset", args: [rulesetId] });
  const t0 = (await pub.getBlock()).timestamp + BigInt(r.minLeadTime) + 60n;
  const cA = commitStrategy(ctx, pa.preimage);
  const cB = commitStrategy(ctx, pb.preimage);
  await send("A createMatch", A, { address: dep.DNAArena, abi: dNAArenaAbi, functionName: "createMatch", args: [rulesetId, t0, cA.tradeCommits] });
  await send("B joinMatch", B, { address: dep.DNAArena, abi: dNAArenaAbi, functionName: "joinMatch", args: [matchId, cB.tradeCommits] });

  // 3. Preimage intake via the API proxy -> primary keeper -> backup replication
  for (const [side, w, p] of [[0, A, pa.preimage], [1, B, pb.preimage]] as const) {
    const res = await submitStrategy(API, w, p, side, { chainId: CHAIN_ID });
    log(`intake side ${side}: HTTP ${res.httpStatus} ${res.body.status}${res.body.errors ? " " + res.body.errors.join("; ") : ""}`);
    if (res.body.status !== "ready") throw new Error("intake failed");
  }

  // 4. Keepers drive the battle; watch through the API
  let last = "";
  for (;;) {
    const k = await getJson(`${KEEPER}/v1/battles/${matchId}`).catch(() => null);
    const line = k ? `keeper: ${k.body.status} checkpoints ${k.body.nextCheckpoint}/${k.body.totalCheckpoints + 0}` : "keeper: ?";
    if (line !== last) log(line), (last = line);
    if (k?.body.status === "Settled" || k?.body.status === "TechnicalNoContest") break;
    await sleep(5000);
  }
  // wait for the indexer to catch up
  let battle: any;
  for (let i = 0; i < 60; i++) {
    const b = await getJson(`${API}/v1/battles/${matchId}`);
    if (b.status === 200 && b.body.data.status === "Settled") { battle = b.body.data; break; }
    await sleep(5000);
  }
  if (!battle) throw new Error("API never reported the battle as settled");
  log(`API: ${battle.status} outcome=${battle.outcome} checkpoints=${battle.checkpoints.length} A=${formatUsdt(BigInt(battle.sides[0].finalEquity))} B=${formatUsdt(BigInt(battle.sides[1].finalEquity))}`);

  // 5. Judge.ai
  judgeCli(["src/judge.ts", matchId]);
  const fb = await getJson(`${API}/v1/battles/${matchId}/feedback`);
  for (const rep of fb.body.data) log(`judge side ${rep.side} [${rep.status}/${rep.model}] ${rep.outcome}: ${rep.proposedChange}`);

  // 6. Improvement loop: A proposes its next version, informed by the review
  const next = JSON.parse(judgeCli(["src/agent.ts", "--agent", agentA.toString(), "--ruleset", String(rulesetId), "--no-write"]));
  log(`A next version ${next.strategyVersion} basedOnReports=${JSON.stringify(next.basedOnReports)} hypothesis: ${next.hypothesis}`);
  log(`DONE match ${matchId}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
