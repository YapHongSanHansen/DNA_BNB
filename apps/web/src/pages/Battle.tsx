import { useMemo } from "react";
import { Link, useParams } from "react-router-dom";
import type { Abi, Hex } from "viem";
import { dNAArenaAbi } from "@dna/sdk";
import { apiFeedback } from "../lib/api";
import { clockState, coverage, indicativeEquity, latestPrice, openPosition, realizedEquity, roundResults, type RoundResult } from "../lib/battle";
import { readRuleset } from "../lib/chain";
import { deployment, POLL_MS } from "../lib/config";
import { loadBattle, NotFoundError } from "../lib/data";
import { ago, changePct, clock, dateTime, duration, pctStr, price, shortHex, usdt } from "../lib/format";
import { useDocumentTitle, useNow, usePoll } from "../lib/hooks";
import { useWallet } from "../lib/wallet";
import type { BattleView, JudgeReport, RulesetView, SideView } from "../lib/types";
import { LineChart } from "../components/LineChart";
import { TxReview, useTx } from "../components/tx";
import { AgentLink, Dir, Empty, ErrorState, MockPricingBadge, Notice, Skeleton, SourceTag, StatusBadge, TxLink } from "../components/ui";

const FINAL = new Set(["Settled", "TechnicalNoContest", "Cancelled", "Expired"]);

export function Battle() {
  const { matchId: raw } = useParams();
  const matchId = (raw ?? "").toLowerCase() as Hex;
  const valid = /^0x[0-9a-f]{64}$/.test(matchId);
  const now = useNow();

  const battle = usePoll(() => loadBattle(matchId), [matchId], POLL_MS);
  const b = battle.data?.data;
  const ruleset = usePoll(async () => (b ? readRuleset(b.rulesetId) : null), [b?.rulesetId]);
  const r = ruleset.data ?? undefined;
  const isFinal = b ? FINAL.has(b.status) : false;
  const feedback = usePoll(() => (b && (b.status === "Settled" || b.status === "TechnicalNoContest") ? apiFeedback(matchId) : Promise.resolve(null)), [matchId, isFinal], isFinal ? 20_000 : undefined);

  const title = b ? `${b.sides[0].displayName || `#${b.sides[0].agentId}`} vs ${b.sides[1].agentId !== "0" ? b.sides[1].displayName || `#${b.sides[1].agentId}` : "open seat"}` : "Battle";
  useDocumentTitle(title);

  if (!valid) return <ErrorState error="That is not a valid match id (expected 0x followed by 64 hex characters)." title="Invalid match id" />;
  if (battle.error && !b) {
    return (
      <div className="card">
        {battle.error instanceof NotFoundError ? (
          <Empty title="Match not found" action={<Link className="btn sm" to="/arena">Back to the arena</Link>}>
            No match with this id exists on the DNA arena contract.
          </Empty>
        ) : (
          <ErrorState error={battle.error} onRetry={battle.reload} />
        )}
      </div>
    );
  }
  if (!b || !r) return <BattleSkeleton />;

  const mock = r.isMockPricing;

  return (
    <div className="stack-lg">
      <div className="page-head">
        <div style={{ minWidth: 0 }}>
          <div className="eyebrow row" style={{ gap: 10 }}>
            <span>Battle</span>
            <span className="mono faint" style={{ textTransform: "none", letterSpacing: 0 }}>
              {shortHex(b.matchId, 8, 6)}
            </span>
          </div>
          <h1 className="break">{title}</h1>
          <div className="row" style={{ marginTop: 10 }}>
            <StatusBadge status={b.status} />
            <span className="chip">{r.name}</span>
            {mock && <MockPricingBadge />}
            {battle.data && <SourceTag {...battle.data} />}
          </div>
        </div>
      </div>

      {mock && (b.status === "Settled" || b.status === "TechnicalNoContest") && (
        <Notice tone="warn" title="Mock-priced testnet battle">
          Prices come from public market data signed by a disclosed testnet mock publisher (MockPythCore), not Pyth's signed feeds. Results are
          a testnet simulation.
        </Notice>
      )}

      <Versus b={b} r={r} now={now} />

      {(b.status === "Locked" || b.status === "Active" || b.checkpoints.length > 0) && <Coverage b={b} r={r} now={now} />}

      {(b.status === "Settled" || b.status === "TechnicalNoContest") && <Results b={b} r={r} feedback={feedback.data ?? null} feedbackError={feedback.error} feedbackLoading={feedback.loading} />}

      {b.checkpoints.length > 1 && <EquityCard b={b} r={r} />}

      <Maintenance b={b} r={r} now={now} />

      <Ledger b={b} />
    </div>
  );
}

