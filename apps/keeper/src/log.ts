import { BaseError, ContractFunctionRevertedError } from "viem";

export type Logger = (level: "info" | "warn" | "error", msg: string, fields?: Record<string, unknown>) => void;

export function makeLogger(role: string, quiet = false): Logger {
  return (level, msg, fields) => {
    if (quiet) return;
    const line = JSON.stringify({ ts: new Date().toISOString(), role, level, msg, ...fields });
    (level === "error" ? console.error : console.log)(line);
  };
}

/**
 * Short, secret-free error description. viem's full error messages include call arguments
 * (leg salts, summaries, rationale), so only the decoded revert name or shortMessage is kept.
 */
export function describeError(e: unknown): string {
  if (e instanceof BaseError) {
    const rev = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    if (rev?.data?.errorName) {
      const args = (rev.data.args ?? []).map((a) => (typeof a === "bigint" ? a.toString() : String(a)));
      return `revert ${rev.data.errorName}(${args.join(",")})`;
    }
    if (rev?.reason) return `revert ${rev.reason}`;
    return e.shortMessage.split("\n")[0]!.slice(0, 300);
  }
  return (e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 300);
}
