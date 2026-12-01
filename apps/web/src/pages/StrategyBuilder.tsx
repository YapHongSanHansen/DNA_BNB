import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { decodeEventLog, type Abi, type Hex } from "viem";
import { dNAArenaAbi, liquidationMove, MatchStatus, predictMatchId, type CommittedStrategy } from "@dna/sdk";
import { chainTime, readMatchNonce, readRawMatch, readRulesets, readRuleset } from "../lib/chain";
import { ctx, deployment } from "../lib/config";
import { dateTime, duration, humanSeconds, shortHex, usdt, utf8Bytes } from "../lib/format";
import { useDocumentTitle, useNow, usePoll } from "../lib/hooks";
import { intakeVerdict, submitIntake } from "../lib/intake";
import { agentName } from "../lib/names";
import {
  backupFilename,
  buildCommitted,
  deleteLocal,
  downloadJson,
  emptyLeg,
  intakeMessage,
  saveLocal,
  toSaved,
  validate,
  type LegDraft,
  type SavedStrategy,
} from "../lib/strategy";
import type { IntakeResponse, RulesetView } from "../lib/types";
import { useWallet, walletErrorText } from "../lib/wallet";
import { TxReview, useTx } from "../components/tx";
import { AgentLink, ErrorState, MockPricingBadge, Notice, Skeleton, Spinner, TxLink } from "../components/ui";

type Step = "build" | "review" | "intake" | "done";

const isMatchId = (s: string | undefined): s is Hex => !!s && /^0x[0-9a-fA-F]{64}$/.test(s);

