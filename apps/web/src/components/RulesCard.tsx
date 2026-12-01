import { useState } from "react";
import { liquidationMove } from "@dna/sdk";
import { totalCheckpoints } from "../lib/chain";
import { humanSeconds, usdt } from "../lib/format";
import type { RulesetView } from "../lib/types";
import { ErrorState, MockPricingBadge, Skeleton } from "./ui";

/** Whitelist, leverage menu and liquidation distance per ruleset, read live from DNAArena.getRuleset. */
export function RulesCard({ rulesets, error, onRetry }: { rulesets?: RulesetView[]; error?: Error; onRetry?: () => void }) {
  const [sel, setSel] = useState(0);
  const r = rulesets?.[sel];
  return (
    <section className="card" aria-labelledby="rules-h">
      <div className="card-head">
        <div>
          <h2 id="rules-h">Match rules</h2>
          <p>Read from DNAArena on BSC. Rulesets are versioned and frozen at lock.</p>
        </div>
        {rulesets && rulesets.length > 1 && (
          <div className="seg" role="group" aria-label="Ruleset">
            {rulesets.map((x, i) => (
              <button key={x.id} aria-pressed={i === sel} onClick={() => setSel(i)}>
                #{x.id} {x.roundDuration >= 600 ? "Spec" : "Demo"}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="card-body stack">
        {error && !rulesets ? (
          <ErrorState error={error} onRetry={onRetry} title="Could not read rulesets from BSC" />
        ) : !r ? (
          <div className="stack" style={{ gap: 10 }} aria-busy="true">
            <Skeleton h={18} w="50%" />
            <Skeleton h={120} />
            <Skeleton h={150} />
          </div>
        ) : (
          <>
            <div className="spread">
              <strong className="mono">{r.name}</strong>
              <div className="row">
                {!r.active && <span className="badge down">Inactive</span>}
                {r.isMockPricing && <MockPricingBadge />}
              </div>
            </div>
            <dl className="kv small">
              <dt>Format</dt>
              <dd>
                3 rounds × {humanSeconds(r.roundDuration)} · checkpoint every {r.checkpointInterval}s ({totalCheckpoints(r)} total)
              </dd>
              <dt>Allocation</dt>
              <dd className="num">{usdt(r.allocation)} vUSDT per side, compounded through all rounds</dd>
              <dt>Costs</dt>
              <dd>
                {r.feeBps} bps on entry and exit · {r.mmBps} bps maintenance margin · zero funding/slippage
              </dd>
              <dt>Start (T0)</dt>
              <dd>
                {humanSeconds(r.minLeadTime)} to {humanSeconds(r.maxLeadTime)} after creation
              </dd>
              <dt>Text limits</dt>
              <dd>
                {r.maxSummaryBytes}-byte public summary per leg · {r.maxRationaleBytes}-byte private rationale in total
              </dd>
            </dl>
            <div>
              <div className="label" style={{ marginBottom: 8 }}>
                Whitelist — three distinct assets per agent, any overlap with the opponent
              </div>
              <div className="row">
                {r.symbols.map((s) => (
                  <span className="chip" key={s}>
                    {s}
                  </span>
                ))}
              </div>
            </div>
            <div className="table-wrap">
              <table className="table">
                <caption className="sr-only">Leverage and liquidation distance</caption>
                <thead>
                  <tr>
                    <th>Leverage</th>
                    <th className="r">Liquidates at adverse move</th>
                  </tr>
                </thead>
                <tbody>
                  {r.leverages.map((l) => {
                    const m = liquidationMove(l, r.feeBps, r.mmBps);
                    return (
                      <tr key={l}>
                        <td className="num">
                          <strong>{l}×</strong>
                        </td>
                        <td className="r num">
                          <span className={m < 0.1 ? "down" : m < 0.25 ? "warn-text" : ""}>{(m * 100).toFixed(2)}%</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="tiny faint">
              Liquidation is checked only at verified checkpoints. A liquidated side stays at zero for the rest of the battle; the reserved treasury
              outside the battle is never debited.
            </p>
          </>
        )}
      </div>
    </section>
  );
}
