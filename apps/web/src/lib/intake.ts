import type { Address, Hex, WalletClient } from "viem";
import { postStrategy } from "./api";
import { fromSaved, intakeBody, intakeMessage, updateLocal, type SavedStrategy } from "./strategy";
import type { IntakeResponse } from "./types";

/**
 * Signs the keeper intake message (EIP-191 personal_sign) with the agent wallet and POSTs the
 * preimage through the API proxy. The preimage goes only to the keeper intake, never on-chain.
 */
export async function submitIntake(
  wallet: WalletClient & { account: { address: Address } },
  saved: SavedStrategy,
): Promise<{ httpStatus: number; body: IntakeResponse; message: string }> {
  const committed = fromSaved(saved);
  if (committed.strategyCommit !== saved.strategyCommit) {
    throw new Error("The saved preimage no longer matches its recorded commitment. Do not submit it; restore it from your downloaded backup.");
  }
  const message = intakeMessage(saved.matchId as Hex, committed.preimage.agentId, committed.strategyCommit);
  const signature = await wallet.signMessage({ account: wallet.account.address, message });
  const res = await postStrategy(saved.matchId.toLowerCase(), intakeBody(saved.side, committed, signature));
  updateLocal(saved.matchId, saved.agentId, { intakeStatus: res.body.status });
  return { ...res, message };
}

export function intakeVerdict(body: IntakeResponse): { tone: "ok" | "warn" | "err"; title: string } {
  switch (body.status) {
    case "ready":
      return { tone: "ok", title: "Keeper ready — primary and backup receipts issued" };
    case "backup_unavailable":
      return { tone: "warn", title: "Backup keeper did not acknowledge — not ready yet. Retry shortly." };
    case "conflict":
      return { tone: "err", title: "Keeper refused: match is not pending or already locked" };
    case "invalid":
      return { tone: "err", title: "Keeper rejected the preimage" };
    default:
      return { tone: "err", title: `Keeper intake failed (${body.status})` };
  }
}