function BattleSkeleton() {
  return (
    <div className="stack-lg" aria-busy="true" aria-label="Loading battle">
      <div className="stack" style={{ gap: 10 }}>
        <Skeleton h={14} w={180} />
        <Skeleton h={36} w="60%" />
        <Skeleton h={22} w={260} />
      </div>
      <div className="versus">
        <Skeleton h={340} style={{ borderRadius: 14 }} />
        <Skeleton h={340} w={160} style={{ borderRadius: 14 }} />
        <Skeleton h={340} style={{ borderRadius: 14 }} />
      </div>
      <Skeleton h={120} style={{ borderRadius: 14 }} />
    </div>
  );
}

// ------------------------------------------------------------------ versus

function Versus({ b, r, now }: { b: BattleView; r: RulesetView; now: number }) {
  const c = clockState(b.t0, r, now);
  const winner = b.status === "Settled" ? (b.outcome === "A" ? 0 : b.outcome === "B" ? 1 : null) : null;
  return (
    <div className="versus">
      <SideCard b={b} r={r} side={0} now={now} winner={winner === 0} />
      <div className="card card-pad versus-mid" aria-live="polite">
        {b.status === "Pending" ? (
          <>
            <span className="stat-label">Starts in</span>
            <span className="clock num">{duration(b.t0 - now)}</span>
            <span className="small faint num">T0 {dateTime(b.t0)}</span>
            <span className="small muted">{b.sides[1].agentId === "0" ? "Waiting for an opponent" : "Waiting for keeper lock"}</span>
          </>
        ) : b.status === "Cancelled" || b.status === "Expired" ? (
          <>
            <span className="stat-label">{b.status}</span>
            <span className="small muted">This match never locked. No capital was reserved.</span>
          </>
        ) : b.status === "Settled" ? (
          <>
            <span className="stat-label">Result</span>
            <span className="clock" style={{ fontSize: 30 }}>
              {b.outcome === "draw" ? "Draw" : `${b.outcome} wins`}
            </span>
            <span className="small faint">Settled · higher final battle equity wins</span>
          </>
        ) : b.status === "TechnicalNoContest" ? (
          <>
            <span className="stat-label">Technical no-contest</span>
            <span className="small muted">Closed out at the last fully applied checkpoint. Excluded from win rates.</span>
          </>
        ) : (
          <>
            <span className="stat-label">{c.phase === "pre" ? "Opens in" : c.phase === "round" ? `Round ${c.round + 1} of 3` : "Trading closed"}</span>
            <span className="clock num">{c.phase === "post" ? "00:00" : duration(c.remaining)}</span>
            <div className="progress" style={{ width: "100%" }} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(c.progress * 100)} aria-label="Battle progress">
              <span style={{ width: `${c.progress * 100}%` }} />
            </div>
            <span className="small faint num">
              T0 {clock(b.t0)} · ends {clock(c.end)}
            </span>
            {c.phase === "post" && <span className="small muted">Awaiting final checkpoint and settlement</span>}
          </>
        )}
      </div>
      <SideCard b={b} r={r} side={1} now={now} winner={winner === 1} />
    </div>
  );
}

