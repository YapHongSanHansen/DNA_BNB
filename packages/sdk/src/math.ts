/** BigInt port of contracts/src/libraries/PaperMath.sol. vUSDT has 6 dp, prices 8 dp. */

export const USDT_DECIMALS = 6;
export const PRICE_DECIMALS = 8;
const BPS = 10_000n;

export interface Eval {
  equity: bigint;
  grossPnl: bigint;
  entryFee: bigint;
  exitFee: bigint;
  markNotional: bigint;
  threshold: bigint;
  liquidated: boolean;
}

export const ceilDiv = (a: bigint, b: bigint) => (a === 0n ? 0n : (a - 1n) / b + 1n);

export function floorDivSigned(a: bigint, b: bigint): bigint {
  const q = a / b;
  return a % b !== 0n && a < 0n !== b < 0n ? q - 1n : q;
}

export function evaluate(
  margin: bigint,
  leverage: number,
  isLong: boolean,
  p0: bigint,
  p: bigint,
  feeBps: number,
  mmBps: number,
): Eval {
  const entryNotional = margin * BigInt(leverage);
  const entryFee = ceilDiv(entryNotional * BigInt(feeBps), BPS);
  const markNotional = ceilDiv(entryNotional * p, p0);
  const exitFee = ceilDiv(markNotional * BigInt(feeBps), BPS);
  let diff = p - p0;
  if (!isLong) diff = -diff;
  const grossPnl = floorDivSigned(entryNotional * diff, p0);
  const threshold = ceilDiv(markNotional * BigInt(mmBps), BPS);
  const eq = margin + grossPnl - entryFee - exitFee;
  const liquidated = eq <= threshold;
  return { equity: liquidated ? 0n : eq, grossPnl, entryFee, exitFee, markNotional, threshold, liquidated };
}

/** Adverse move fraction (0..1) that liquidates a fresh position at this leverage. */
export function liquidationMove(leverage: number, feeBps = 5, mmBps = 50): number {
  // equity = M(1 - L*x) - fees ≈ threshold ; solve numerically
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 60; i++) {
    const x = (lo + hi) / 2;
    const p = BigInt(Math.round((1 - x) * 1e8));
    const e = evaluate(10_000_000_000n, leverage, true, 100_000_000n, p, feeBps, mmBps);
    if (e.liquidated) hi = x;
    else lo = x;
  }
  return hi;
}

export function formatUsdt(v: bigint, dp = 2): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = a / 1_000_000n;
  const frac = (a % 1_000_000n).toString().padStart(6, "0").slice(0, dp);
  const w = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${w}${dp > 0 ? "." + frac : ""}`;
}

export function formatPrice(p: bigint, dp = 2): string {
  const whole = p / 100_000_000n;
  const frac = (p % 100_000_000n).toString().padStart(8, "0").slice(0, dp);
  return `${whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${dp > 0 ? "." + frac : ""}`;
}

export const toUsdt = (whole: number) => BigInt(Math.round(whole * 1e6));
export const toPrice8 = (v: number) => BigInt(Math.round(v * 1e8));