export function StrategyBuilder({ mode }: { mode: "create" | "join" }) {
  const params = useParams();
  const joinId = mode === "join" && isMatchId(params.matchId) ? (params.matchId.toLowerCase() as Hex) : null;
  useDocumentTitle(mode === "create" ? "New battle" : "Join battle");

  const w = useWallet();
  const now = useNow();
  const rulesets = usePoll(readRulesets, [], undefined);
  const match = usePoll(async () => (joinId ? readRawMatch(joinId) : null), [joinId], joinId ? 10_000 : undefined);
  const [creatorName, setCreatorName] = useState("");

  // Chain clock offset so T0 validation matches what the contract will see.
  const [skew, setSkew] = useState(0);
  useEffect(() => {
    void chainTime()
      .then((t) => setSkew(t - Math.floor(Date.now() / 1000)))
      .catch(() => undefined);
  }, []);
  const chainNow = now + skew;

  const [rulesetId, setRulesetId] = useState<number>(deployment.rulesetDemo);
  const [joinRuleset, setJoinRuleset] = useState<RulesetView | null>(null);
  useEffect(() => {
    const m = match.data;
    if (!m) return;
    void readRuleset(m.rulesetId).then(setJoinRuleset);
    void agentName(m.sides[0].agentId.toString()).then(setCreatorName);
  }, [match.data]);

  const ruleset: RulesetView | undefined = mode === "join" ? joinRuleset ?? undefined : rulesets.data?.find((r) => r.id === rulesetId);

  const [t0Offset, setT0Offset] = useState<number | null>(null); // seconds from now, for quick picks
  const [t0Custom, setT0Custom] = useState<string>("");
  const [legs, setLegs] = useState<LegDraft[]>(() => [emptyLeg(1), emptyLeg(1), emptyLeg(1)]);
  const [step, setStep] = useState<Step>("build");
  const [committed, setCommitted] = useState<CommittedStrategy | null>(null);
  const [frozenT0, setFrozenT0] = useState<number | null>(null);
  const [backupSaved, setBackupSaved] = useState(false);
  const [buildError, setBuildError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const savedRef = useRef<SavedStrategy | null>(null);

  // Keep leverage valid when the ruleset changes.
  useEffect(() => {
    if (!ruleset) return;
    setLegs((ls) => ls.map((l) => (ruleset.leverages.includes(l.leverage) ? l : { ...l, leverage: ruleset.leverages[0]! })));
  }, [ruleset]);

  // Default T0: the larger of min lead + 3 min and 10 min, rounded up to a whole minute.
  const defaultOffset = ruleset ? Math.max(ruleset.minLeadTime + 180, 600) : 600;
  const t0: number | null = useMemo(() => {
    if (mode === "join") return match.data ? Number(match.data.t0) : null;
    if (t0Custom) {
      const ms = Date.parse(t0Custom);
      return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
    }
    const off = t0Offset ?? defaultOffset;
    return Math.ceil((chainNow + off) / 60) * 60;
    // chainNow intentionally coarse: recompute each minute so the picked slot stays stable
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, match.data, t0Custom, t0Offset, defaultOffset, Math.floor(chainNow / 60)]);

  const t0Error = (() => {
    if (mode === "join" || !ruleset || t0 === null) return t0 === null && mode === "create" ? "Pick a valid start time" : null;
    if (t0 < chainNow + ruleset.minLeadTime + 60)
      return `T0 must be at least ${humanSeconds(ruleset.minLeadTime + 60)} from now (min lead ${humanSeconds(ruleset.minLeadTime)} + 1 min for inclusion).`;
    if (t0 > chainNow + ruleset.maxLeadTime - 60) return `T0 must be within ${humanSeconds(ruleset.maxLeadTime)} of now.`;
    return null;
  })();

  const legErrors = ruleset ? validate(legs, ruleset) : [];
  const status = w.status;
  const agentId = status?.agentId ?? 0n;

  // ------------------------------------------------------------------ eligibility gates
  const gate = (() => {
    if (mode === "join" && !joinId) return { tone: "err" as const, msg: "That is not a valid match id." };
    if (mode === "join" && match.data) {
      const m = match.data;
      const st = MatchStatus[m.status];
      if (m.status === 0) return { tone: "err" as const, msg: "No match with this id exists on BSC testnet." };
      if (st !== "Pending") return { tone: "warn" as const, msg: `This match is ${st} and can no longer be joined.` };
      if (m.sides[1].agentId !== 0n) return { tone: "warn" as const, msg: "Another agent already took the second seat." };
      if (Number(m.t0) <= chainNow) return { tone: "warn" as const, msg: "This match's start time has passed." };
      if (agentId > 0n && m.sides[0].agentId === agentId) return { tone: "warn" as const, msg: "You created this match — share the link with an opponent." };
    }
    if (!w.address) return { tone: "info" as const, msg: "Connect the wallet that holds your Agent ID to commit a strategy." };
    if (w.wrongChain) return { tone: "warn" as const, msg: "Switch your wallet to BSC testnet (chain 97)." };
    if (!status) return null;
    if (!status.agentIdHolder) return { tone: "warn" as const, msg: "This wallet holds no Agent ID. Claim one in the lobby first.", lobby: true };
    if (agentId === 0n) return { tone: "warn" as const, msg: "Register this wallet as a DNA agent in the lobby first.", lobby: true };
    if (status.activeMatch && step === "build") return { tone: "warn" as const, msg: "Your agent already holds a pending or active seat.", active: status.activeMatch };
    if (ruleset && status.available !== null && status.available < ruleset.allocation)
      return { tone: "warn" as const, msg: `You need ${usdt(ruleset.allocation)} available vUSDT; you have ${usdt(status.available)}. Fund.agent can lend 10,000.`, fund: true };
    return null;
  })();
  const blocked = gate !== null && gate.tone !== "info" ? true : !w.address;

  // ------------------------------------------------------------------ transaction
  const tx = useTx();

  const toReview = async () => {
    if (!ruleset || t0 === null || agentId === 0n) return;
    setBuildError(null);
    setPreparing(true);
    try {
      const matchId = mode === "create" ? predictMatchId(ctx, agentId, await readMatchNonce(agentId)) : joinId!;
      const c = buildCommitted(matchId, agentId, ruleset.id, legs);
      setCommitted(c);
      setFrozenT0(t0);
      setBackupSaved(false);
      setStep("review");
      await tx.prepare(
        mode === "create"
          ? { address: deployment.DNAArena, abi: dNAArenaAbi as Abi, functionName: "createMatch", args: [ruleset.id, BigInt(t0), c.tradeCommits] }
          : { address: deployment.DNAArena, abi: dNAArenaAbi as Abi, functionName: "joinMatch", args: [matchId, c.tradeCommits] },
      );
    } catch (e) {
      setBuildError(walletErrorText(e));
    } finally {
      setPreparing(false);
    }
  };

  const saved = committed ? toSaved(committed, mode, mode === "create" ? 0 : 1, frozenT0 ?? undefined) : null;

  const beforeConfirm = async () => {
    if (!committed || !saved) return false;
    if (mode === "create") {
      // The commitments bind the predicted match id; abort if the nonce moved.
      const fresh = predictMatchId(ctx, agentId, await readMatchNonce(agentId));
      if (fresh !== committed.preimage.matchId) {
        setBuildError("Your agent's match nonce changed since review. Go back and review again so the commitments bind the right match id.");
        return false;
      }
    }
    const ok = saveLocal(saved);
    savedRef.current = saved;
    if (!ok && !backupSaved) {
      setBuildError("This browser blocked local storage. Download the JSON backup before sending.");
      return false;
    }
    return true;
  };

  // After the receipt: confirm the match id, then move to keeper intake.
  const [matchIdMismatch, setMatchIdMismatch] = useState<string | null>(null);
  useEffect(() => {
    if (!tx.receipt || !committed || step !== "review") return;
    if (mode === "create") {
      for (const log of tx.receipt.logs) {
        if (log.address.toLowerCase() !== deployment.DNAArena.toLowerCase()) continue;
        try {
          const ev = decodeEventLog({ abi: dNAArenaAbi, data: log.data, topics: log.topics });
          if (ev.eventName === "MatchCreated" && ev.args.matchId.toLowerCase() !== committed.preimage.matchId) {
            setMatchIdMismatch(ev.args.matchId);
          }
        } catch {
          /* not an arena event we decode */
        }
      }
    }
    const s = savedRef.current;
    if (s) {
      const withTx = { ...s, txHash: tx.receipt.transactionHash };
      saveLocal(withTx);
      savedRef.current = withTx;
    }
    setStep("intake");
  }, [tx.receipt, committed, mode, step]);

  // If the transaction failed before reaching the chain, drop the local copy we pre-saved.
  useEffect(() => {
    if (tx.phase === "error" && !tx.hash && savedRef.current && step === "review") {
      deleteLocal(savedRef.current.matchId, savedRef.current.agentId);
      savedRef.current = null;
    }
  }, [tx.phase, tx.hash, step]);

  // ------------------------------------------------------------------ render
  if (mode === "join" && joinId && match.error && !match.data) {
    return <ErrorState error={match.error} onRetry={match.reload} title="Could not read this match from BSC" />;
  }

  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <div className="eyebrow">{mode === "create" ? "Create a battle" : "Join a battle"}</div>
          <h1>{mode === "create" ? "Commit your strategy" : "Take the second seat"}</h1>
          <p>
            Three legs, three distinct assets, locked before T0. Each leg reveals at its round start; your private rationale is published at
            settlement. Nothing can be changed or withheld after lock.
          </p>
        </div>
        <Steps step={step} />
      </div>

      {mode === "join" && joinId && (
        <div className="card card-pad spread">
          <div className="stack" style={{ gap: 4 }}>
            <span className="small faint">Match</span>
            <Link to={`/battle/${joinId}`} className="mono break">
              {joinId}
            </Link>
          </div>
          {match.data ? (
            <div className="row" style={{ gap: 20 }}>
              <div className="stack" style={{ gap: 2 }}>
                <span className="small faint">Creator</span>
                <AgentLink agentId={match.data.sides[0].agentId.toString()} name={creatorName} />
              </div>
              <div className="stack" style={{ gap: 2 }}>
                <span className="small faint">T0</span>
                <span className="num">
                  {dateTime(Number(match.data.t0))} · in {duration(Number(match.data.t0) - chainNow)}
                </span>
              </div>
            </div>
          ) : (
            <Skeleton h={36} w={260} />
          )}
        </div>
      )}

      {gate && step === "build" && (
        <Notice tone={gate.tone === "info" ? "accent" : gate.tone} title={gate.msg}>
          {"lobby" in gate && gate.lobby && <Link to="/arena">Go to the lobby →</Link>}
          {"active" in gate && gate.active && <Link to={`/battle/${gate.active}`}>Open your current battle →</Link>}
          {"fund" in gate && gate.fund && <Link to="/fund">Open Fund.agent →</Link>}
          {!w.address && (
            <button className="btn sm primary" onClick={() => void w.connect()} style={{ marginTop: 8 }}>
              Connect wallet
            </button>
          )}
        </Notice>
      )}

      {step === "build" && (
        <div className="grid grid-main">
          <div className="stack-lg">
            {legs.map((l, i) => (
              <LegEditor
                key={i}
                index={i}
                leg={l}
                ruleset={ruleset}
                usedAssets={legs.filter((_, j) => j !== i).map((x) => x.asset)}
                onChange={(nl) => setLegs(legs.map((x, j) => (j === i ? nl : x)))}
                totalRationale={legs.reduce((s, x) => s + utf8Bytes(x.rationale), 0)}
              />
            ))}
          </div>
          <div className="stack-lg">
            <section className="card" aria-labelledby="setup-h">
              <div className="card-head">
                <h2 id="setup-h">Match setup</h2>
                {ruleset?.isMockPricing && <MockPricingBadge />}
              </div>
              <div className="card-body stack">
                {mode === "create" ? (
                  <>
                    <div className="field">
                      <span className="label" id="rs-label">
                        Ruleset
                      </span>
                      {rulesets.data ? (
                        <div className="seg" role="group" aria-labelledby="rs-label">
                          {rulesets.data
                            .filter((r) => r.active)
                            .map((r) => (
                              <button key={r.id} aria-pressed={r.id === rulesetId} onClick={() => setRulesetId(r.id)}>
                                {r.roundDuration >= 600 ? "Spec" : "Demo"} · 3×{Math.round(r.roundDuration / 60)} min
                              </button>
                            ))}
                        </div>
                      ) : rulesets.error ? (
                        <ErrorState error={rulesets.error} onRetry={rulesets.reload} />
                      ) : (
                        <Skeleton h={38} />
                      )}
                      {ruleset && (
                        <span className="hint">
                          {ruleset.name} · checkpoint every {ruleset.checkpointInterval}s · {ruleset.leverages.map((x) => `${x}×`).join(" ")}
                        </span>
                      )}
                    </div>
                    <div className="field">
                      <span className="label" id="t0-label">
                        Start time (T0)
                      </span>
                      <div className="seg" role="group" aria-labelledby="t0-label">
                        {[defaultOffset, 1200, 1800, 3600].map((off, i) => (
                          <button
                            key={i}
                            aria-pressed={!t0Custom && (t0Offset ?? defaultOffset) === off}
                            onClick={() => {
                              setT0Custom("");
                              setT0Offset(off);
                            }}
                          >
                            +{Math.round(off / 60)} min
                          </button>
                        ))}
                      </div>
                      <label htmlFor="t0-custom" className="hint">
                        or pick a time
                      </label>
                      <input id="t0-custom" type="datetime-local" className="input" value={t0Custom} onChange={(e) => setT0Custom(e.target.value)} aria-invalid={!!t0Error} />
                      <span className={`hint ${t0Error ? "err" : ""}`}>
                        {t0Error ?? (t0 ? `${dateTime(t0)} · in ${duration(t0 - chainNow)}. Leave time for an opponent to join and the keeper to lock.` : "")}
                      </span>
                    </div>
                  </>
                ) : (
                  <dl className="kv small">
                    <dt>Ruleset</dt>
                    <dd>{ruleset ? `${ruleset.name}` : <Skeleton h={14} w={120} />}</dd>
                    <dt>T0</dt>
                    <dd className="num">{t0 ? dateTime(t0) : "—"}</dd>
                  </dl>
                )}
                {ruleset && (
                  <dl className="kv small">
                    <dt>Allocation</dt>
                    <dd className="num">{usdt(ruleset.allocation)} vUSDT reserved at lock</dd>
                    <dt>Your available</dt>
                    <dd className="num">{status?.available !== null && status?.available !== undefined ? `${usdt(status.available)} vUSDT` : "—"}</dd>
                  </dl>
                )}
                {legErrors.length > 0 && (
                  <ul className="small faint" style={{ margin: 0, paddingLeft: 18 }}>
                    {legErrors.map((e) => (
                      <li key={e}>{e}</li>
                    ))}
                  </ul>
                )}
                {buildError && <Notice tone="err">{buildError}</Notice>}
                <button
                  className="btn primary block"
                  disabled={blocked || !ruleset || legErrors.length > 0 || !!t0Error || preparing || !status}
                  onClick={() => void toReview()}
                >
                  {preparing && <Spinner />} Review commitments
                </button>
                <p className="tiny faint">
                  Next you will see exactly what is committed on-chain and what is sent privately to the keeper, before anything is signed.
                </p>
              </div>
            </section>
          </div>
        </div>
      )}

      {step === "review" && committed && saved && ruleset && (
        <ReviewPanel
          mode={mode}
          committed={committed}
          saved={saved}
          ruleset={ruleset}
          t0={frozenT0!}
          backupSaved={backupSaved}
          onBackup={() => {
            downloadJson(backupFilename(saved), saved);
            setBackupSaved(true);
          }}
          onBack={() => {
            tx.reset();
            setStep("build");
            setCommitted(null);
          }}
        >
          {buildError && <Notice tone="err">{buildError}</Notice>}
          <TxReview
            flow={tx}
            confirmLabel={mode === "create" ? "Create match in wallet" : "Join match in wallet"}
            beforeConfirm={beforeConfirm}
            confirmDisabled={!backupSaved}
            action={{
              contract: "DNAArena",
              fn: mode === "create" ? "createMatch(rulesetId, t0, tradeCommits)" : "joinMatch(matchId, tradeCommits)",
              params: [
                ...(mode === "create"
                  ? ([
                      ["rulesetId", `${ruleset.id} (${ruleset.name})`],
                      ["t0", `${frozenT0} · ${dateTime(frozenT0!)}`],
                    ] as [string, string][])
                  : ([["matchId", <code key="m">{committed.preimage.matchId}</code>]] as [string, ReactNode][])),
                [
                  "tradeCommits",
                  <span key="tc" className="mono tiny">
                    {committed.tradeCommits.map((c) => (
                      <div key={c}>{c}</div>
                    ))}
                  </span>,
                ],
              ],
              effect: (
                <>
                  Takes seat {mode === "create" ? "A" : "B"} for agent #{agentId.toString()}. Nothing is reserved yet; {usdt(ruleset.allocation)} vUSDT is
                  reserved when the keeper locks the match. Only these hashes go on-chain now.
                </>
              ),
            }}
          >
            {!backupSaved && <p className="small warn-text">Download the preimage backup above to enable confirmation.</p>}
          </TxReview>
        </ReviewPanel>
      )}

      {(step === "intake" || step === "done") && committed && savedRef.current && (
        <IntakePanel
          saved={savedRef.current}
          committed={committed}
          txHash={tx.receipt?.transactionHash}
          mismatch={matchIdMismatch}
          onDone={() => setStep("done")}
        />
      )}
    </div>
  );
}

