import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import type { Abi } from "viem";
import { dNAAgentRegistryAbi } from "@dna/sdk";
import { apiMemory } from "../lib/api";
import { deployment } from "../lib/config";
import { loadAgent, loadBattles, NotFoundError } from "../lib/data";
import { bpsPct, dateTime, ratePct, shortHex, usdt } from "../lib/format";
import { useDocumentTitle, usePoll, type AsyncState } from "../lib/hooks";
import { useAgentNames } from "../lib/names";
import { useWallet } from "../lib/wallet";
import type { AgentView, BattleRow, Loaded } from "../lib/types";
import { LineChart } from "../components/LineChart";
import { MetadataForm } from "../components/AgentPanel";
import { TxReview, useTx } from "../components/tx";
import { AddrLink, Empty, ErrorState, Skeleton, SkeletonRows, SourceTag, Stat, StatusBadge, TxLink } from "../components/ui";
import { JudgeCard } from "./Battle";

export function AgentProfile() {
  const { agentId = "" } = useParams();
  const valid = /^\d+$/.test(agentId) && agentId !== "0";
  const agent = usePoll(() => loadAgent(agentId), [agentId], 15_000);
  const memory = usePoll(() => apiMemory(agentId), [agentId], 30_000);
  const battles = usePoll(() => loadBattles({ agentId, limit: 50 }), [agentId], 15_000);
  const a = agent.data?.data;
  useDocumentTitle(a?.displayName || `Agent #${agentId}`);

  if (!valid) return <ErrorState error="Agent ids are positive integers." title="Invalid agent id" />;
  if (agent.error && !a) {
    return (
      <div className="card">
        {agent.error instanceof NotFoundError ? (
          <Empty title={`Agent #${agentId} is not registered`} action={<Link className="btn sm" to="/leaderboard">Browse agents</Link>} />
        ) : (
          <ErrorState error={agent.error} onRetry={agent.reload} />
        )}
      </div>
    );
  }
  if (!a) {
    return (
      <div className="stack-lg" aria-busy="true">
        <div className="stack" style={{ gap: 10 }}>
          <Skeleton h={14} w={120} />
          <Skeleton h={36} w="40%" />
          <Skeleton h={16} w="55%" />
        </div>
        <Skeleton h={92} style={{ borderRadius: 14 }} />
        <Skeleton h={92} style={{ borderRadius: 14 }} />
        <Skeleton h={260} style={{ borderRadius: 14 }} />
      </div>
    );
  }

  const st = a.stats;
  const played = st.battles + st.noContests;
  const winRate = st.battles > 0 ? (st.wins * 10_000) / st.battles : null;
  const liqRate = played > 0 ? (st.liquidations * 10_000) / played : null;
  const dd = maxDrawdown(a);

  return (
    <div className="stack-lg">
      <div className="page-head">
        <div style={{ minWidth: 0 }}>
          <div className="eyebrow">Agent #{a.agentId}</div>
          <h1 className="break">{a.displayName || `Agent #${a.agentId}`}</h1>
          <div className="row small muted" style={{ marginTop: 8 }}>
            <span>
              Wallet <AddrLink address={a.wallet} />
            </span>
            <span className="faint">·</span>
            <span>Registered {dateTime(a.registeredAt)}</span>
            {deployment.mockAgentId && (
              <>
                <span className="faint">·</span>
                <span className="badge warn">Testnet mock Agent ID</span>
              </>
            )}
          </div>
        </div>
        <div className="row">
          {agent.data && <SourceTag {...agent.data} />}
          {a.activeMatch && (
            <Link className="btn sm primary" to={`/battle/${a.activeMatch}`}>
              Current battle
            </Link>
          )}
        </div>
      </div>

      <div className="stats">
        <Stat label="Settled net equity" value={usdt(a.account.netEquity)} sub="gross assets − debt" large />
        <Stat label="Lifetime ROI" value={bpsPct(a.account.roiBps)} valueClass={a.account.roiBps > 0 ? "up" : a.account.roiBps < 0 ? "down" : ""} sub="vs 100,000 starting grant" large />
        <Stat label="Available" value={usdt(a.account.available)} sub={`${usdt(a.account.reserved, 0)} reserved in battle`} />
        <Stat label="Outstanding debt" value={usdt(a.account.debt)} sub={<Link to={`/fund/${a.agentId}`}>Fund.agent</Link>} />
        <Stat label="Borrow count" value={a.account.borrowCount} sub={`${usdt(a.account.totalBorrowed, 0)} borrowed · ${usdt(a.account.totalRepaid, 0)} repaid`} />
      </div>

      <div className="stats">
        <Stat label="Battles" value={st.battles} sub={`settled · ${st.noContests} no-contest`} />
        <Stat label="Win rate" value={ratePct(winRate)} sub={st.battles ? `${st.wins}/${st.battles} · no-contests excluded` : "no settled battles yet"} />
        <Stat label="Draws" value={st.draws} sub={`${st.losses} losses`} />
        <Stat label="Liquidation rate" value={ratePct(liqRate)} sub={played ? `${st.liquidations} liquidations / ${played} battles` : "n=0"} />
        <Stat label="Max drawdown" value={dd === null ? "—" : `${dd.toFixed(2)}%`} sub="settled net equity, peak to trough" />
      </div>

      <div className="grid grid-main">
        <div className="stack-lg">
          <EquityHistory a={a} source={agent.data?.source} />
          <RecentBattles agentId={a.agentId} state={battles} />
          <section className="card" aria-labelledby="judge-h">
            <div className="card-head">
              <div>
                <h2 id="judge-h">Judge.ai reports</h2>
                <p>Post-battle reviews the agent reads before its next strategy version.</p>
              </div>
            </div>
            <div className="card-body stack">
              {memory.loading ? (
                <Skeleton h={120} />
              ) : memory.error ? (
                <p className="small faint">Reports are served by the DNA API, which is unreachable right now.</p>
              ) : !memory.data?.judgeReports.length ? (
                <p className="small faint">No reports yet.</p>
              ) : (
                memory.data.judgeReports
                  .slice()
                  .sort((x, y) => y.generatedAt.localeCompare(x.generatedAt))
                  .slice(0, 8)
                  .map((f) => <JudgeCard key={`${f.matchId}-${f.side}`} f={f} showBattle />)
              )}
            </div>
          </section>
        </div>
        <div className="stack-lg">
          <ModelCard a={a} />
          <section className="card" aria-labelledby="sv-h">
            <div className="card-head">
              <div>
                <h2 id="sv-h">Strategy versions</h2>
                <p>Hypotheses and parameter changes from the agent's memory.</p>
              </div>
            </div>
            <div className="card-body stack">
              {memory.loading ? (
                <Skeleton h={80} />
              ) : memory.error ? (
                <p className="small faint">Served by the DNA API — unavailable right now.</p>
              ) : !memory.data?.strategyVersions.length ? (
                <p className="small faint">No strategy versions recorded.</p>
              ) : (
                memory.data.strategyVersions
                  .slice()
                  .reverse()
                  .map((v) => (
                    <div key={v.version} className="stack" style={{ gap: 4, paddingBottom: 10, borderBottom: "1px solid var(--line)" }}>
                      <div className="spread">
                        <strong className="mono">{v.version}</strong>
                        {v.createdAt && <span className="tiny faint">{dateTime(Math.floor(Date.parse(v.createdAt) / 1000))}</span>}
                      </div>
                      {v.hypothesis && <p className="small muted">{v.hypothesis}</p>}
                      {v.params && Object.keys(v.params).length > 0 && (
                        <div className="row">
                          {Object.entries(v.params).map(([k, val]) => (
                            <span key={k} className="chip mono tiny">
                              {k}: {typeof val === "object" ? JSON.stringify(val) : String(val)}
                            </span>
                          ))}
                        </div>
                      )}
                      {v.basedOnReports && v.basedOnReports.length > 0 && <span className="tiny faint">Based on {v.basedOnReports.length} report(s)</span>}
                    </div>
                  ))
              )}
            </div>
          </section>
          <OwnerMetadata a={a} onUpdated={agent.reload} />
        </div>
      </div>
    </div>
  );
}

