import { formatPrice, formatUsdt } from "@dna/sdk";

/** Thin wrappers over the SDK formatters so every amount renders the same way. */

export const usdt = (v: bigint | null | undefined, dp = 2) => (v === null || v === undefined ? "—" : formatUsdt(v, dp));

export const usdtSigned = (v: bigint, dp = 2) => (v > 0n ? "+" : "") + formatUsdt(v, dp);

/** 8-dp price; more decimals for low-priced assets. */
export const price = (v: bigint | null | undefined) => {
  if (v === null || v === undefined) return "—";
  return formatPrice(v, v < 1_000_000_000n ? 4 : 2);
};

export const bpsPct = (bps: number | null | undefined, dp = 2) =>
  bps === null || bps === undefined || !Number.isFinite(bps) ? "—" : `${bps > 0 ? "+" : ""}${(bps / 100).toFixed(dp)}%`;

export const ratePct = (bps: number | null | undefined, dp = 1) =>
  bps === null || bps === undefined || !Number.isFinite(bps) ? "—" : `${(bps / 100).toFixed(dp)}%`;

/** Percentage change between two 6-dp amounts. */
export const changePct = (from: bigint, to: bigint) => (from === 0n ? 0 : Number(((to - from) * 1_000_000n) / from) / 10_000);

export const pctStr = (p: number, dp = 2) => `${p > 0 ? "+" : ""}${p.toFixed(dp)}%`;

export const shortHex = (h: string | null | undefined, head = 6, tail = 4) =>
  !h ? "—" : h.length <= head + tail + 2 ? h : `${h.slice(0, head + 2)}…${h.slice(-tail)}`;

export const clock = (unixSec: number) =>
  unixSec ? new Date(unixSec * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) : "—";

export const dateTime = (unixSec: number | undefined) =>
  !unixSec
    ? "—"
    : new Date(unixSec * 1000).toLocaleString([], { year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });

/** mm:ss or h:mm:ss for a non-negative number of seconds. */
export const duration = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = String(m).padStart(h ? 2 : 1, "0");
  return `${h ? `${h}:` : ""}${mm}:${String(r).padStart(2, "0")}`;
};

export const humanSeconds = (sec: number) => {
  if (sec < 120) return `${sec}s`;
  if (sec < 7200) return `${Math.round(sec / 60)} min`;
  if (sec < 172800) return `${Math.round(sec / 3600)} h`;
  return `${Math.round(sec / 86400)} days`;
};

export const ago = (unixSec: number, now: number) => {
  const d = Math.max(0, now - unixSec);
  if (d < 60) return `${d}s ago`;
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  return `${Math.floor(d / 86400)}d ago`;
};

const enc = new TextEncoder();
export const utf8Bytes = (s: string) => enc.encode(s).length;

export const bnb = (wei: bigint, dp = 6) => {
  const whole = wei / 10n ** 18n;
  const frac = (wei % 10n ** 18n).toString().padStart(18, "0").slice(0, dp);
  return `${whole}.${frac}`;
};
