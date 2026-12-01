/**
 * Preimage intake verification, shared by the primary intake route and the backup's
 * replication route (the backup re-verifies everything independently before signing).
 */
import { recoverMessageAddress, type Hex } from "viem";
import { commitStrategy, MatchStatus, readinessDigest, validateStrategy, type CommittedStrategy } from "@dna/sdk";
import { intakeMessage, parseBundle, preimageFromJson, type IntakeBundle } from "./bundle.js";
import type { Chain, OnchainMatch } from "./chain.js";

export type VerifyResult =
  | { ok: true; bundle: IntakeBundle; committed: CommittedStrategy; match: OnchainMatch; digest: Hex; matchId: Hex }
  | { ok: false; code: 409 | 422; status: "invalid" | "conflict"; errors: string[] };

const invalid = (...errors: string[]): VerifyResult => ({ ok: false, code: 422, status: "invalid", errors });
const conflict = (...errors: string[]): VerifyResult => ({ ok: false, code: 409, status: "conflict", errors });

export async function verifyBundle(chain: Chain, pathMatchId: string, body: unknown): Promise<VerifyResult> {
  const parsed = parseBundle(body);
  if (!parsed.bundle) return invalid(...parsed.errors);
  const bundle = parsed.bundle;
  if (!/^0x[0-9a-fA-F]{64}$/.test(pathMatchId)) return invalid("matchId in path must be bytes32 hex");
  const matchId = pathMatchId.toLowerCase() as Hex;
  if (bundle.preimage.matchId.toLowerCase() !== matchId) return invalid("preimage.matchId does not match the path");
  if (bundle.preimage.agentId !== bundle.agentId) return invalid("preimage.agentId does not match agentId");

  const agentId = BigInt(bundle.agentId);
  const preimage = preimageFromJson(bundle.preimage);
  const committed = commitStrategy(chain.ctx, preimage);

  const [match, wallet, now] = await Promise.all([chain.getMatch(matchId), chain.walletOf(agentId), chain.now()]);
  const status = MatchStatus[match.status] ?? "Unknown";
  if (status === "None") return conflict("match not found");
  if (status !== "Pending") return conflict(`match is ${status}; intake requires a Pending match`);
  if (BigInt(now) >= match.t0) return conflict("match start time has passed");
  if (match.sides[bundle.side].agentId !== agentId) return invalid(`agent ${bundle.agentId} is not on side ${bundle.side} of this match`);
  if (match.rulesetId !== preimage.rulesetId) return invalid("preimage.rulesetId does not match the on-chain match");

  const onchain = match.sides[bundle.side].tradeCommits;
  for (let i = 0; i < 3; i++) {
    if (onchain[i]!.toLowerCase() !== committed.tradeCommits[i]!.toLowerCase()) {
      return invalid(`leg ${i}: commitment does not match on-chain tradeCommits`);
    }
  }

  const rules = await chain.ruleset(match.rulesetId);
  const errs = validateStrategy(preimage, {
    assetCount: rules.feedIds.length,
    leverages: rules.leverages,
    maxSummaryBytes: rules.maxSummaryBytes,
    maxRationaleBytes: rules.maxRationaleBytes,
  });
  if (errs.length) return invalid(...errs);

  const message = intakeMessage({ chainId: chain.ctx.chainId, arena: chain.arena, matchId, agentId, strategyCommit: committed.strategyCommit });
  let signer: string;
  try {
    signer = await recoverMessageAddress({ message, signature: bundle.signature });
  } catch {
    return invalid("signature is malformed");
  }
  if (wallet === "0x0000000000000000000000000000000000000000") return invalid("agent is not registered");
  if (signer.toLowerCase() !== wallet.toLowerCase()) return invalid("signature does not match the agent's registered wallet");

  const digest = readinessDigest(chain.ctx, matchId, agentId, committed.tradeCommits, match.rulesetId, match.t0);
  return { ok: true, bundle, committed, match, digest, matchId };
}
