import {
  BaseError,
  ContractFunctionRevertedError,
  UserRejectedRequestError,
  type Abi,
  type Address,
  type Hash,
  type TransactionReceipt,
  type WalletClient,
} from "viem";
import { dNAAgentRegistryAbi, dNAArenaAbi, dNATreasuryAbi, fundAgentAbi, mockAgentIDAbi } from "@dna/sdk";
import { publicClient } from "./chain";

/**
 * Every write is simulated first (so reverts surface with a readable reason before the wallet
 * opens), gas-estimated for the confirmation screen, then sent from the user's wallet.
 * No approvals or token transfers exist anywhere in DNA; all writes are plain contract calls.
 */

export interface WriteCall {
  address: Address;
  abi: Abi;
  functionName: string;
  args: readonly unknown[];
}

export interface Prepared {
  call: WriteCall;
  gas: bigint;
  gasPrice: bigint;
  costWei: bigint;
}

export async function prepareWrite(call: WriteCall, account: Address): Promise<Prepared> {
  try {
    // Merge every DNA error fragment so reverts bubbled up from Treasury/Registry decode too.
    await publicClient.simulateContract({ ...call, abi: [...call.abi, ...dnaErrorsAbi], account } as never);
    const [gas, gasPrice] = await Promise.all([
      publicClient.estimateContractGas({ ...call, account } as never),
      publicClient.getGasPrice(),
    ]);
    return { call, gas, gasPrice, costWei: gas * gasPrice };
  } catch (e) {
    throw new Error(writeErrorText(e));
  }
}

export async function sendWrite(
  wallet: WalletClient & { account: { address: Address } },
  p: Prepared,
  onHash?: (h: Hash) => void,
): Promise<TransactionReceipt> {
  let hash: Hash;
  try {
    hash = await wallet.writeContract({
      ...p.call,
      account: wallet.account.address,
      chain: wallet.chain,
      // 20% headroom over the estimate; the wallet shows the final fee before signing.
      gas: (p.gas * 12n) / 10n,
    } as never);
  } catch (e) {
    throw new Error(writeErrorText(e));
  }
  onHash?.(hash);
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== "success") throw new Error(`Transaction reverted on-chain (${hash})`);
  return receipt;
}

const FRIENDLY: Record<string, string> = {
  NotAgentIdHolder: "This wallet does not hold an Agent ID.",
  AlreadyRegistered: "This wallet is already registered as a DNA agent.",
  NotRegistered: "This wallet is not registered as a DNA agent.",
  FieldTooLong: "A metadata field is longer than 64 bytes.",
  AlreadyHolder: "This wallet already holds a testnet mock Agent ID.",
  Paused: "The arena is paused for new matches.",
  NotEligible: "The agent is not eligible (Agent ID no longer held).",
  SeatTaken: "This agent already holds a pending or active seat.",
  InsufficientCapital: "Not enough available virtual USDT for the battle allocation.",
  BadRuleset: "That ruleset is not active.",
  BadSchedule: "T0 is outside the ruleset's allowed lead-time window. Pick a later start.",
  BadStatus: "The match is not in the right state for this action (it may already be full, locked or cancelled).",
  BadCommitment: "Commitments are invalid.",
  NotParticipant: "This wallet's agent is not in this match.",
  TooEarly: "Too early for this action.",
  TooLate: "The match start time has passed.",
  InBattle: "The agent has a pending or active battle.",
  CapitalAboveThreshold: "Available balance is at or above the 10,000 vUSDT eligibility threshold.",
  DebtCapReached: "Another loan would exceed the 30,000 vUSDT debt cap.",
  BadAmount: "Amount must be above zero and no more than the outstanding debt.",
  InsufficientAvailable: "Not enough available virtual USDT.",
  NotInitialized: "The agent's treasury account is not initialised.",
};

// Union of all DNA ABIs' error fragments, to decode reverts bubbled up from nested calls.
export const dnaErrorsAbi = [dNAArenaAbi, dNAAgentRegistryAbi, dNATreasuryAbi, fundAgentAbi, mockAgentIDAbi]
  .flatMap((a) => (a as readonly { type: string }[]).filter((x) => x.type === "error"))
  .filter((x, i, all) => all.findIndex((y) => JSON.stringify(y) === JSON.stringify(x)) === i) as unknown as Abi;

export function writeErrorText(e: unknown): string {
  if (e instanceof BaseError) {
    if (e.walk((x) => x instanceof UserRejectedRequestError)) return "You rejected the request in your wallet.";
    const rev = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    if (rev) {
      const name = rev.data?.errorName ?? "";
      if (FRIENDLY[name]) return FRIENDLY[name]!;
      if (name) return `Reverted: ${name}`;
      if (rev.reason) return `Reverted: ${rev.reason}`;
    }
    if (/insufficient funds/i.test(e.message)) return "Not enough tBNB in this wallet to pay gas. Get testnet BNB from the BNB Chain faucet.";
    return e.shortMessage || e.message.split("\n")[0]!;
  }
  const code = (e as { code?: number }).code;
  if (code === 4001) return "You rejected the request in your wallet.";
  return e instanceof Error ? e.message.split("\n")[0]! : String(e);
}
