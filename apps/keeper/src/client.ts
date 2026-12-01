/**
 * Agent-side helper: sign the intake message with the agent wallet and post the preimage
 * bundle to the primary keeper. Usable from agents and e2e scripts:
 *
 *   import { submitStrategy } from "@dna/keeper/client";
 *   const res = await submitStrategy("http://127.0.0.1:8787", walletClient, preimage, 0);
 */
import type { Address, WalletClient } from "viem";
import { commitStrategy, getDeployment, type StrategyPreimage } from "@dna/sdk";
import { intakeMessage, preimageToJson, type IntakeBundle } from "./bundle.js";

export interface IntakeResponse {
  status: "ready" | "invalid" | "conflict" | "backup_unavailable" | "unavailable";
  matchId?: string;
  agentId?: string;
  side?: 0 | 1;
  strategyCommit?: string;
  receipts?: { primary: `0x${string}`; backup: `0x${string}` };
  errors?: string[];
}

export interface SubmitOptions {
  /** Defaults to walletClient.chain.id. */
  chainId?: number;
  /** Defaults to getDeployment(chainId).DNAArena (pass it for Anvil/DEPLOYMENT_FILE setups). */
  arena?: Address;
  timeoutMs?: number;
}

export async function buildIntakeBundle(
  walletClient: WalletClient,
  preimage: StrategyPreimage,
  side: 0 | 1,
  opts: SubmitOptions = {},
): Promise<IntakeBundle> {
  const account = walletClient.account;
  if (!account) throw new Error("walletClient needs an account");
  const chainId = opts.chainId ?? walletClient.chain?.id;
  if (!chainId) throw new Error("chainId unknown: pass opts.chainId or use a walletClient with a chain");
  const arena = opts.arena ?? getDeployment(chainId).DNAArena;
  const { strategyCommit } = commitStrategy({ chainId, arena }, preimage);
  const message = intakeMessage({ chainId, arena, matchId: preimage.matchId, agentId: preimage.agentId, strategyCommit });
  const signature = await walletClient.signMessage({ account, message });
  return { agentId: preimage.agentId.toString(), side, preimage: preimageToJson(preimage), signature };
}

/** Posts the bundle; returns the HTTP status and the parsed keeper response (never throws on 4xx/5xx). */
export async function submitStrategy(
  keeperUrl: string,
  walletClient: WalletClient,
  preimage: StrategyPreimage,
  side: 0 | 1,
  opts: SubmitOptions = {},
): Promise<{ httpStatus: number; body: IntakeResponse }> {
  const bundle = await buildIntakeBundle(walletClient, preimage, side, opts);
  const r = await fetch(`${keeperUrl.replace(/\/$/, "")}/v1/battles/${preimage.matchId}/strategies`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(bundle),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
  });
  const body = (await r.json().catch(() => ({ status: "invalid", errors: [`non-JSON response (${r.status})`] }))) as IntakeResponse;
  return { httpStatus: r.status, body };
}

export { intakeMessage, preimageToJson };