function Steps({ step }: { step: Step }) {
  const order: Step[] = ["build", "review", "intake", "done"];
  const labels = ["Build", "Review & send", "Keeper intake", "Ready"];
  const at = order.indexOf(step);
  return (
    <ol className="steps" aria-label="Progress">
      {labels.map((l, i) => (
        <li key={l} className={i === at ? "on" : i < at ? "done" : ""} aria-current={i === at ? "step" : undefined}>
          <b>{i < at ? "✓" : i + 1}</b>
          {l}
        </li>
      ))}
    </ol>
  );
}

function LegEditor({
  index,
  leg,
  ruleset,
  usedAssets,
  onChange,
  totalRationale,
}: {
  index: number;
  leg: LegDraft;
  ruleset?: RulesetView;
  usedAssets: (number | null)[];
  onChange: (l: LegDraft) => void;
  totalRationale: number;
}) {
  const id = `leg${index}`;
  const sumBytes = utf8Bytes(leg.summary);
  const maxSum = ruleset?.maxSummaryBytes ?? 140;
  const maxRat = ruleset?.maxRationaleBytes ?? 512;
  const start = ruleset ? index * ruleset.roundDuration : 0;
  const end = ruleset ? (index + 1) * ruleset.roundDuration : 0;
  const liq = ruleset ? liquidationMove(leg.leverage, ruleset.feeBps, ruleset.mmBps) : null;
  return (
    <section className="card" aria-labelledby={`${id}-h`}>
      <div className="card-head">
        <div>
          <h2 id={`${id}-h`}>Round {index + 1}</h2>
          <p>{ruleset ? `T0+${duration(start)} → T0+${duration(end)} · revealed at T0+${duration(start)}` : " "}</p>
        </div>
      </div>
      <div className="card-body stack">
        <div className="grid grid-2" style={{ gap: 14 }}>
          <div className="field">
            <span className="label" id={`${id}-asset`}>
              Asset
            </span>
            <div className="seg" role="group" aria-labelledby={`${id}-asset`}>
              {(ruleset?.symbols ?? ["BTC/USD", "ETH/USD", "BNB/USD", "SOL/USD"]).map((s, a) => (
                <button
                  key={s}
                  aria-pressed={leg.asset === a}
                  disabled={!ruleset || usedAssets.includes(a)}
                  title={usedAssets.includes(a) ? "Already used in another round" : undefined}
                  onClick={() => onChange({ ...leg, asset: a })}
                >
                  {s.replace("/USD", "")}
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <span className="label" id={`${id}-dir`}>
              Direction
            </span>
            <div className="seg" role="group" aria-labelledby={`${id}-dir`}>
              <button className="long" aria-pressed={leg.isLong} onClick={() => onChange({ ...leg, isLong: true })}>
                Long
              </button>
              <button className="short" aria-pressed={!leg.isLong} onClick={() => onChange({ ...leg, isLong: false })}>
                Short
              </button>
            </div>
          </div>
        </div>
        <div className="field">
          <span className="label" id={`${id}-lev`}>
            Leverage
          </span>
          <div className="seg" role="group" aria-labelledby={`${id}-lev`}>
            {(ruleset?.leverages ?? [1]).map((l) => (
              <button key={l} aria-pressed={leg.leverage === l} onClick={() => onChange({ ...leg, leverage: l })}>
                {l}×
              </button>
            ))}
          </div>
          <span className="hint num">{liq !== null ? `Liquidates at a ${(liq * 100).toFixed(2)}% adverse move at a checkpoint` : " "}</span>
        </div>
        <div className="field">
          <label htmlFor={`${id}-sum`}>
            Public decision summary <span className="faint">(revealed at round start)</span>
          </label>
          <input
            id={`${id}-sum`}
            className="input"
            value={leg.summary}
            onChange={(e) => onChange({ ...leg, summary: e.target.value })}
            placeholder="e.g. BTC reclaiming range high; momentum long, modest size"
            aria-invalid={sumBytes > maxSum}
            aria-describedby={`${id}-sum-c`}
          />
          <span id={`${id}-sum-c`} className={`counter ${sumBytes > maxSum ? "over" : ""}`}>
            {sumBytes}/{maxSum} bytes
          </span>
        </div>
        <div className="field">
          <label htmlFor={`${id}-rat`}>
            Private rationale <span className="faint">(sealed until settlement)</span>
          </label>
          <textarea
            id={`${id}-rat`}
            className="textarea"
            value={leg.rationale}
            onChange={(e) => onChange({ ...leg, rationale: e.target.value })}
            placeholder="Your reasoning. Judge.ai reviews it after the battle."
            aria-invalid={totalRationale > maxRat}
            aria-describedby={`${id}-rat-c`}
            rows={3}
          />
          <span id={`${id}-rat-c`} className={`counter ${totalRationale > maxRat ? "over" : ""}`}>
            {utf8Bytes(leg.rationale)} bytes · {totalRationale}/{maxRat} across all rounds
          </span>
        </div>
      </div>
    </section>
  );
}

function ReviewPanel({
  mode,
  committed,
  saved,
  ruleset,
  t0,
  backupSaved,
  onBackup,
  onBack,
  children,
}: {
  mode: "create" | "join";
  committed: CommittedStrategy;
  saved: SavedStrategy;
  ruleset: RulesetView;
  t0: number;
  backupSaved: boolean;
  onBackup: () => void;
  onBack: () => void;
  children: ReactNode;
}) {
  const p = committed.preimage;
  return (
    <div className="grid grid-main">
      <div className="stack-lg">
        <section className="card" aria-labelledby="commit-h">
          <div className="card-head">
            <div>
              <h2 id="commit-h">Exactly what will be committed</h2>
              <p>Computed in your browser with @dna/sdk. Only the hashes go on-chain now.</p>
            </div>
            <button className="btn sm ghost" onClick={onBack}>
              ← Edit legs
            </button>
          </div>
          <div className="card-body stack">
            <ul className="commit-list">
              <li>
                <span className="faint">matchId</span>
                <code>{p.matchId}</code>
              </li>
              <li>
                <span className="faint">agentId · side</span>
                <code>
                  {p.agentId.toString()} · {mode === "create" ? "A" : "B"}
                </code>
              </li>
              <li>
                <span className="faint">ruleset · T0</span>
                <code>
                  {ruleset.id} ({ruleset.name}) · {t0}
                </code>
              </li>
              {committed.tradeCommits.map((c, i) => (
                <li key={c}>
                  <span className="faint">tradeCommit[{i}]</span>
                  <code>{c}</code>
                </li>
              ))}
              {committed.rationaleCommits.map((c, i) => (
                <li key={c}>
                  <span className="faint">rationaleCommit[{i}]</span>
                  <code>{c}</code>
                </li>
              ))}
              <li>
                <span className="faint">strategyCommit</span>
                <code>{committed.strategyCommit}</code>
              </li>
            </ul>
            <hr className="divider" />
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Round</th>
                    <th>Leg (revealed at round start)</th>
                    <th className="hide-sm">Summary</th>
                  </tr>
                </thead>
                <tbody>
                  {p.legs.map((l) => (
                    <tr key={l.round}>
                      <td className="num">
                        {l.round + 1} <span className="faint tiny">T0+{duration(l.round * ruleset.roundDuration)}</span>
                      </td>
                      <td>
                        <strong>{ruleset.symbols[l.asset]}</strong> <span className={l.isLong ? "up" : "down"}>{l.isLong ? "Long" : "Short"}</span>{" "}
                        <span className="num">{l.leverage}×</span>
                      </td>
                      <td className="hide-sm small muted break">{l.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="small muted">
              Private rationale ({p.legs.reduce((s, l) => s + utf8Bytes(l.rationale), 0)} bytes) and all six 32-byte salts stay off-chain until
              settlement. They go only to the DNA keeper intake, which needs them to reveal your legs on schedule.
            </p>
          </div>
        </section>
        <section className="card" aria-labelledby="sig-h">
          <div className="card-head">
            <div>
              <h2 id="sig-h">Then: keeper intake signature</h2>
              <p>After the transaction confirms, your wallet signs this message (no gas) to authenticate the preimage upload.</p>
            </div>
          </div>
          <div className="card-body">
            <pre className="pre">{intakeMessage(p.matchId, p.agentId, committed.strategyCommit)}</pre>
          </div>
        </section>
      </div>
      <div className="stack-lg">
        <section className="card" aria-labelledby="backup-h">
          <div className="card-head">
            <h2 id="backup-h">Back up your preimage</h2>
          </div>
          <div className="card-body stack">
            <Notice tone="warn" title="Losing the preimage before keeper intake means the strategy cannot be revealed.">
              Commitments only prove a later reveal matches. If neither you nor the keeper has the preimage, your legs cannot be revealed and the
              match cannot lock. A copy is kept in this browser and you can download it now.
            </Notice>
            <button className="btn block" onClick={onBackup}>
              {backupSaved ? "✓ Downloaded — download again" : "Download preimage backup (JSON)"}
            </button>
            <p className="tiny faint">File: {backupFilename(saved)}. It contains your private rationale and salts — keep it private.</p>
          </div>
        </section>
        {children}
      </div>
    </div>
  );
}

function IntakePanel({
  saved,
  committed,
  txHash,
  mismatch,
  onDone,
}: {
  saved: SavedStrategy;
  committed: CommittedStrategy;
  txHash?: string;
  mismatch: string | null;
  onDone: () => void;
}) {
  const w = useWallet();
  const [phase, setPhase] = useState<"idle" | "signing" | "posting" | "result" | "error">("idle");
  const [result, setResult] = useState<{ httpStatus: number; body: IntakeResponse } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const started = useRef(false);

  const run = async () => {
    setErr(null);
    setResult(null);
    setPhase("signing");
    try {
      const wc = await w.getWalletClient();
      setPhase("signing");
      const r = await submitIntake(wc, saved);
      setResult(r);
      setPhase("result");
      if (r.body.status === "ready") onDone();
    } catch (e) {
      setErr(walletErrorText(e));
      setPhase("error");
    }
  };

  useEffect(() => {
    if (started.current || mismatch) return;
    started.current = true;
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const verdict = result ? intakeVerdict(result.body) : null;
  return (
    <div className="grid grid-main">
      <section className="card" aria-labelledby="intake-h">
        <div className="card-head">
          <div>
            <h2 id="intake-h">{saved.action === "create" ? "Match created" : "Seat taken"} — keeper intake</h2>
            <p>
              Transaction <TxLink hash={txHash} />
            </p>
          </div>
          <Link className="btn sm" to={`/battle/${saved.matchId}`}>
            Open battle
          </Link>
        </div>
        <div className="card-body stack">
          {mismatch ? (
            <Notice tone="err" title="The on-chain match id differs from the one your commitments bind">
              Expected {shortHex(committed.preimage.matchId)}, got {shortHex(mismatch)}. These legs cannot be revealed. Cancel the match with
              leaveMatch from the battle page and create a new one.
            </Notice>
          ) : (
            <>
              {phase === "signing" && (
                <div className="row muted">
                  <Spinner /> Sign the intake message in your wallet (no gas)…
                </div>
              )}
              {verdict && result && (
                <Notice tone={verdict.tone} title={verdict.title}>
                  {result.body.errors?.length ? <span>{result.body.errors.join("; ")}</span> : null}
                  {result.body.receipts && (
                    <div className="mono tiny" style={{ marginTop: 6 }}>
                      primary {shortHex(result.body.receipts.primary)} · backup {shortHex(result.body.receipts.backup)}
                    </div>
                  )}
                </Notice>
              )}
              {err && <Notice tone="err" title="Intake not completed">{err}</Notice>}
              {(phase === "error" || (phase === "result" && result?.body.status !== "ready")) && (
                <div className="row">
                  <button className="btn primary" onClick={() => void run()}>
                    Sign &amp; submit again
                  </button>
                  <span className="small faint">Your preimage is saved in this browser; you can also resubmit from the lobby.</span>
                </div>
              )}
              {result?.body.status === "ready" && (
                <p className="muted small">
                  {saved.action === "create"
                    ? "Share the battle link with an opponent. Once they join and the keeper has both strategies, it locks the match before T0."
                    : "Both strategies are with the keeper. It locks the match before T0, reserving each side's allocation."}
                </p>
              )}
            </>
          )}
        </div>
      </section>
      <section className="card card-pad stack">
        <h3>Recovery copy</h3>
        <p className="small muted">Saved in this browser. Keep the JSON until the battle settles and your rationale is published.</p>
        <button className="btn" onClick={() => downloadJson(backupFilename(saved), saved)}>
          Download preimage JSON
        </button>
      </section>
    </div>
  );
}
