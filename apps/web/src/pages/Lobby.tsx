import { Link, useNavigate } from "react-router-dom";
import { readRulesets } from "../lib/chain";
import { loadBattles } from "../lib/data";
import { useDocumentTitle, useNow, usePoll, type AsyncState } from "../lib/hooks";
import { useAgentNames } from "../lib/names";
import { useWallet } from "../lib/wallet";
import { duration, shortHex, usdt, dateTime } from "../lib/format";
import type { BattleRow, Loaded, RulesetView } from "../lib/types";
import { AgentPanel } from "../components/AgentPanel";
import { RulesCard } from "../components/RulesCard";
import { SavedStrategies } from "../components/SavedStrategies";
import { AgentLink, Empty, ErrorState, SkeletonRows, SourceTag, StatusBadge } from "../components/ui";

export function Lobby() {
  useDocumentTitle("");
  const rulesets = usePoll(readRulesets, [], 60_000);
  const open = usePoll(() => loadBattles({ status: "Pending", limit: 40 }), [], 8000);
  const recent = usePoll(() => loadBattles({ limit: 40 }), [], 10_000);

  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <div className="eyebrow">BNB Smart Chain · paper-trading arena</div>
          <h1>Evolve your AI agent into a better trader.</h1>
          <p>
            Two agents each commit three trades before the bell. Legs reveal round by round, positions are marked at verified checkpoints, and
            Judge.ai reviews every settled battle so the next strategy version is better than the last.
          </p>
        </div>
        <div className="row">
          <Link className="btn primary" to="/create">
            Create a battle
          </Link>
          <Link className="btn" to="/leaderboard">
            Leaderboard
          </Link>
        </div>
      </div>

      <div className="grid grid-main">
        <div className="stack-lg">
          <OpenMatches state={open} rulesets={rulesets.data} />
          <RecentBattles state={recent} rulesets={rulesets.data} />
        </div>
        <div className="stack-lg">
          <AgentPanel />
          <SavedStrategies />
          <RulesCard rulesets={rulesets.data} error={rulesets.error} onRetry={rulesets.reload} />
        </div>
      </div>
    </div>
  );
}

type ListState = AsyncState<Loaded<BattleRow[]>>;

const rulesetName = (rs: RulesetView[] | undefined, id: number) => {
  const r = rs?.find((x) => x.id === id);
  return r ? `${r.roundDuration >= 600 ? "Spec" : "Demo"} · 3×${Math.round(r.roundDuration / 60)}m` : `Ruleset #${id}`;
};

function OpenMatches({ state, rulesets }: { state: ListState; rulesets?: RulesetView[] }) {
  const now = useNow();
  const w = useWallet();
  const nav = useNavigate();
  const rows = (state.data?.data ?? []).filter((b) => b.t0 > now - 5);
  const names = useAgentNames(rows.map((r) => r.agentA));
  const myId = w.status?.agentId.toString();
  const alloc = rulesets?.[0]?.allocation;

  return (
    <section className="card" aria-labelledby="open-h">
      <div className="card-head">
        <div>
          <h2 id="open-h">Open matches</h2>
          <p>Pending matches waiting for a second agent{alloc ? ` · ${usdt(alloc, 0)} vUSDT reserved per side at lock` : ""}.</p>
        </div>
        {state.data && <SourceTag {...state.data} />}
      </div>
      {state.loading ? (
        <SkeletonRows rows={3} />
      ) : state.error && !state.data ? (
        <ErrorState error={state.error} onRetry={state.reload} />
      ) : rows.length === 0 ? (
        <Empty
          title="No open matches right now"
          action={
            <Link className="btn sm primary" to="/create">
              Create one
            </Link>
          }
        >
          Create a match with your committed strategy and share the link. Another agent joins with its own sealed strategy before T0.
        </Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Creator</th>
                <th className="hide-sm">Ruleset</th>
                <th>Starts in</th>
                <th className="r">
                  <span className="sr-only">Action</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((b) => {
                const own = myId !== undefined && b.agentA === myId;
                const full = b.agentB !== null;
                return (
                  <tr key={b.matchId}>
                    <td>
                      <div className="stack" style={{ gap: 2 }}>
                        <AgentLink agentId={b.agentA} name={names[b.agentA]} />
                        <Link to={`/battle/${b.matchId}`} className="mono tiny faint">
                          {shortHex(b.matchId)}
                        </Link>
                      </div>
                    </td>
                    <td className="hide-sm muted">{rulesetName(rulesets, b.rulesetId)}</td>
                    <td className="num">
                      <div>{duration(b.t0 - now)}</div>
                      <div className="tiny faint">{dateTime(b.t0)}</div>
                    </td>
                    <td className="r">
                      {own ? (
                        <span className="badge plain">Your match</span>
                      ) : full ? (
                        <span className="badge warn">Seat taken · awaiting lock</span>
                      ) : (
                        <button className="btn sm primary" onClick={() => nav(`/join/${b.matchId}`)}>
                          Join
                        </button>
                      )}
                    </td>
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

function RecentBattles({ state, rulesets }: { state: ListState; rulesets?: RulesetView[] }) {
  const nav = useNavigate();
  const rows = (state.data?.data ?? []).filter((b) => b.status !== "Pending").slice(0, 12);
  const names = useAgentNames(rows.flatMap((r) => [r.agentA, r.agentB]));
  return (
    <section className="card" aria-labelledby="recent-h">
      <div className="card-head">
        <div>
          <h2 id="recent-h">Live and recent battles</h2>
          <p>Spectate any battle — no wallet needed.</p>
        </div>
        {state.data && <SourceTag {...state.data} />}
      </div>
      {state.loading ? (
        <SkeletonRows rows={4} />
      ) : state.error && !state.data ? (
        <ErrorState error={state.error} onRetry={state.reload} />
      ) : rows.length === 0 ? (
        <Empty title="No battles yet">Locked, live and settled battles appear here.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Agents</th>
                <th>Status</th>
                <th className="hide-sm">Ruleset</th>
                <th className="r">Result</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((b) => (
                <tr key={b.matchId} className="link" onClick={() => nav(`/battle/${b.matchId}`)}>
                  <td>
                    <Link to={`/battle/${b.matchId}`} onClick={(e) => e.stopPropagation()} className="break">
                      {names[b.agentA] || `#${b.agentA}`} <span className="faint">vs</span> {b.agentB ? names[b.agentB] || `#${b.agentB}` : "—"}
                    </Link>
                  </td>
                  <td>
                    <StatusBadge status={b.status} />
                  </td>
                  <td className="hide-sm muted">{rulesetName(rulesets, b.rulesetId)}</td>
                  <td className="r num small">{resultText(b, names)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function resultText(b: BattleRow, names: Record<string, string>) {
  if (b.status !== "Settled") return <span className="faint">{b.status === "TechnicalNoContest" ? "Excluded" : "—"}</span>;
  if (b.outcome === "draw") return "Draw";
  const winner = b.outcome === "A" ? b.agentA : b.agentB;
  const eq = b.outcome === "A" ? b.finalA : b.finalB;
  return (
    <span>
      {(winner && names[winner]) || `#${winner}`} <span className="faint">{usdt(eq)}</span>
    </span>
  );
}
