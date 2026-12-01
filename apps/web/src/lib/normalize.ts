import { MatchStatus, type MatchStatusName } from "@dna/sdk";
import type { OutcomeView } from "./types";

/** Defensive coercions for API payloads (decimal strings, numbers, ISO dates). */

export function big(v: unknown, fallback = 0n): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isFinite(v)) return BigInt(Math.trunc(v));
  if (typeof v === "string" && /^-?\d+$/.test(v.trim())) return BigInt(v.trim());
  return fallback;
}

export function bigOrNull(v: unknown): bigint | null {
  if (v === null || v === undefined || v === "") return null;
  return big(v);
}

export function num(v: unknown, fallback = 0): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "bigint") return Number(v);
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return fallback;
}

export function str(v: unknown, fallback = ""): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "bigint") return v.toString();
  return fallback;
}

/** Unix seconds from seconds, milliseconds, decimal string or ISO date. */
export function unix(v: unknown): number {
  if (typeof v === "string" && !/^\d+$/.test(v)) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? Math.floor(t / 1000) : 0;
  }
  const n = num(v);
  return n > 1e12 ? Math.floor(n / 1000) : n;
}

export function statusName(v: unknown): MatchStatusName {
  if (typeof v === "number" || (typeof v === "string" && /^\d+$/.test(v))) {
    return MatchStatus[Number(v)] ?? "None";
  }
  const s = str(v).toLowerCase().replace(/[^a-z]/g, "");
  return MatchStatus.find((m) => m.toLowerCase() === s) ?? "None";
}

export function outcome(v: unknown): OutcomeView {
  if (typeof v === "number" || (typeof v === "string" && /^\d+$/.test(v))) {
    return (["none", "A", "B", "draw"] as const)[Number(v)] ?? "none";
  }
  const s = str(v).toLowerCase();
  if (s.startsWith("a")) return "A";
  if (s.startsWith("b")) return "B";
  if (s.includes("draw")) return "draw";
  return "none";
}

export function agentIdOrNull(v: unknown): string | null {
  if (v && typeof v === "object" && "agentId" in v) return agentIdOrNull((v as { agentId: unknown }).agentId);
  const s = str(v);
  return s && s !== "0" ? s : null;
}

export function arr<T = unknown>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}
