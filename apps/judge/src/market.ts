/** Current market context for the whitelist from public Binance REST (24h ticker). */
import { ASSETS } from "@dna/sdk";
import type { Hex } from "viem";

export interface MarketAsset {
  asset: number; // ruleset whitelist index
  symbol: string;
  binance: string | null;
  lastPrice: number | null;
  change24hPct: number | null;
  /** ln(high/low) over 24h in percent. */
  range24hPct: number | null;
  /** Parkinson single-bar daily volatility estimate: ln(H/L) / (2·sqrt(ln 2)), in percent. */
  dailyVolPct: number | null;
  /** dailyVolPct scaled to one round: dailyVol · sqrt(roundSeconds / 86400). */
  roundVolPct: number | null;
  quoteVolume24h: number | null;
  error?: string;
}

const BASE = "https://data-api.binance.vision";
const PARKINSON = 2 * Math.sqrt(Math.LN2);

interface Ticker {
  lastPrice: string;
  priceChangePercent: string;
  highPrice: string;
  lowPrice: string;
  quoteVolume: string;
}

/** Maps a ruleset whitelist entry to its Binance spot symbol via the SDK asset table. */
export function binanceSymbolFor(feedId: Hex | undefined, symbol: string): string | null {
  const byFeed = feedId ? ASSETS.find((a) => a.feedId.toLowerCase() === feedId.toLowerCase()) : undefined;
  const bySymbol = ASSETS.find((a) => a.symbol === symbol);
  return (byFeed ?? bySymbol)?.binance ?? null;
}

export function marketFromTicker(asset: number, symbol: string, binance: string, t: Ticker, roundSeconds: number): MarketAsset {
  const last = Number(t.lastPrice);
  const hi = Number(t.highPrice);
  const lo = Number(t.lowPrice);
  const range = hi > 0 && lo > 0 ? Math.log(hi / lo) * 100 : null;
  const daily = range === null ? null : range / PARKINSON;
  return {
    asset,
    symbol,
    binance,
    lastPrice: Number.isFinite(last) ? last : null,
    change24hPct: Number.isFinite(Number(t.priceChangePercent)) ? Number(t.priceChangePercent) : null,
    range24hPct: range,
    dailyVolPct: daily,
    roundVolPct: daily === null ? null : daily * Math.sqrt(roundSeconds / 86_400),
    quoteVolume24h: Number.isFinite(Number(t.quoteVolume)) ? Number(t.quoteVolume) : null,
  };
}

export async function fetchMarket(
  whitelist: { feeds: Hex[]; symbols: string[] },
  roundSeconds: number,
  fetchImpl: typeof fetch = fetch,
): Promise<MarketAsset[]> {
  return Promise.all(
    whitelist.symbols.map(async (symbol, asset): Promise<MarketAsset> => {
      const binance = binanceSymbolFor(whitelist.feeds[asset], symbol);
      const empty: MarketAsset = {
        asset,
        symbol,
        binance,
        lastPrice: null,
        change24hPct: null,
        range24hPct: null,
        dailyVolPct: null,
        roundVolPct: null,
        quoteVolume24h: null,
      };
      if (!binance) return { ...empty, error: "no Binance symbol mapping" };
      try {
        const r = await fetchImpl(`${BASE}/api/v3/ticker/24hr?symbol=${binance}`, { signal: AbortSignal.timeout(8_000) });
        if (!r.ok) return { ...empty, error: `HTTP ${r.status}` };
        return marketFromTicker(asset, symbol, binance, (await r.json()) as Ticker, roundSeconds);
      } catch (e) {
        return { ...empty, error: e instanceof Error ? e.message : String(e) };
      }
    }),
  );
}
