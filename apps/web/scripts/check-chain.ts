/**
 * Smoke test for the web data layer against live BSC testnet (chain 97). Imports the same
 * modules the browser uses (src/lib/chain.ts, src/lib/data.ts) and prints what the lobby,
 * battle, leaderboard and Fund.agent views would render when the API is unreachable.
 *
 *   npm run check:chain -w @dna/web
 *   VITE_API_URL=http://127.0.0.1:1 npm run check:chain -w @dna/web   # force the chain fallback
 */
import { dNAArenaAbi, formatUsdt, liquidationMove, predictMatchId } from "@dna/sdk";
import { readRulesets, readBattleRows, readWalletStatus, totalCheckpoints, chainTime, readMatchNonce, publicClient } from "../src/lib/chain";
import { loadBattle, loadLeaderboard, loadFund, loadAgent } from "../src/lib/data";
import { API_URL, ctx, deployment } from "../src/lib/config";
import { buildCommitted, intakeMessage } from "../src/lib/strategy";

const line = (s = "") => console.log(s);

line(`DNA web data layer check — chain ${deployment.chainId}, arena ${deployment.DNAArena}, API ${API_URL}`);
line(`chain time: ${new Date((await chainTime()) * 1000).toISOString()}`);

const rulesets = await readRulesets();
line(`\nRulesets (${rulesets.length}) read from DNAArena.getRuleset:`);
for (const r of rulesets) {
  line(
    `  #${r.id} ${r.name}: 3 x ${r.roundDuration}s rounds, checkpoint ${r.checkpointInterval}s (${totalCheckpoints(r)} total), ` +
      `allocation ${formatUsdt(r.allocation)} vUSDT, fee ${r.feeBps} bps, MM ${r.mmBps} bps, lead ${r.minLeadTime}-${r.maxLeadTime}s, ` +
      `active=${r.active}, mockPricing=${r.isMockPricing}`,
  );
  line(`     assets ${r.symbols.join(", ")}`);
  line(`     leverage ${r.leverages.map((l) => `${l}x (liq. at ${(liquidationMove(l, r.feeBps, r.mmBps) * 100).toFixed(2)}% adverse)`).join(", ")}`);
}

const rows = await readBattleRows({ scan: 20 });
line(`\nMatches (latest ${rows.length}, direct chain scan):`);
for (const b of rows) line(`  ${b.matchId.slice(0, 10)}… ${b.status} ruleset ${b.rulesetId} t0 ${new Date(b.t0 * 1000).toISOString()} A#${b.agentA} B#${b.agentB ?? "-"}`);

if (rows[0]) {
  const b = await loadBattle(rows[0].matchId);
  line(`\nloadBattle(${rows[0].matchId.slice(0, 10)}…) via ${b.source}${b.apiError ? ` (${b.apiError})` : ""}:`);
  line(`  status ${b.data.status}, sides ${b.data.sides.map((s) => `#${s.agentId} ${s.displayName || "?"} legs revealed ${s.legs.length}`).join(" | ")}`);
  line(`  checkpoints applied ${b.data.checkpoints.length}, position events ${b.data.positions.length}, createdTx ${b.data.createdTx ?? "-"}`);
}

const lb = await loadLeaderboard();
line(`\nLeaderboard via ${lb.source}${lb.apiError ? ` (${lb.apiError})` : ""}:`);
for (const r of lb.data) line(`  ${r.rank}. #${r.agentId} ${r.displayName || "(unnamed)"} ${r.modelId} net ${formatUsdt(r.netEquity)} ROI ${(r.roiBps / 100).toFixed(2)}% battles ${r.battles}`);

if (lb.data[0]) {
  const id = lb.data[0].agentId;
  const a = await loadAgent(id);
  line(`\nloadAgent(${id}) via ${a.source}: wallet ${a.data.wallet}, metadata v${a.data.metadataVersion} ${a.data.metadata.modelProvider}/${a.data.metadata.modelId}, available ${formatUsdt(a.data.account.available)}`);
  const f = await loadFund(id);
  line(`loadFund(${id}) via ${f.source}: eligible=${f.data.eligible} reason=${f.data.reason} loan ${formatUsdt(f.data.terms.loanAmount)} cap ${formatUsdt(f.data.terms.debtCap)} sweep ${f.data.terms.sweepBps} bps, history ${f.data.loans ? f.data.loans.length + " events" : "unavailable"}`);
  const w = await readWalletStatus(a.data.wallet);
  line(`readWalletStatus(${a.data.wallet}): holder=${w.agentIdHolder} aiName=${w.aiName} agentId=${w.agentId} active=${w.activeMatch ?? "none"}`);
}
// The strategy builder's client-side commitments must equal the contract's own view functions.
{
  const agentId = 1n;
  const predicted = predictMatchId(ctx, agentId, await readMatchNonce(agentId));
  const onchainId = await publicClient.readContract({ address: deployment.DNAArena, abi: dNAArenaAbi, functionName: "predictMatchId", args: [agentId] });
  const c = buildCommitted(predicted, agentId, 2, [
    { asset: 0, isLong: true, leverage: 5, summary: "check", rationale: "private" },
    { asset: 1, isLong: false, leverage: 2, summary: "check 2", rationale: "" },
    { asset: 3, isLong: true, leverage: 1, summary: "check 3", rationale: "r3" },
  ]);
  const l = c.preimage.legs[0];
  const [rc, tc] = await Promise.all([
    publicClient.readContract({ address: deployment.DNAArena, abi: dNAArenaAbi, functionName: "rationaleCommitment", args: [predicted, agentId, 0, l.rationale, l.rationaleSalt] }),
    publicClient.readContract({
      address: deployment.DNAArena,
      abi: dNAArenaAbi,
      functionName: "tradeCommitment",
      args: [predicted, agentId, 2, 0, l.asset, l.isLong, l.leverage, l.summary, c.rationaleCommits[0], l.tradeSalt],
    }),
  ]);
  const ok = predicted === onchainId && rc === c.rationaleCommits[0] && tc === c.tradeCommits[0];
  line(`\nCommitment parity with DNAArena views: matchId ${predicted === onchainId}, rationaleCommit ${rc === c.rationaleCommits[0]}, tradeCommit ${tc === c.tradeCommits[0]}`);
  line(`Intake message preview:\n${intakeMessage(predicted, agentId, c.strategyCommit)}`);
  if (!ok) throw new Error("commitment mismatch");
}
line("\nOK");