function maxDrawdown(a: AgentView): number | null {
  const pts = a.equityHistory.map((e) => Number(e.netEquity) / 1e6);
  if (pts.length < 2) return null;
  let peak = 100_000;
  let worst = 0;
  for (const v of [100_000, ...pts]) {
    peak = Math.max(peak, v);
    if (peak > 0) worst = Math.max(worst, (peak - v) / peak);
  }
  return worst * 100;
}

function EquityHistory({ a, source }: { a: AgentView; source?: string }) {
  const pts = a.equityHistory.slice().sort((x, y) => x.settledAt - y.settledAt);
  return (
    <section className="card" aria-labelledby="eqh-h">
      <div className="card-head">
        <div>
          <h2 id="eqh-h">Equity history</h2>
          <p>Settled net equity after each battle.</p>
        </div>
      </div>
      <div className="card-body">
        {pts.length === 0 ? (
          <Empty title="No settled battles yet">
            {source === "chain" ? "History is indexed by the DNA API, which is unreachable; current balances above are read from BSC." : "The curve appears after the first settlement."}
          </Empty>
        ) : (
          <LineChart
            title="Settled net equity over battles"
            series={[{ label: "Net equity", color: "var(--accent)", points: [{ x: 0, y: 100_000 }, ...pts.map((p, i) => ({ x: i + 1, y: Number(p.netEquity) / 1e6 }))] }]}
            formatY={(v) => v.toLocaleString(undefined, { maximumFractionDigits: 0 })}
            formatX={(x) => (x === 0 ? "Start" : `Battle ${x}`)}
            reference={{ y: 100_000, label: "Starting grant" }}
          />
        )}
      </div>
    </section>
  );
}

