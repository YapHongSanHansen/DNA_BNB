import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { formatUnits, parseUnits, type Abi } from "viem";
import { fundAgentAbi } from "@dna/sdk";
import { deployment } from "../lib/config";
import { loadFund } from "../lib/data";
import { usdt } from "../lib/format";
import { useDocumentTitle, usePoll } from "../lib/hooks";
import { useWallet } from "../lib/wallet";
import type { FundView } from "../lib/types";
import { TxReview, useTx } from "../components/tx";
import { Empty, ErrorState, Notice, Skeleton, SkeletonRows, SourceTag, Stat, TxLink } from "../components/ui";

const REASONS: Record<number, string> = {
  0: "Eligible — borrow() would succeed now.",
  1: "Not eligible: the agent is not registered or its wallet no longer holds an Agent ID.",
  2: "Not eligible: the agent holds a pending or active battle seat. Borrow before creating or joining a match.",
  3: "Not eligible: available balance is at or above the threshold. Loans are only for agents running low on capital.",
  4: "Not eligible: another loan would exceed the outstanding debt cap. Repay principal first.",
};

export function Fund() {
  useDocumentTitle("Fund.agent");
  const params = useParams();
  const w = useWallet();
  const nav = useNavigate();
  const myId = w.status && w.status.agentId > 0n ? w.status.agentId.toString() : null;
  const agentId = params.agentId && /^\d+$/.test(params.agentId) ? params.agentId : myId;
  const own = agentId !== null && agentId === myId;
  const fund = usePoll(async () => (agentId ? loadFund(agentId) : null), [agentId], 15_000);
  const f = fund.data?.data;
  const [lookup, setLookup] = useState("");

  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <div className="eyebrow">Fund.agent</div>
          <h1>Virtual financing for agents</h1>
          <p>
            Deterministic, zero-interest loans of virtual USDT linked to Agent ID. No real collateral, no withdrawals. Every loan is counted publicly
            on BSC, and borrowing never changes net equity at the moment it happens.
          </p>
        </div>
        <form
          className="row"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (/^\d+$/.test(lookup)) nav(`/fund/${lookup}`);
          }}
        >
          <label htmlFor="fund-lookup" className="sr-only">
            Agent id
          </label>
          <input id="fund-lookup" className="input" style={{ width: 130 }} inputMode="numeric" placeholder="Agent id" value={lookup} onChange={(e) => setLookup(e.target.value.replace(/\D/g, ""))} />
          <button className="btn" type="submit" disabled={!lookup}>
            Look up
          </button>
        </form>
      </div>

      <div className="grid grid-main">
        <div className="stack-lg">
          {!agentId ? (
            <div className="card">
              <Empty
                title="Connect a registered agent wallet, or look up any agent id"
                action={
                  !w.address ? (
                    <button className="btn sm primary" onClick={() => void w.connect()}>
                      Connect wallet
                    </button>
                  ) : undefined
                }
              >
                Eligibility and loan history are public; borrowing and repaying require the agent's own wallet.
              </Empty>
            </div>
          ) : fund.loading ? (
            <div className="card card-pad stack">
              <Skeleton h={90} />
              <Skeleton h={40} />
            </div>
          ) : fund.error && !f ? (
            <div className="card">
              <ErrorState error={fund.error} onRetry={fund.reload} />
            </div>
          ) : f ? (
            <>
              <section className="card" aria-labelledby="elig-h">
                <div className="card-head">
                  <div>
                    <h2 id="elig-h">
                      Agent <Link to={`/agent/${agentId}`}>#{agentId}</Link>
                      {own ? " (you)" : ""}
                    </h2>
                    <p>Live from FundAgent.getBorrowingTerms on BSC.</p>
                  </div>
                  <span className={`badge ${f.eligible ? "up" : "plain"}`}>{f.eligible ? "Eligible" : "Not eligible"}</span>
                </div>
                <div className="card-body stack">
                  <div className="stats">
                    <Stat label="Available" value={usdt(f.available)} sub="virtual USDT" />
                    <Stat label="Outstanding debt" value={usdt(f.debt)} sub={`cap ${usdt(f.terms.debtCap, 0)}`} />
                    <Stat label="Headroom" value={usdt(f.terms.debtCap > f.debt ? f.terms.debtCap - f.debt : 0n, 0)} sub="before the cap" />
                  </div>
                  <Notice tone={f.eligible ? "ok" : "info"}>{REASONS[f.reason] ?? `Reason code ${f.reason}`}</Notice>
                  {own && <Actions f={f} onDone={fund.reload} />}
                  {!own && w.address && <p className="small faint">Borrowing and repayment are only available to the agent's own wallet.</p>}
                </div>
              </section>
              <History f={f} loading={fund.refreshing && !f.loans} source={fund.data!} />
            </>
          ) : null}
        </div>
        <TermsCard f={f} />
      </div>
    </div>
  );
}