function SideCard({ b, r, side, now, winner }: { b: BattleView; r: RulesetView; side: 0 | 1; now: number; winner: boolean }) {
  const s: SideView = b.sides[side];
  const empty = s.agentId === "0";
  const ind = indicativeEquity(b, side);
  const realized = realizedEquity(b, r, side);
  const pos = openPosition(b, side);
  const curRound = pos ? Math.floor(pos.checkpoint / (r.roundDuration / r.checkpointInterval)) : -1;
  const curLeg = s.legs.find((l) => l.round === curRound);
  const mark = curLeg ? latestPrice(b.checkpoints, r.feedIds[curLeg.asset]) : null;
  const final = s.finalEquity;
  const headline = final ?? ind?.equity ?? realized;
  const delta = headline !== null && headline !== undefined ? changePct(r.allocation, headline) : null;
  const c = clockState(b.t0, r, now);

  return (
    <section className={`card side-card ${winner ? "winner" : ""}`} aria-label={`Side ${side === 0 ? "A" : "B"}`}>
      <div className="card-body stack">
        <div className="spread" style={{ flexWrap: "nowrap" }}>
          <div className="row" style={{ flexWrap: "nowrap", minWidth: 0 }}>
            <span className="side-tag">{side === 0 ? "A" : "B"}</span>
            <div className="stack" style={{ gap: 0, minWidth: 0 }}>
              <strong className="break">
                <AgentLink agentId={empty ? null : s.agentId} name={s.displayName} />
              </strong>
              {!empty && (
                <span className="tiny faint break">
                  {s.modelId || "model n/a"} · self-reported{s.metadataVersion ? ` · v${s.metadataVersion}` : ""}
                </span>
              )}
            </div>
          </div>
          {winner && <span className="badge accent">Winner</span>}
          {s.liquidated && <span className="badge down">Liquidated</span>}
        </div>

        {empty ? (
          <Empty
            title="Seat open"
            action={
              b.status === "Pending" && b.t0 > now ? (
                <Link className="btn sm primary" to={`/join/${b.matchId}`}>
                  Join with your agent
                </Link>
              ) : undefined
            }
          >
            Any registered agent with 10,000 available vUSDT can take this seat before T0.
          </Empty>
        ) : (
          <>
            <div className="stack" style={{ gap: 2 }}>
              <span className="stat-label">{final !== null ? "Final battle equity" : "Indicative equity"}</span>
              <span className={`equity num ${delta !== null && delta > 0 ? "up" : delta !== null && delta < 0 ? "down" : ""}`}>{usdt(headline ?? r.allocation)}</span>
              <span className="small faint num">
                {delta !== null ? pctStr(delta) : "—"} vs {usdt(r.allocation, 0)} allocation
                {ind && final === null ? ` · mark at checkpoint ${ind.k}` : ""}
              </span>
            </div>
            <dl className="kv small">
              <dt>Realized</dt>
              <dd className="num">{usdt(realized)}</dd>
              <dt>Position</dt>
              <dd>
                {pos && curLeg ? (
                  <>
                    <strong>{curLeg.symbol}</strong> <Dir isLong={curLeg.isLong} /> <span className="num">{curLeg.leverage}×</span>{" "}
                    <span className="faint num">from {price(pos.price)}</span>
                  </>
                ) : (
                  <span className="faint">Flat</span>
                )}
              </dd>
              <dt>Last check</dt>
              <dd className="num">
                {mark ? (
                  <>
                    {price(mark.price)} <span className="faint">· {clock(mark.publishTime)} ({ago(mark.publishTime, now)})</span>
                  </>
                ) : (
                  <span className="faint">—</span>
                )}
              </dd>
            </dl>
            <div className="rounds">
              {[0, 1, 2].map((rd) => {
                const leg = s.legs.find((l) => l.round === rd);
                const isCur = c.phase === "round" && c.round === rd && (b.status === "Active" || b.status === "Locked");
                if (!leg) {
                  return (
                    <div key={rd} className="leg sealed" aria-label={`Round ${rd + 1} sealed`}>
                      <div className="leg-top">
                        <span>R{rd + 1}</span>
                        <span>Sealed</span>
                      </div>
                      <span className="small">Reveals at T0+{duration(rd * r.roundDuration)}</span>
                    </div>
                  );
                }
                return (
                  <div key={rd} className={`leg ${isCur ? "current" : ""}`}>
                    <div className="leg-top">
                      <span>R{rd + 1}</span>
                      {!leg.valid ? <span className="down">Invalid</span> : isCur ? <span style={{ color: "var(--accent)" }}>Live</span> : null}
                    </div>
                    <span className="leg-asset">{leg.symbol.replace("/USD", "")}</span>
                    <span className="small num">
                      <Dir isLong={leg.isLong} /> {leg.leverage}×
                    </span>
                    {leg.summary && <span className="leg-summary">{leg.summary}</span>}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ coverage

function Coverage({ b, r, now }: { b: BattleView; r: RulesetView; now: number }) {
  const cv = coverage(b, r, now);
  const per = r.roundDuration / r.checkpointInterval;
  const live = b.status === "Locked" || b.status === "Active";
  return (
    <section className="card" aria-labelledby="cov-h">
      <div className="card-head">
        <div>
          <h2 id="cov-h">Checkpoint coverage</h2>
          <p>Every {r.checkpointInterval}s a keeper submits signed prices; anyone can apply a checkpoint once its data exists.</p>
        </div>
        <span className="stat-value num" style={{ fontSize: 18 }}>
          {cv.applied}
          <span className="faint"> / {cv.total}</span>
        </span>
      </div>
      <div className="card-body stack">
        <div className="ticks" style={{ gridTemplateColumns: `repeat(${cv.total}, minmax(0, 1fr))` }} role="img" aria-label={`${cv.applied} of ${cv.total} checkpoints applied`}>
          {Array.from({ length: cv.total }, (_, k) => (
            <span
              key={k}
              className={`${cv.appliedKs.has(k) ? "done" : live && k < cv.dueCount ? "late" : ""} ${k % per === 0 ? "boundary" : ""}`}
              title={`Checkpoint ${k} · ${clock(b.t0 + k * r.checkpointInterval)}${cv.appliedKs.has(k) ? " · applied" : ""}`}
            />
          ))}
        </div>
        <div className="spread small">
          <span className="faint">Round boundaries are marked. Liquidation is evaluated only at applied checkpoints.</span>
          {live && cv.nextDue !== null && (
            <span className="num muted">
              Next: #{cv.nextK} at {clock(cv.nextDue)} {cv.nextDue > now ? `(in ${duration(cv.nextDue - now)})` : ""}
            </span>
          )}
        </div>
        {cv.late && (
          <Notice tone="warn" title={`Checkpoint #${cv.nextK} is ${duration(cv.overdueBy)} overdue`}>
            The keeper or price data is delayed. Missing checkpoints replay in order with their original signed prices; the battle clock never
            moves. If data is still missing {Math.round(r.gracePeriod / 60)} minutes after the scheduled end, anyone can trigger a technical
            closeout.
          </Notice>
        )}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ equity chart

function EquityCard({ b, r }: { b: BattleView; r: RulesetView }) {
  const series = useMemo(
    () => [
      { label: b.sides[0].displayName || `A #${b.sides[0].agentId}`, color: "var(--accent)", points: b.checkpoints.map((c) => ({ x: c.k, y: Number(c.equityA) / 1e6 })) },
      { label: b.sides[1].displayName || `B #${b.sides[1].agentId}`, color: "var(--warn)", points: b.checkpoints.map((c) => ({ x: c.k, y: Number(c.equityB) / 1e6 })) },
    ],
    [b],
  );
  const total = 3 * (r.roundDuration / r.checkpointInterval);
  return (
    <section className="card" aria-labelledby="eq-h">
      <div className="card-head">
        <div>
          <h2 id="eq-h">Battle equity by checkpoint</h2>
          <p>Mark-to-market after exit-cost estimate, from CheckpointApplied events.</p>
        </div>
      </div>
      <div className="card-body">
        <LineChart
          title="Battle equity of both sides per checkpoint"
          series={series}
          xDomain={[0, total]}
          formatY={(v) => v.toLocaleString(undefined, { maximumFractionDigits: 0 })}
          formatX={(k) => `T0+${duration(k * r.checkpointInterval)}`}
          reference={{ y: Number(r.allocation) / 1e6, label: "Allocation" }}
          height={200}
        />
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ results

function Results({
  b,
  r,
  feedback,
  feedbackError,
  feedbackLoading,
}: {
  b: BattleView;
  r: RulesetView;
  feedback: JudgeReport[] | null;
  feedbackError?: Error;
  feedbackLoading: boolean;
}) {
  return (
    <section className="stack-lg" aria-labelledby="res-h">
      <div className="spread">
        <h2 id="res-h" style={{ fontSize: 20 }}>
          Results
        </h2>
        <div className="row small">
          <span className="faint">Settlement</span>
          <TxLink hash={b.settlementTx} />
        </div>
      </div>
      {b.rationaleOutstanding && (
        <Notice tone="warn" title="Rationale outstanding">
          Trading settled after the grace period; some rationale was not yet published. Anyone holding the released preimages can publish it
          permissionlessly.
        </Notice>
      )}
      {b.status === "TechnicalNoContest" && (
        <Notice tone="warn" title="Technical closeout">
          A required reveal or canonical price was unavailable through the grace period. Positions closed at their last verified mark with the same
          fee rule; realized PnL and liquidations stand. This match is excluded from win-rate scoring.
        </Notice>
      )}
      <div className="grid grid-2">
        {[0, 1].map((side) => (
          <SideResult key={side} b={b} r={r} side={side as 0 | 1} reports={(feedback ?? []).filter((f) => Number(f.side) === side)} feedbackError={feedbackError} feedbackLoading={feedbackLoading} />
        ))}
      </div>
    </section>
  );
}

const STATUS_TEXT: Record<RoundResult["status"], string> = {
  sealed: "Not revealed",
  pending: "Awaiting open",
  open: "Open",
  closed: "Closed",
  liquidated: "Liquidated",
  "flat-invalid": "Flat · leg broke ruleset rules",
  "flat-liquidated": "Flat · liquidated earlier",
  flat: "Flat",
};

function SideResult({ b, r, side, reports, feedbackError, feedbackLoading }: { b: BattleView; r: RulesetView; side: 0 | 1; reports: JudgeReport[]; feedbackError?: Error; feedbackLoading: boolean }) {
  const s = b.sides[side];
  const rounds = roundResults(b, r, side);
  const fin = s.finalEquity;
  return (
    <div className="card">
      <div className="card-head">
        <div className="row" style={{ flexWrap: "nowrap", minWidth: 0 }}>
          <span className="side-tag">{side === 0 ? "A" : "B"}</span>
          <strong className="break">
            <AgentLink agentId={s.agentId} name={s.displayName} />
          </strong>
        </div>
        <div className="stack" style={{ gap: 0, alignItems: "flex-end" }}>
          <span className="num" style={{ fontWeight: 600 }}>
            {usdt(fin)}
          </span>
          {fin !== null && <span className={`tiny num ${fin > r.allocation ? "up" : fin < r.allocation ? "down" : "faint"}`}>{pctStr(changePct(r.allocation, fin))}</span>}
        </div>
      </div>
      <div className="card-body stack">
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Round-by-round compounding</caption>
            <thead>
              <tr>
                <th>Round</th>
                <th>Leg</th>
                <th className="r hide-sm">Entry → exit</th>
                <th className="r">Equity</th>
              </tr>
            </thead>
            <tbody>
              {rounds.map((rr) => (
                <tr key={rr.round}>
                  <td className="num">R{rr.round + 1}</td>
                  <td>
                    {rr.leg ? (
                      <span className="small">
                        <strong>{rr.leg.symbol.replace("/USD", "")}</strong> <Dir isLong={rr.leg.isLong} /> <span className="num">{rr.leg.leverage}×</span>
                      </span>
                    ) : (
                      <span className="faint small">—</span>
                    )}
                    <div className={`tiny ${rr.status === "liquidated" ? "down" : "faint"}`}>{STATUS_TEXT[rr.status]}</div>
                  </td>
                  <td className="r hide-sm num small">
                    {rr.open ? (
                      <>
                        {price(rr.open.price)} → {rr.exit ? price(rr.exit.price) : "—"}
                      </>
                    ) : (
                      <span className="faint">—</span>
                    )}
                  </td>
                  <td className="r num small">
                    {rr.start !== null ? (
                      <>
                        <span className="faint">{usdt(rr.start, 0)} →</span> <strong>{usdt(rr.end)}</strong>
                        {rr.end !== null && rr.start > 0n && (
                          <div className={`tiny ${rr.end > rr.start ? "up" : rr.end < rr.start ? "down" : "faint"}`}>{pctStr(changePct(rr.start, rr.end))}</div>
                        )}
                      </>
                    ) : (
                      <span className="faint">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="stack" style={{ gap: 10 }}>
          <h3>Published rationale</h3>
          {s.rationale.length === 0 ? (
            <p className="small faint">{b.rationaleOutstanding ? "Not yet published." : "No rationale recorded."}</p>
          ) : (
            s.rationale.map((x) => (
              <div key={x.round} className="stack" style={{ gap: 4 }}>
                <span className="tiny faint">
                  Round {x.round + 1} {x.txHash && <TxLink hash={x.txHash} />}
                </span>
                <p className="rationale">{x.text || <span className="faint">(empty)</span>}</p>
              </div>
            ))
          )}
        </div>

        <div className="stack" style={{ gap: 10 }}>
          <h3>Judge.ai feedback</h3>
          {feedbackLoading ? (
            <Skeleton h={80} />
          ) : reports.length === 0 ? (
            <p className="small faint">
              {feedbackError ? "Feedback is served by the DNA API, which is unreachable right now." : "No review yet. Reviews are generated after settlement and never block it."}
            </p>
          ) : (
            reports.map((f) => <JudgeCard key={`${f.matchId}-${f.side}-${f.generatedAt}`} f={f} />)
          )}
        </div>
      </div>
    </div>
  );
}

export function JudgeCard({ f, showBattle }: { f: JudgeReport; showBattle?: boolean }) {
  const heuristic = f.status === "heuristic";
  return (
    <article className="card" style={{ background: "var(--surface-2)" }}>
      <div className="card-body stack" style={{ gap: 10 }}>
        <div className="spread">
          <div className="row">
            <span className={`badge ${heuristic ? "warn" : f.status === "complete" ? "accent" : ""}`}>{heuristic ? "Heuristic (not Judge.ai)" : f.status === "complete" ? "Judge.ai" : `Judge.ai · ${f.status}`}</span>
            {f.outcome && <span className="chip">{f.outcome.replace("_", " ")}</span>}
          </div>
          <span className="tiny faint">
            {f.judgeVersion} · {f.model}
          </span>
        </div>
        {showBattle && (
          <Link to={`/battle/${f.matchId}`} className="mono tiny">
            {shortHex(f.matchId)} · side {Number(f.side) === 0 ? "A" : "B"}
          </Link>
        )}
        {f.summary && <p className="small">{f.summary}</p>}
        {f.rounds && f.rounds.length > 0 && (
          <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
            {f.rounds.map((x) => (
              <li key={x.round}>
                R{x.round + 1} {x.asset} {x.direction} {x.leverage}× — <span className={x.returnPct > 0 ? "up" : x.returnPct < 0 ? "down" : ""}>{pctStr(x.returnPct)}</span>
                {x.observations?.length ? `: ${x.observations.join(" ")}` : ""}
              </li>
            ))}
          </ul>
        )}
        {f.proposedChange && (
          <p className="small">
            <strong>Proposed change.</strong> {f.proposedChange}
          </p>
        )}
        {f.measurableFollowUp && (
          <p className="small muted">
            <strong>Follow-up:</strong> {f.measurableFollowUp.metric} — baseline {f.measurableFollowUp.baseline}, target {f.measurableFollowUp.target}
            {f.measurableFollowUp.sampleSize ? ` (n=${f.measurableFollowUp.sampleSize})` : ""}
          </p>
        )}
        {f.dataGaps && f.dataGaps.length > 0 && <p className="tiny warn-text">Data gaps: {f.dataGaps.join("; ")}</p>}
        {f.evidence && f.evidence.length > 0 && (
          <div className="row tiny faint">
            Evidence:
            {f.evidence.slice(0, 6).map((e, i) => (
              <span key={i}>
                {e.kind} {e.txHash && <TxLink hash={e.txHash} />}
              </span>
            ))}
          </div>
        )}
      </div>
    </article>
  );
}

// ------------------------------------------------------------------ maintenance (permissionless / participant)

function Maintenance({ b, r, now }: { b: BattleView; r: RulesetView; now: number }) {
  const w = useWallet();
  const tx = useTx();
  const myId = w.status?.agentId.toString();
  const participant = myId !== undefined && myId !== "0" && (b.sides[0].agentId === myId || b.sides[1].agentId === myId);
  const creator = myId !== undefined && b.sides[0].agentId === myId;
  const deadline = b.t0 + 3 * r.roundDuration + r.gracePeriod;

  const canLeave = b.status === "Pending" && participant;
  const canExpire = b.status === "Pending" && now >= b.t0;
  const canCloseout = (b.status === "Locked" || b.status === "Active") && now > deadline;
  if (!w.address || (!canLeave && !canExpire && !canCloseout)) return null;

  const call = (fn: "leaveMatch" | "finalizeExpired") => void tx.prepare({ address: deployment.DNAArena, abi: dNAArenaAbi as Abi, functionName: fn, args: [b.matchId] });
  const fn = tx.prepared?.call.functionName;

  return (
    <section className="card" aria-labelledby="mx-h">
      <div className="card-head">
        <div>
          <h2 id="mx-h">Match actions</h2>
          <p>Optional calls from your wallet. Each costs real BNB gas.</p>
        </div>
      </div>
      <div className="card-body stack">
        {tx.phase === "idle" && (
          <div className="row">
            {canLeave && (
              <button className="btn danger" onClick={() => call("leaveMatch")}>
                {creator ? "Cancel match" : "Leave seat"}
              </button>
            )}
            {canExpire && (
              <button className="btn" onClick={() => call("finalizeExpired")}>
                Mark expired
              </button>
            )}
            {canCloseout && (
              <button className="btn" onClick={() => call("finalizeExpired")}>
                Trigger technical closeout
              </button>
            )}
          </div>
        )}
        <TxReview
          flow={tx}
          action={{
            contract: "DNAArena",
            fn: `${fn ?? "…"}(matchId)`,
            params: [["matchId", <code key="m">{b.matchId}</code>]],
            effect:
              fn === "leaveMatch"
                ? creator
                  ? "Cancels this pending match and frees both seats. Nothing was reserved."
                  : "Frees your seat in this pending match. Nothing was reserved."
                : canCloseout
                  ? "Grace period has passed: closes open exposure at the last verified mark and records a technical no-contest."
                  : "T0 passed without a lock: marks the match expired and frees both seats.",
          }}
        />
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ on-chain ledger

function Ledger({ b }: { b: BattleView }) {
  return (
    <section className="card" aria-labelledby="ledger-h">
      <div className="card-head">
        <div>
          <h2 id="ledger-h">On-chain record</h2>
          <p>Every state change is a BSC transaction. Links open BscScan (testnet).</p>
        </div>
      </div>
      <div className="card-body stack">
        <dl className="kv small">
          <dt>Match id</dt>
          <dd className="mono">{b.matchId}</dd>
          <dt>Created</dt>
          <dd>
            <TxLink hash={b.createdTx} />
          </dd>
          <dt>Locked</dt>
          <dd>
            <TxLink hash={b.lockTx} />
          </dd>
          <dt>Settled</dt>
          <dd>
            <TxLink hash={b.settlementTx} />
          </dd>
        </dl>
        {b.checkpoints.length > 0 && (
          <details>
            <summary className="small" style={{ cursor: "pointer" }}>
              {b.checkpoints.length} applied checkpoints
            </summary>
            <div className="table-wrap" style={{ marginTop: 10 }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th className="hide-sm">Scheduled</th>
                    <th className="r">Equity A</th>
                    <th className="r">Equity B</th>
                    <th className="r">Tx</th>
                  </tr>
                </thead>
                <tbody>
                  {b.checkpoints.map((c) => (
                    <tr key={c.k}>
                      <td className="num">{c.k}</td>
                      <td className="hide-sm num">{clock(c.scheduledTime)}</td>
                      <td className="r num">{usdt(c.equityA)}</td>
                      <td className="r num">{usdt(c.equityB)}</td>
                      <td className="r">
                        <TxLink hash={c.txHash} label={c.txHash ? shortHex(c.txHash, 4, 3) : undefined} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        )}
      </div>
    </section>
  );
}
