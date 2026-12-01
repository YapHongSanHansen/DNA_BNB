/**
 * End-to-end keeper test against a local Anvil chain (never testnet).
 *  1. primary + backup lock, advance through every checkpoint and settle a battle
 *  2. primary is killed right after lock; the backup finishes alone (with batched catch-up)
 *  3. both keepers vanish after lock; after the grace period a fresh keeper with no
 *     preimages performs technical closeout (finalizeExpired -> TechnicalNoContest)
 *
 * Needs Foundry (anvil + forge, default ~/.foundry/bin or FOUNDRY_BIN).
 * Prices are synthetic (deterministic, signed by the mock publisher) unless
 * KEEPER_TEST_PRICE_SOURCE=mock-public, which uses the real public 1s candles like testnet.
 * KEEPER_TEST_RULESET=2 runs scenario 1 on the deployed demo ruleset (2-min rounds, ~7 min).
 * KEEPER_TEST_ONLY=main runs scenario 1 alone.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { recoverMessageAddress, type Hex } from "viem";
import { dNAArenaAbi, MatchStatus, readinessDigest } from "@dna/sdk";
import { createKeeper, type Keeper } from "../src/keeper.js";
import type { KeeperConfig, PriceSource, Role } from "../src/config.js";
import { submitStrategy } from "../src/client.js";
import { addFastRuleset, chainNow, createBattle, devKey, freePort, registerAgent, sleep, startEnv, type Battle, type Env, type LegSpec } from "./anvil.js";

const PRICE_SOURCE = (process.env.KEEPER_TEST_PRICE_SOURCE ?? "synthetic") as PriceSource;
const PRICE_DELAY = PRICE_SOURCE === "synthetic" ? 2 : 3;
const verbose = !!process.env.KEEPER_TEST_VERBOSE;
const onlyMain = process.env.KEEPER_TEST_ONLY === "main";

let env: Env;
let fastRuleset: number;
const keepers: Keeper[] = [];

before(async () => {
  env = await startEnv();
  fastRuleset = await addFastRuleset(env);
});

after(async () => {
  await Promise.all(keepers.map((k) => k.stop().catch(() => {})));
  env?.stop();
});

async function keeperPair(backupDelaySeconds: number, opts: { primaryOnly?: boolean } = {}) {
  const dataRoot = mkdtempSync(join(tmpdir(), "dna-keeper-data-"));
  const storageKey = randomBytes(32).toString("hex");
  const [pPort, bPort] = [await freePort(), await freePort()];
  const cfg = (role: Role): KeeperConfig => ({
    role,
    privateKey: devKey(role === "primary" ? 0 : 1),
    chainId: 31337,
    rpcUrl: env.rpc,
    deployment: env.deployment,
    port: role === "primary" ? pPort : bPort,
    host: "127.0.0.1",
    backupUrl: `http://127.0.0.1:${bPort}`,
    dataDir: join(dataRoot, `keeper-${role}`),
    storageKey,
    priceDelaySeconds: PRICE_DELAY,
    backupDelaySeconds,
    priceSource: PRICE_SOURCE,
    mockPublisherKey: devKey(2),
    tickMs: 400,
    maxCheckpointsPerTx: 8,
    quiet: !verbose,
  });
  const primary = createKeeper(cfg("primary"));
  await primary.start();
  keepers.push(primary);
  let backup: Keeper | undefined;
  if (!opts.primaryOnly) {
    backup = createKeeper(cfg("backup"));
    await backup.start();
    keepers.push(backup);
  }
  return { primary, backup, primaryUrl: `http://127.0.0.1:${pPort}`, backupUrl: `http://127.0.0.1:${bPort}` };
}

async function getMatch(matchId: Hex) {
  return env.pub.readContract({ address: env.deployment.DNAArena, abi: dNAArenaAbi, functionName: "getMatch", args: [matchId] });
}

async function waitStatus(matchId: Hex, want: string, timeoutMs: number) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const m = await getMatch(matchId);
    if (MatchStatus[m.status] === want) return m;
    if (Date.now() > end) throw new Error(`match ${matchId} is ${MatchStatus[m.status]} (k=${m.nextCheckpoint}), wanted ${want}`);
    await sleep(500);
  }
}

async function submitBoth(url: string, battle: Battle) {
  const opts = { chainId: 31337, arena: env.deployment.DNAArena };
  const ra = await submitStrategy(url, env.wallet(battle.a.i), battle.a.strategy, 0, opts);
  const rb = await submitStrategy(url, env.wallet(battle.b.i), battle.b.strategy, 1, opts);
  assert.equal(ra.httpStatus, 200, JSON.stringify(ra.body));
  assert.equal(rb.httpStatus, 200, JSON.stringify(rb.body));
  return [ra.body, rb.body] as const;
}

/** Every arena event for a match, with the sender of the tx that emitted it. */
async function matchEvents(matchId: Hex) {
  const logs = await env.pub.getContractEvents({ address: env.deployment.DNAArena, abi: dNAArenaAbi, fromBlock: 0n });
  const mine = logs.filter((l) => (l.args as { matchId?: Hex }).matchId?.toLowerCase() === matchId.toLowerCase());
  const senders = new Map<Hex, string>();
  for (const l of mine) {
    if (!senders.has(l.transactionHash)) senders.set(l.transactionHash, (await env.pub.getTransaction({ hash: l.transactionHash })).from.toLowerCase());
  }
  return mine.map((l) => ({ name: l.eventName, tx: l.transactionHash, from: senders.get(l.transactionHash)!, args: l.args as Record<string, unknown> }));
}

