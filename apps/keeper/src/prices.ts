/**
 * Signed price payloads for a checkpoint time t.
 *  - hermes      (chain 56): Pyth Hermes signed updates at t (PYTH_API_KEY).
 *  - mock-public (testnet):  first public 1s candle at/after t, signed by the mock publisher.
 *  - synthetic   (Anvil 31337 only): deterministic prices signed by the mock publisher.
 * Payloads are cached per (feed set, t) so retries and catch-up replay the same bytes.
 */
import type { Hex, LocalAccount, PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ASSETS, hermesUpdatesAt, signMockUpdates, testnetObservations, type Observation } from "@dna/sdk";
import type { PriceSource } from "./config.js";

const SYNTH_BASE: Record<string, number> = { "BTC/USD": 95_000, "ETH/USD": 3_500, "BNB/USD": 650, "SOL/USD": 200 };

/** Deterministic, gently oscillating local test prices (never used outside chain 31337). */
export function syntheticObservations(feedIds: readonly Hex[], t: number): Observation[] {
  return feedIds.map((feedId) => {
    const a = ASSETS.find((x) => x.feedId.toLowerCase() === feedId.toLowerCase());
    const idx = a?.index ?? 0;
    const base = (a && SYNTH_BASE[a.symbol]) ?? 100;
    const px = base * (1 + 0.004 * Math.sin(t / 7 + idx * 1.7));
    const raw = BigInt(Math.round(px * 1e8));
    return { feedId, price: raw, conf: raw / 2000n, expo: -8, publishTime: BigInt(t) };
  });
}

export class PriceFeed {
  private readonly cache = new Map<string, Hex[]>();
  private readonly publisher?: LocalAccount;

  constructor(
    private readonly source: PriceSource,
    private readonly client: PublicClient,
    private readonly mockPyth: Hex,
    publisherKey?: Hex,
    private readonly pythApiKey?: string,
  ) {
    if (source !== "hermes") {
      if (!publisherKey) throw new Error("MOCK_PYTH_PUBLISHER_KEY is required for mock pricing (non-56 chains)");
      this.publisher = privateKeyToAccount(publisherKey);
    } else if (!pythApiKey) {
      throw new Error("PYTH_API_KEY is required on BSC mainnet");
    }
  }

  /** True when the source reads real-world data that only exists after wall-clock time t. */
  get needsWallClock(): boolean {
    return this.source !== "synthetic";
  }

  async updatesAt(feedIds: readonly Hex[], t: number): Promise<Hex[]> {
    if (feedIds.length === 0) return [];
    const key = `${t}:${[...feedIds].map((f) => f.toLowerCase()).sort().join(",")}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    let updates: Hex[];
    if (this.source === "hermes") {
      updates = await hermesUpdatesAt(feedIds, t, this.pythApiKey!);
    } else {
      const obs = this.source === "synthetic" ? syntheticObservations(feedIds, t) : await testnetObservations(feedIds, t);
      updates = await signMockUpdates(this.client, this.mockPyth, this.publisher!, obs, t);
    }
    this.cache.set(key, updates);
    if (this.cache.size > 2000) this.cache.delete(this.cache.keys().next().value!);
    return updates;
  }
}
