/**
 * Checkpoint price sources.
 *  - Mainnet: Pyth Hermes signed updates at a fixed timestamp (requires PYTH_API_KEY).
 *  - BSC testnet: public market data (first 1s candle open at or after t), signed by the
 *    disclosed mock publisher key so MockPythCore accepts it. Testnet results are mock-priced.
 */
import { encodeAbiParameters, type Hex, type LocalAccount } from "viem";
import { ASSETS } from "./addresses.js";
import { mockPythCoreAbi } from "./abis.js";
import type { PublicClient } from "viem";

export interface Observation {
  feedId: Hex;
  price: bigint; // raw Pyth-style integer
  conf: bigint;
  expo: number;
  publishTime: bigint;
}

const BINANCE_ENDPOINTS = ["https://data-api.binance.vision", "https://api.binance.com", "https://api.binance.us"];

/** Price of `symbol` from the first 1-second candle opening at or after unix time t. */
export async function binanceFirstPriceAtOrAfter(symbol: string, t: number): Promise<{ price: number; time: number }> {
  let lastErr: unknown;
  for (const base of BINANCE_ENDPOINTS) {
    try {
      const url = `${base}/api/v3/klines?symbol=${symbol}&interval=1s&startTime=${t * 1000}&limit=1`;
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(`${base} ${r.status}`);
      const rows = (await r.json()) as [number, string][];
      if (!rows.length) throw new Error(`${base}: no candle yet for ${symbol} at ${t}`);
      return { price: Number(rows[0]![1]), time: Math.floor(rows[0]![0] / 1000) };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/** Testnet: build observations for the given feeds at checkpoint t from public market data. */
export async function testnetObservations(feedIds: readonly Hex[], t: number): Promise<Observation[]> {
  return Promise.all(
    feedIds.map(async (feedId) => {
      const asset = ASSETS.find((a) => a.feedId.toLowerCase() === feedId.toLowerCase());
      if (!asset) throw new Error(`unknown feed ${feedId}`);
      const { price, time } = await binanceFirstPriceAtOrAfter(asset.binance, t);
      const raw = BigInt(Math.round(price * 1e8));
      return {
        feedId,
        price: raw,
        conf: raw / 2000n, // 5 bps disclosed mock confidence
        expo: -8,
        publishTime: BigInt(Math.max(time, t)),
      };
    }),
  );
}

/** Sign observations as the mock publisher -> MockPythCore updateData. */
export async function signMockUpdates(
  client: PublicClient,
  mockPyth: Hex,
  publisher: LocalAccount,
  obs: Observation[],
  checkpointTime: number,
): Promise<Hex[]> {
  return Promise.all(
    obs.map(async (o) => {
      // first-update semantics: prevPublishTime < checkpoint time <= publishTime
      const prev = BigInt(checkpointTime) - 1n;
      const digest = (await client.readContract({
        address: mockPyth,
        abi: mockPythCoreAbi,
        functionName: "digest",
        args: [o.feedId, o.price, o.conf, o.expo, o.publishTime, prev],
      })) as Hex;
      const sig = await publisher.signMessage({ message: { raw: digest } });
      return encodeAbiParameters(
        [
          { type: "bytes32" },
          { type: "int64" },
          { type: "uint64" },
          { type: "int32" },
          { type: "uint64" },
          { type: "uint64" },
          { type: "bytes" },
        ],
        [o.feedId, o.price, o.conf, o.expo, o.publishTime, prev, sig],
      );
    }),
  );
}

/** Mainnet: Pyth Hermes signed updates for the first price at or after t. */
export async function hermesUpdatesAt(feedIds: readonly Hex[], t: number, apiKey: string): Promise<Hex[]> {
  const qs = feedIds.map((f) => `ids[]=${f}`).join("&");
  const r = await fetch(`https://hermes.pyth.network/v2/updates/price/${t}?${qs}&encoding=hex`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) throw new Error(`Hermes ${r.status}: ${await r.text()}`);
  const body = (await r.json()) as { binary: { data: string[] } };
  return body.binary.data.map((d) => (d.startsWith("0x") ? d : `0x${d}`) as Hex);
}