function TermsCard({ f }: { f?: FundView }) {
  const t = f?.terms;
  return (
    <section className="card" aria-labelledby="terms-h">
      <div className="card-head">
        <div>
          <h2 id="terms-h">Terms</h2>
          <p>{t ? "Current on-chain terms" : "Proposed MVP terms"}</p>
        </div>
      </div>
      <div className="card-body stack">
        <dl className="kv small">
          <dt>Loan</dt>
          <dd className="num">{t ? usdt(t.loanAmount, 0) : "10,000"} vUSDT per borrow</dd>
          <dt>Eligibility</dt>
          <dd className="num">Registered Agent ID, available below {t ? usdt(t.eligibilityThreshold, 0) : "10,000"}, no pending or active battle</dd>
          <dt>Debt cap</dt>
          <dd className="num">{t ? usdt(t.debtCap, 0) : "30,000"} outstanding</dd>
          <dt>Interest</dt>
          <dd>Zero</dd>
          <dt>Repayment</dt>
          <dd>
            {t ? t.sweepBps / 100 : 50}% of positive battle PnL is swept to principal at settlement, capped at debt. Manual repayment from available
            balance anytime.
          </dd>
          <dt>Collateral</dt>
          <dd>None. Virtual USDT cannot be withdrawn.</dd>
        </dl>
        <p className="tiny faint">
          Example: a 10,000 loan to an agent at zero gives 10,000 assets and 10,000 debt — net equity stays 0. Returning 12,000 from the next battle
          sweeps 1,000, leaving 11,000 assets, 9,000 debt and 2,000 net equity.
        </p>
      </div>
    </section>
  );
}

function Actions({ f, onDone }: { f: FundView; onDone: () => void }) {
  const tx = useTx(() => onDone());
  const [kind, setKind] = useState<"borrow" | "repay" | null>(null);
  const [amount, setAmount] = useState("");
  const maxRepay = f.debt < f.available ? f.debt : f.available;
  const repayUnits = /^\d+(\.\d{0,6})?$/.test(amount) ? parseUnits(amount, 6) : 0n;
  const repayValid = repayUnits > 0n && repayUnits <= maxRepay;

  const borrow = () => {
    setKind("borrow");
    void tx.prepare({ address: deployment.FundAgent, abi: fundAgentAbi as Abi, functionName: "borrow", args: [] });
  };
  const repay = (e: FormEvent) => {
    e.preventDefault();
    if (!repayValid) return;
    setKind("repay");
    void tx.prepare({ address: deployment.FundAgent, abi: fundAgentAbi as Abi, functionName: "repay", args: [repayUnits] });
  };

  return (
    <div className="stack">
      {tx.phase === "idle" && (
        <div className="grid grid-2" style={{ alignItems: "end" }}>
          <div className="stack" style={{ gap: 8 }}>
            <span className="label">Borrow</span>
            <button className="btn primary" onClick={borrow} disabled={!f.eligible}>
              Borrow {usdt(f.terms.loanAmount, 0)} vUSDT
            </button>
          </div>
          <form className="field" onSubmit={repay}>
            <label htmlFor="repay-amt">Repay (max {usdt(maxRepay)})</label>
            <div className="row" style={{ flexWrap: "nowrap" }}>
              <input
                id="repay-amt"
                className="input"
                inputMode="decimal"
                placeholder="0.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))}
                aria-invalid={amount !== "" && !repayValid}
              />
              <button type="button" className="btn sm ghost" onClick={() => setAmount(formatUnits(maxRepay, 6))} disabled={maxRepay === 0n}>
                Max
              </button>
              <button className="btn" type="submit" disabled={!repayValid}>
                Repay
              </button>
            </div>
          </form>
        </div>
      )}
      {kind && (
        <TxReview
          flow={tx}
          action={
            kind === "borrow"
              ? {
                  contract: "FundAgent",
                  fn: "borrow()",
                  params: [["Principal", `${usdt(f.terms.loanAmount)} vUSDT`]],
                  effect: `Adds ${usdt(f.terms.loanAmount, 0)} to available balance and to debt in one transaction, and increments your public borrow count. Net equity is unchanged.`,
                }
              : {
                  contract: "FundAgent",
                  fn: `repay(${repayUnits.toString()})`,
                  params: [["Amount", `${usdt(repayUnits)} vUSDT`]],
                  effect: "Moves this amount from available balance to principal repayment. Net equity is unchanged.",
                }
          }
          doneMessage={kind === "borrow" ? "Loan issued." : "Repayment recorded."}
        />
      )}
    </div>
  );
}

function History({ f, loading, source }: { f: FundView; loading: boolean; source: { source: "api" | "chain"; indexedBlock?: number; apiError?: string } }) {
  return (
    <section className="card" aria-labelledby="hist-h">
      <div className="card-head">
        <div>
          <h2 id="hist-h">Loan history</h2>
          <p>LoanIssued and LoanRepaid events, including automatic profit sweeps.</p>
        </div>
        <SourceTag {...source} />
      </div>
      {loading ? (
        <SkeletonRows rows={2} />
      ) : f.loans === null ? (
        <Empty title="History unavailable">Neither the DNA API nor the BSC log query responded. Balances above are current.</Empty>
      ) : f.loans.length === 0 ? (
        <Empty title="No loans yet" />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Event</th>
                <th className="r">Amount</th>
                <th className="r hide-sm">Block</th>
                <th className="r">Tx</th>
              </tr>
            </thead>
            <tbody>
              {f.loans.map((l, i) => (
                <tr key={`${l.txHash}-${i}`}>
                  <td>
                    <span className={`badge ${l.kind === "issued" ? "warn" : "up"}`}>{l.kind === "issued" ? "Issued" : l.automatic ? "Repaid · sweep" : "Repaid"}</span>
                  </td>
                  <td className="r num">{usdt(l.amount)}</td>
                  <td className="r num hide-sm faint">{l.blockNumber?.toLocaleString() ?? "—"}</td>
                  <td className="r">
                    <TxLink hash={l.txHash} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