const LEGS_A: [LegSpec, LegSpec, LegSpec] = [
  [0, true, 2],
  [1, false, 3],
  [3, true, 5],
];
const LEGS_B: [LegSpec, LegSpec, LegSpec] = [
  [2, true, 10],
  [0, false, 1],
  [1, true, 2],
];

test("primary + backup: intake, lock, every checkpoint, settle", { timeout: 15 * 60_000 }, async () => {
  const useDemo = process.env.KEEPER_TEST_RULESET === "2";
  const rulesetId = useDemo ? env.deployment.rulesetDemo : fastRuleset;
  const lead = useDemo ? 75 : 25;
  const { primary, backup, primaryUrl, backupUrl } = await keeperPair(20);
  const [idA, idB] = await Promise.all([registerAgent(env, 3, "alpha"), registerAgent(env, 4, "bravo")]);
  const battle = await createBattle(env, rulesetId, lead, { i: 3, agentId: idA, legs: LEGS_A }, { i: 4, agentId: idB, legs: LEGS_B });

  // Health.
  const hp = await (await fetch(`${primaryUrl}/health`)).json();
  assert.deepEqual(hp, { ok: true, role: "primary", address: primary.address, chainId: 31337 });
  const hb = await (await fetch(`${backupUrl}/health`)).json();
  assert.equal(hb.role, "backup");

  // Rejections: wrong side, signature from a different wallet, replicate without primary auth.
  const opts = { chainId: 31337, arena: env.deployment.DNAArena };
  const wrongSide = await submitStrategy(primaryUrl, env.wallet(3), battle.a.strategy, 1, opts);
  assert.equal(wrongSide.httpStatus, 422);
  assert.equal(wrongSide.body.status, "invalid");
  const wrongSigner = await submitStrategy(primaryUrl, env.wallet(4), battle.a.strategy, 0, opts);
  assert.equal(wrongSigner.httpStatus, 422);
  assert.match(wrongSigner.body.errors!.join(), /signature/);
  assert.ok(!JSON.stringify(wrongSigner.body).includes(battle.a.strategy.legs[0].rationale));
  const forged = await fetch(`${backupUrl}/v1/internal/replicate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ bundle: { x: 1 }, primarySignature: "0x" + "11".repeat(65) }),
  });
  assert.ok(forged.status === 401, `replicate without primary signature -> ${forged.status}`);

  // Status before intake.
  let st = await (await fetch(`${primaryUrl}/v1/battles/${battle.matchId}`)).json();
  assert.equal(st.status, "Pending");
  assert.deepEqual(st.sidesReady, [false, false]);

  // Intake both sides; receipts are signed by the on-chain keepers over readinessDigest.
  const [ra, rb] = await submitBoth(primaryUrl, battle);
  assert.equal(ra.status, "ready");
  assert.equal(ra.strategyCommit, battle.a.committed.strategyCommit);
  assert.equal(rb.side, 1);
  const ctx = { chainId: 31337, arena: env.deployment.DNAArena };
  const dA = readinessDigest(ctx, battle.matchId, idA, battle.a.committed.tradeCommits, rulesetId, BigInt(battle.t0));
  assert.equal(await recoverMessageAddress({ message: { raw: dA }, signature: ra.receipts!.primary }), env.deployment.primaryKeeper);
  assert.equal(await recoverMessageAddress({ message: { raw: dA }, signature: ra.receipts!.backup }), env.deployment.backupKeeper);
  assert.deepEqual(backup!.store.matchIds(), [battle.matchId.toLowerCase()]);

  await waitStatus(battle.matchId, "Locked", (lead - 3) * 1000);
  const relock = await submitStrategy(primaryUrl, env.wallet(3), battle.a.strategy, 0, opts);
  assert.equal(relock.httpStatus, 409);

  const rs = await primary.chain.ruleset(rulesetId);
  const runtime = battle.t0 - (await chainNow(env)) + 3 * rs.roundDuration + 30;
  const m = await waitStatus(battle.matchId, "Settled", runtime * 1000);
  assert.equal(m.nextCheckpoint, rs.lastK + 1);
  assert.equal(m.rationaleOutstanding, false);
  assert.ok([1, 2, 3].includes(m.outcome));

  const ev = await matchEvents(battle.matchId);
  const count = (n: string) => ev.filter((e) => e.name === n).length;
  assert.equal(count("BattleLocked"), 1);
  assert.equal(count("CheckpointApplied"), rs.lastK + 1);
  assert.equal(count("TradeRevealed"), 6);
  assert.equal(count("PositionOpened"), 6);
  assert.equal(count("ReasoningPublished"), 6);
  assert.equal(count("BattleSettled"), 1);
  // The healthy primary did all the work; the backup never had to step in.
  const senders = new Set(ev.filter((e) => e.name !== "MatchCreated" && e.name !== "MatchJoined").map((e) => e.from));
  assert.deepEqual([...senders], [primary.address.toLowerCase()]);
  // Checkpoints were applied in order at their scheduled times.
  const cps = ev.filter((e) => e.name === "CheckpointApplied");
  cps.forEach((e, k) => {
    assert.equal(Number(e.args.checkpoint), k);
    assert.equal(Number(e.args.scheduledTime), battle.t0 + k * rs.checkpointInterval);
  });

  st = await (await fetch(`${primaryUrl}/v1/battles/${battle.matchId}`)).json();
  assert.equal(st.status, "Settled");
  assert.deepEqual(st.sidesReady, [true, true]);
  assert.equal(st.locked, true);
  assert.equal(st.nextCheckpoint, rs.lastK + 1);
  assert.equal(st.totalCheckpoints, rs.lastK + 1);
  assert.match(st.lastTx, /^0x[0-9a-f]{64}$/);
  assert.equal(st.lastError, null);
  const sb = await (await fetch(`${backupUrl}/v1/battles/${battle.matchId}`)).json();
  assert.deepEqual(sb.sidesReady, [true, true]);
  assert.equal(sb.lastTx, null);

  await primary.stop();
  await backup!.stop();
});

test("backup finishes the battle after the primary dies right after lock", { timeout: 10 * 60_000, skip: onlyMain }, async () => {
  const BACKUP_DELAY = 12;
  const { primary, backup, primaryUrl } = await keeperPair(BACKUP_DELAY);
  const [idA, idB] = await Promise.all([registerAgent(env, 5, "charlie"), registerAgent(env, 6, "delta")]);
  const battle = await createBattle(env, fastRuleset, 25, { i: 5, agentId: idA, legs: LEGS_B }, { i: 6, agentId: idB, legs: LEGS_A });
  await submitBoth(primaryUrl, battle);
  await waitStatus(battle.matchId, "Locked", 20_000);
  await primary.stop(); // primary crashes after lock

  const rs = await backup!.chain.ruleset(fastRuleset);
  const runtime = battle.t0 - (await chainNow(env)) + 3 * rs.roundDuration + BACKUP_DELAY + 30;
  const m = await waitStatus(battle.matchId, "Settled", runtime * 1000);
  assert.equal(m.nextCheckpoint, rs.lastK + 1);

  const ev = await matchEvents(battle.matchId);
  const work = ev.filter((e) => ["CheckpointApplied", "TradeRevealed", "ReasoningPublished", "BattleSettled"].includes(e.name));
  assert.ok(work.length > 0);
  for (const e of work) assert.equal(e.from, backup!.address.toLowerCase(), `${e.name} sent by ${e.from}`);
  assert.equal(ev.filter((e) => e.name === "CheckpointApplied").length, rs.lastK + 1);
  // The backup waited BACKUP_DELAY past due before stepping in ...
  const firstCp = ev.find((e) => e.name === "CheckpointApplied")!;
  const firstBlock = await env.pub.getTransactionReceipt({ hash: firstCp.tx });
  const ts = Number((await env.pub.getBlock({ blockNumber: firstBlock.blockNumber })).timestamp);
  assert.ok(ts >= battle.t0 + PRICE_DELAY + BACKUP_DELAY, `first checkpoint at ${ts - battle.t0}s after t0`);
  // ... and caught up by batching several overdue checkpoints (with leg reveals) into one advance.
  const perTx = new Map<string, number>();
  for (const e of ev.filter((x) => x.name === "CheckpointApplied")) perTx.set(e.tx, (perTx.get(e.tx) ?? 0) + 1);
  assert.ok(Math.max(...perTx.values()) > 1, `expected a batched advance, got ${[...perTx.values()]}`);
  await backup!.stop();
});

test("technical closeout: keepers gone after lock -> finalizeExpired after grace", { timeout: 5 * 60_000, skip: onlyMain }, async () => {
  const pair = await keeperPair(20);
  const [idA, idB] = await Promise.all([registerAgent(env, 7, "echo"), registerAgent(env, 8, "foxtrot")]);
  const battle = await createBattle(env, fastRuleset, 20, { i: 7, agentId: idA, legs: LEGS_A }, { i: 8, agentId: idB, legs: LEGS_B });
  await submitBoth(pair.primaryUrl, battle);
  await waitStatus(battle.matchId, "Locked", 18_000);
  await pair.primary.stop();
  await pair.backup!.stop();

  // Jump past t0 + 3 rounds + grace (60s on the fast ruleset). Done last: it skews Anvil's clock.
  await env.pub.request({ method: "evm_increaseTime" as never, params: [200] as never });
  await env.pub.request({ method: "evm_mine" as never, params: [] as never });

  const fresh = await keeperPair(20, { primaryOnly: true }); // empty store: cannot advance, only close out
  const m = await waitStatus(battle.matchId, "TechnicalNoContest", 60_000);
  assert.equal(m.closeoutReason, 1);
  const ev = await matchEvents(battle.matchId);
  assert.equal(ev.filter((e) => e.name === "BattleInterrupted").length, 1);
  assert.equal(ev.find((e) => e.name === "BattleInterrupted")!.from, fresh.primary.address.toLowerCase());
  await fresh.primary.stop();
});
