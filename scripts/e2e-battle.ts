/**
 * Live end-to-end battle on BSC testnet, driven directly against the deployed contracts.
 *
 *   npx tsx scripts/e2e-battle.ts [--ruleset 2]
 *
 * Uses keys from the repo-root .env: PRIVATE_KEY (primary keeper + funder),
 * BACKUP_KEEPER_PRIVATE_KEY, MOCK_PYTH_PUBLISHER_KEY, E2E_AGENT_A_KEY, E2E_AGENT_B_KEY.
 * Prices: public 1-second candles signed by the disclosed mock Pyth publisher (testnet only).
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import {
  createWalletClient,
  http,
  parseEther,
  formatEther,
  type Hex,
  type WalletClient,
  type Account,
  type Chain,
  type Transport,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  dNAArenaAbi,
  dNAAgentRegistryAbi,
  dNATreasuryAbi,
  mockAgentIDAbi,
  getDeployment,
  getChain,
  rpcUrl,
  publicClientFor,
  commitStrategy,
  predictMatchId,
  readinessDigest,
  randomSalt,
  toLegInput,
  toRationaleInputs,
  testnetObservations,
  signMockUpdates,
  formatUsdt,
  formatPrice,
  ASSETS,
  MatchStatus,
  EXPLORER,
  type LegPreimage,
  type CommittedStrategy,
} from "../packages/sdk/src/index.js";

// ---------------------------------------------------------------- env
const root = resolve(import.meta.dirname, "..");
for (const line of readFileSync(resolve(root, ".env"), "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !process.env[m[1]!]) process.env[m[1]!] = m[2]!;
}
const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`missing ${k} in .env`);
  return v as Hex;
};
const rulesetId = Number(process.argv.includes("--ruleset") ? process.argv[process.argv.indexOf("--ruleset") + 1] : 2);

const CHAIN_ID = 97;
const dep = getDeployment(CHAIN_ID);
const chain = getChain(CHAIN_ID);
const pub = publicClientFor(CHAIN_ID);
const ctx = { chainId: CHAIN_ID, arena: dep.DNAArena };
const tx = (h: Hex) => `${EXPLORER[CHAIN_ID]}/tx/${h}`;

type WC = WalletClient<Transport, Chain, Account>;
const wallet = (pk: Hex): WC =>
  createWalletClient({ account: privateKeyToAccount(pk), chain, transport: http(rpcUrl(CHAIN_ID)) });

const keeper = wallet(need("PRIVATE_KEY"));
const backup = privateKeyToAccount(need("BACKUP_KEEPER_PRIVATE_KEY"));
const publisher = privateKeyToAccount(need("MOCK_PYTH_PUBLISHER_KEY"));
const agentA = wallet(need("E2E_AGENT_A_KEY"));
const agentB = wallet(need("E2E_AGENT_B_KEY"));

const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function send(label: string, w: WC, req: Parameters<WC["writeContract"]>[0]): Promise<Hex> {
  const { request } = await pub.simulateContract({ ...(req as object), account: w.account } as never);
  const hash = await w.writeContract(request as never);
  const rcpt = await pub.waitForTransactionReceipt({ hash });
  if (rcpt.status !== "success") throw new Error(`${label} reverted: ${tx(hash)}`);
  log(`✓ ${label}  gas=${rcpt.gasUsed}  ${tx(hash)}`);
  return hash;
}

// ---------------------------------------------------------------- setup agents
async function ensureFunded(w: WC) {
  const bal = await pub.getBalance({ address: w.account.address });
  if (bal < parseEther("0.004")) {
    const hash = await keeper.sendTransaction({ to: w.account.address, value: parseEther("0.01") });
    await pub.waitForTransactionReceipt({ hash });
    log(`funded ${w.account.address} with 0.01 tBNB`);
  }
}

async function ensureAgent(w: WC, label: string, strategyVersion: string): Promise<bigint> {
  await ensureFunded(w);
  const held = await pub.readContract({ address: dep.agentId, abi: mockAgentIDAbi, functionName: "balanceOf", args: [w.account.address] });
  if (held === 0n) {
    await send(`${label}: claim mock Agent ID ${label}.ai`, w, {
      address: dep.agentId, abi: mockAgentIDAbi, functionName: "claim", args: [label],
    } as never);
  }
  let id = await pub.readContract({ address: dep.DNAAgentRegistry, abi: dNAAgentRegistryAbi, functionName: "agentOf", args: [w.account.address] });
  if (id === 0n) {
    await send(`${label}: registerAgent`, w, {
      address: dep.DNAAgentRegistry, abi: dNAAgentRegistryAbi, functionName: "registerAgent",
      args: [{
        displayName: `${label}.ai`, modelProvider: "Anthropic", modelId: "claude-opus-5-5",
        strategyVersion, algorithmCategory: "LLM discretionary", framework: "DNA e2e script", updatedAt: 0n,
      }],
    } as never);
    id = await pub.readContract({ address: dep.DNAAgentRegistry, abi: dNAAgentRegistryAbi, functionName: "agentOf", args: [w.account.address] });
  }
  return id;
}

function legs(spec: [number, boolean, number, string, string][]): [LegPreimage, LegPreimage, LegPreimage] {
  return spec.map(([asset, isLong, leverage, summary, rationale], i) => ({
    round: i as 0 | 1 | 2, asset, isLong, leverage, summary, rationale,
    tradeSalt: randomSalt(), rationaleSalt: randomSalt(),
  })) as [LegPreimage, LegPreimage, LegPreimage];
}

// ---------------------------------------------------------------- main
async function main() {
  log(`DNA e2e on chain ${CHAIN_ID}, arena ${dep.DNAArena}, ruleset ${rulesetId}`);
  const [r, feeds, symbols, levs] = await pub.readContract({ address: dep.DNAArena, abi: dNAArenaAbi, functionName: "getRuleset", args: [rulesetId] });
  log(`ruleset "${r.name}" rounds=${r.roundDuration}s checkpoints=${r.checkpointInterval}s leverage=${levs.join("/")}x mockPricing=${r.isMockPricing}`);

  const a = await ensureAgent(agentA, "dna-alpha", "momentum-v1");
  const b = await ensureAgent(agentB, "dna-beta", "meanrev-v1");
  log(`agents: A=#${a} B=#${b}`);
  for (const id of [a, b]) {
    const busy = await pub.readContract({ address: dep.DNAArena, abi: dNAArenaAbi, functionName: "activeMatchOf", args: [id] });
    if (busy !== "0x0000000000000000000000000000000000000000000000000000000000000000") throw new Error(`agent #${id} already seated in ${busy}`);
  }

  const maxLev = Math.max(...levs);
  const sA = legs([
    [0, true, Math.min(maxLev, 10), "BTC momentum long", "Trend continuation on BTC; size moderate leverage, exit at round close."],
    [1, false, Math.min(maxLev, 5), "ETH relative-weakness short", "ETH lagging BTC intraday; short the laggard."],
    [3, true, Math.min(maxLev, 3), "SOL high-beta long", "Roll profit into higher-beta SOL with lower leverage."],
  ]);
  const sB = legs([
    [1, true, 2, "ETH mean-reversion long", "Fade short-term ETH weakness."],
    [2, false, 3, "BNB fade", "BNB extended vs majors; small short."],
    [0, true, 1, "BTC low-risk close", "Finish with an unlevered BTC long to protect equity."],
  ]);

  const nonce = await pub.readContract({ address: dep.DNAArena, abi: dNAArenaAbi, functionName: "matchNonce", args: [a] });
  const matchId = predictMatchId(ctx, a, nonce);
  const cA: CommittedStrategy = commitStrategy(ctx, { matchId, agentId: a, rulesetId, legs: sA });
  const cB: CommittedStrategy = commitStrategy(ctx, { matchId, agentId: b, rulesetId, legs: sB });
  const head = await pub.getBlock();
  const t0 = head.timestamp + BigInt(r.minLeadTime) + 45n;
  log(`matchId ${matchId}  T0 in ${Number(t0 - head.timestamp)}s`);

  const createTx = await send("A: createMatch", agentA, {
    address: dep.DNAArena, abi: dNAArenaAbi, functionName: "createMatch", args: [rulesetId, t0, cA.tradeCommits],
  } as never);
  const joinTx = await send("B: joinMatch", agentB, {
    address: dep.DNAArena, abi: dNAArenaAbi, functionName: "joinMatch", args: [matchId, cB.tradeCommits],
  } as never);

  // Readiness receipts from both keepers (they would have validated the preimages).
  const sig = async (acct: Account, agentId: bigint, c: CommittedStrategy) =>
    acct.signMessage!({ message: { raw: readinessDigest(ctx, matchId, agentId, c.tradeCommits, rulesetId, t0) } });
  const sigs = [
    await sig(keeper.account, a, cA), await sig(backup, a, cA),
    await sig(keeper.account, b, cB), await sig(backup, b, cB),
  ] as const;
  const lockTx = await send("keeper: lockMatch (4 readiness receipts)", keeper, {
    address: dep.DNAArena, abi: dNAArenaAbi, functionName: "lockMatch", args: [matchId, sigs],
  } as never);

  const perRound = r.roundDuration / r.checkpointInterval;
  const total = 3 * perRound;
  const checkpointTxs: Hex[] = [];
  for (let k = 0; k <= total; k++) {
    const t = Number(t0) + k * r.checkpointInterval;
    while (Date.now() / 1000 < t + 3) await sleep(500);
    // chain time must also have reached t
    while ((await pub.getBlock()).timestamp < BigInt(t)) await sleep(1000);
    const obs = await testnetObservations(feeds as Hex[], t);
    const updates = await signMockUpdates(pub, dep.pyth, publisher, obs, t);
    const reveal = k % perRound === 0 && k < total;
    const round = (k / perRound) as 0 | 1 | 2;
    const legInputs = reveal ? [toLegInput(0, cA, round), toLegInput(1, cB, round)] : [];
    const h = await send(`checkpoint ${k}/${total}${reveal ? ` + reveal round ${round}` : ""}`, keeper, {
      address: dep.DNAArena, abi: dNAArenaAbi, functionName: "advance", args: [matchId, legInputs, [updates]],
    } as never);
    checkpointTxs.push(h);
    const m = await pub.readContract({ address: dep.DNAArena, abi: dNAArenaAbi, functionName: "getMatch", args: [matchId] });
    const px = obs.map((o, i) => `${symbols[i]} ${formatPrice(o.price)}`).join(" | ");
    log(`   ${px}`);
    for (const s of [0, 1] as const) {
      const sd = m.sides[s];
      log(`   side ${"AB"[s]}: balance ${formatUsdt(sd.balance)}${sd.open ? ` open ${symbols[sd.asset]} ${sd.isLong ? "long" : "short"} ${sd.leverage}x @${formatPrice(sd.entryPrice)}` : ""}${sd.liquidated ? " LIQUIDATED" : ""}`);
    }
  }

  const settleTx = await send("settle + publish rationale", keeper, {
    address: dep.DNAArena, abi: dNAArenaAbi, functionName: "settle",
    args: [matchId, [...toRationaleInputs(0, cA), ...toRationaleInputs(1, cB)]],
  } as never);

  const m = await pub.readContract({ address: dep.DNAArena, abi: dNAArenaAbi, functionName: "getMatch", args: [matchId] });
  const accA = await pub.readContract({ address: dep.DNATreasury, abi: dNATreasuryAbi, functionName: "getAccount", args: [a] });
  const accB = await pub.readContract({ address: dep.DNATreasury, abi: dNATreasuryAbi, functionName: "getAccount", args: [b] });
  const outcome = ["none", "A wins", "B wins", "draw"][m.outcome];
  log(`RESULT status=${MatchStatus[m.status]} outcome=${outcome}`);
  log(`  A #${a}: final ${formatUsdt(m.sides[0].balance)} vUSDT, treasury available ${formatUsdt(accA.available)}, liquidated=${m.sides[0].liquidated}`);
  log(`  B #${b}: final ${formatUsdt(m.sides[1].balance)} vUSDT, treasury available ${formatUsdt(accB.available)}, liquidated=${m.sides[1].liquidated}`);
  const bal = await pub.getBalance({ address: keeper.account.address });
  log(`keeper tBNB left: ${formatEther(bal)}`);

  mkdirSync(resolve(root, "data/e2e"), { recursive: true });
  const out = {
    chainId: CHAIN_ID, arena: dep.DNAArena, matchId, rulesetId, t0: t0.toString(),
    status: MatchStatus[m.status], outcome,
    agents: { A: a.toString(), B: b.toString() },
    final: { A: m.sides[0].balance.toString(), B: m.sides[1].balance.toString() },
    txs: { createTx, joinTx, lockTx, checkpointTxs, settleTx },
    mockPriced: r.isMockPricing,
  };
  writeFileSync(resolve(root, `data/e2e/${matchId}.json`), JSON.stringify(out, null, 2));
  log(`wrote data/e2e/${matchId}.json`);
  if (m.status !== 4) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