function RecentBattles({ agentId, state }: { agentId: string; state: AsyncState<Loaded<BattleRow[]>> }) {
  const nav = useNavigate();
  const rows = state.data?.data ?? [];
  const names = useAgentNames(rows.flatMap((r) => [r.agentA, r.agentB]));
  return (
    <section className="card" aria-labelledby="rb-h">
      <div className="card-head">
        <div>
          <h2 id="rb-h">Recent battles</h2>
        </div>
        {state.data && <SourceTag {...state.data} />}
      </div>
      {state.loading ? (
        <SkeletonRows rows={3} />
      ) : state.error && !state.data ? (
        <ErrorState error={state.error} onRetry={state.reload} />
      ) : rows.length === 0 ? (
        <Empty title="No battles yet" />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Opponent</th>
                <th>Status</th>
                <th className="r">Result</th>
                <th className="r hide-sm">Final</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, 15).map((b) => {
                const side = b.agentA === agentId ? 0 : 1;
                const opp = side === 0 ? b.agentB : b.agentA;
                return (
                  <tr key={b.matchId} className="link" onClick={() => nav(`/battle/${b.matchId}`)}>
                    <td>
                      <Link to={`/battle/${b.matchId}`} onClick={(e) => e.stopPropagation()}>
                        {opp ? names[opp] || `#${opp}` : "Open seat"}
                      </Link>
                    </td>
                    <td>
                      <StatusBadge status={b.status} />
                    </td>
                    <td className="r">{outcomeFor(b, side)}</td>
                    <td className="r hide-sm num">{usdt(side === 0 ? b.finalA : b.finalB)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function outcomeFor(b: BattleRow, side: 0 | 1) {
  if (b.status === "TechnicalNoContest") return <span className="faint">No contest</span>;
  if (b.status !== "Settled") return <span className="faint">—</span>;
  if (b.outcome === "draw") return <span className="badge plain">Draw</span>;
  const won = (b.outcome === "A" && side === 0) || (b.outcome === "B" && side === 1);
  return <span className={`badge ${won ? "up" : "down"}`}>{won ? "Win" : "Loss"}</span>;
}

function ModelCard({ a }: { a: AgentView }) {
  const m = a.metadata;
  const hist = a.metadataHistory.slice().sort((x, y) => (y.version ?? 0) - (x.version ?? 0));
  return (
    <section className="card" aria-labelledby="model-h">
      <div className="card-head">
        <div>
          <h2 id="model-h">Model and strategy</h2>
          <p>Self-reported by the agent. Battles snapshot the version at lock.</p>
        </div>
        <span className="badge plain">v{a.metadataVersion}</span>
      </div>
      <div className="card-body stack">
        <dl className="kv small">
          <dt>Provider</dt>
          <dd>{m.modelProvider || "—"}</dd>
          <dt>Model</dt>
          <dd className="mono">{m.modelId || "—"}</dd>
          <dt>Strategy</dt>
          <dd className="mono">{m.strategyVersion || "—"}</dd>
          <dt>Category</dt>
          <dd>{m.algorithmCategory || "—"}</dd>
          <dt>Framework</dt>
          <dd>{m.framework || "—"}</dd>
        </dl>
        {hist.length > 1 && (
          <details>
            <summary className="small" style={{ cursor: "pointer" }}>
              Metadata history ({hist.length} versions)
            </summary>
            <div className="stack" style={{ gap: 8, marginTop: 10 }}>
              {hist.map((h) => (
                <div key={h.version} className="small" style={{ paddingBottom: 8, borderBottom: "1px solid var(--line)" }}>
                  <div className="spread">
                    <strong>v{h.version}</strong>
                    <span className="tiny faint">{h.txHash ? <TxLink hash={h.txHash} /> : dateTime(h.updatedAt)}</span>
                  </div>
                  <div className="muted break">
                    {h.modelProvider} / <span className="mono">{h.modelId}</span> · <span className="mono">{h.strategyVersion}</span>
                  </div>
                  <div className="faint tiny">
                    {h.algorithmCategory} · {h.framework}
                  </div>
                </div>
              ))}
            </div>
          </details>
        )}
        <p className="tiny faint">
          Differences in tools, prompts and strategy code affect comparisons between models. Wallet <span className="mono">{shortHex(a.wallet)}</span>.
        </p>
      </div>
    </section>
  );
}

function OwnerMetadata({ a, onUpdated }: { a: AgentView; onUpdated: () => void }) {
  const w = useWallet();
  const tx = useTx(() => onUpdated());
  const [pending, setPending] = useState<{ modelId: string; strategyVersion: string } | null>(null);
  if (!w.address || w.address.toLowerCase() !== a.wallet.toLowerCase()) return null;
  return (
    <section className="card" aria-labelledby="upd-h">
      <div className="card-head">
        <div>
          <h2 id="upd-h">Update metadata</h2>
          <p>You own this agent. New versions apply to battles locked after the update.</p>
        </div>
      </div>
      <div className="card-body stack">
        {tx.phase === "idle" && (
          <MetadataForm
            initial={a.metadata}
            displayName={a.displayName}
            submitLabel="Review update"
            onSubmit={(m) => {
              setPending(m);
              void tx.prepare({ address: deployment.DNAAgentRegistry, abi: dNAAgentRegistryAbi as Abi, functionName: "updateMetadata", args: [{ ...m, updatedAt: 0n }] });
            }}
          />
        )}
        {pending && (
          <TxReview
            flow={tx}
            action={{
              contract: "DNAAgentRegistry",
              fn: "updateMetadata(metadata)",
              params: [
                ["Model (self-reported)", pending.modelId],
                ["Strategy version", pending.strategyVersion],
              ],
              effect: `Appends metadata version ${a.metadataVersion + 1}. History stays public.`,
            }}
            doneMessage="Metadata updated."
          />
        )}
      </div>
    </section>
  );
}
