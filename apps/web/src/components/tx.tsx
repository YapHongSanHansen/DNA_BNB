import { useCallback, useState, type ReactNode } from "react";
import type { Hash, TransactionReceipt } from "viem";
import { prepareWrite, sendWrite, type Prepared, type WriteCall } from "../lib/writes";
import { useWallet } from "../lib/wallet";
import { bnb } from "../lib/format";
import { AddrLink, Notice, Spinner, TxLink } from "./ui";

export type TxPhase = "idle" | "preparing" | "review" | "signing" | "pending" | "done" | "error";

export interface TxFlow {
  phase: TxPhase;
  prepared: Prepared | null;
  hash: Hash | null;
  receipt: TransactionReceipt | null;
  error: string | null;
  prepare: (call: WriteCall) => Promise<Prepared | null>;
  confirm: () => Promise<TransactionReceipt | null>;
  reset: () => void;
  busy: boolean;
}

/** Simulate → show the authorized action and gas → send from the wallet → wait for receipt. */
export function useTx(onSuccess?: (r: TransactionReceipt) => void | Promise<void>): TxFlow {
  const { address, getWalletClient, refreshStatus } = useWallet();
  const [phase, setPhase] = useState<TxPhase>("idle");
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [hash, setHash] = useState<Hash | null>(null);
  const [receipt, setReceipt] = useState<TransactionReceipt | null>(null);
  const [error, setError] = useState<string | null>(null);

  const prepare = useCallback(
    async (call: WriteCall) => {
      setError(null);
      setHash(null);
      setReceipt(null);
      setPrepared(null);
      if (!address) {
        setError("Connect a wallet first.");
        setPhase("error");
        return null;
      }
      setPhase("preparing");
      try {
        const p = await prepareWrite(call, address);
        setPrepared(p);
        setPhase("review");
        return p;
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        setPhase("error");
        return null;
      }
    },
    [address],
  );

  const confirm = useCallback(async () => {
    if (!prepared) return null;
    setError(null);
    setPhase("signing");
    try {
      const w = await getWalletClient();
      const r = await sendWrite(w, prepared, (h) => {
        setHash(h);
        setPhase("pending");
      });
      setReceipt(r);
      setPhase("done");
      void refreshStatus();
      await onSuccess?.(r);
      return r;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPhase("error");
      return null;
    }
  }, [prepared, getWalletClient, refreshStatus, onSuccess]);

  const reset = useCallback(() => {
    setPhase("idle");
    setPrepared(null);
    setHash(null);
    setReceipt(null);
    setError(null);
  }, []);

  return { phase, prepared, hash, receipt, error, prepare, confirm, reset, busy: phase === "preparing" || phase === "signing" || phase === "pending" };
}

export interface ActionSpec {
  contract: string;
  fn: string;
  params: [string, ReactNode][];
  effect: ReactNode;
}

/** Confirmation card: exactly what the wallet is about to authorize, plus estimated gas. */
export function TxReview({
  flow,
  action,
  confirmLabel = "Confirm in wallet",
  doneMessage,
  beforeConfirm,
  confirmDisabled,
  children,
}: {
  flow: TxFlow;
  action: ActionSpec;
  confirmLabel?: string;
  doneMessage?: ReactNode;
  /** Runs synchronously inside the click (user gesture); return false to abort. */
  beforeConfirm?: () => boolean | Promise<boolean>;
  confirmDisabled?: boolean;
  children?: ReactNode;
}) {
  const { phase, prepared, hash, error } = flow;
  if (phase === "idle") return null;
  const onConfirm = async () => {
    if (beforeConfirm && !(await beforeConfirm())) return;
    await flow.confirm();
  };
  return (
    <div className="card" style={{ background: "var(--surface-2)" }} aria-live="polite">
      <div className="card-body stack">
        <div className="spread">
          <h3>Authorize this transaction</h3>
          <span className="badge plain">BSC testnet · chain 97</span>
        </div>
        <dl className="kv small">
          <dt>Contract</dt>
          <dd>
            {action.contract} {prepared && <AddrLink address={prepared.call.address} />}
          </dd>
          <dt>Call</dt>
          <dd>
            <code>{action.fn}</code>
          </dd>
          {action.params.map(([k, v]) => (
            <ParamRow key={k} k={k} v={v} />
          ))}
          <dt>Effect</dt>
          <dd>{action.effect}</dd>
          <dt>Value sent</dt>
          <dd>0 BNB · no token approvals</dd>
          <dt>Estimated gas</dt>
          <dd className="num">
            {prepared ? (
              <>
                {prepared.gas.toLocaleString()} gas × {(Number(prepared.gasPrice) / 1e9).toFixed(2)} gwei ≈ <strong>{bnb(prepared.costWei)} tBNB</strong>
              </>
            ) : (
              <span className="faint">simulating…</span>
            )}
          </dd>
        </dl>
        {phase === "preparing" && (
          <div className="row small muted">
            <Spinner /> Simulating on BSC testnet…
          </div>
        )}
        {error && <Notice tone="err" title="Transaction not sent">{error}</Notice>}
        {(phase === "pending" || phase === "done") && hash && (
          <Notice tone={phase === "done" ? "ok" : "info"} title={phase === "done" ? "Confirmed on-chain" : "Waiting for confirmation"}>
            <span>
              Transaction <TxLink hash={hash} />
              {phase === "done" && doneMessage ? <> — {doneMessage}</> : null}
            </span>
          </Notice>
        )}
        {(phase === "review" || phase === "signing") && children}
        <div className="row">
          {(phase === "review" || phase === "signing") && (
            <button className="btn primary" onClick={() => void onConfirm()} disabled={phase === "signing" || confirmDisabled}>
              {phase === "signing" ? (
                <>
                  <Spinner /> Check your wallet…
                </>
              ) : (
                confirmLabel
              )}
            </button>
          )}
          {phase === "error" && prepared && !hash && (
            <button className="btn primary" onClick={() => void onConfirm()} disabled={confirmDisabled}>
              Try again
            </button>
          )}
          {phase === "pending" && (
            <button className="btn" disabled>
              <Spinner /> Confirming…
            </button>
          )}
          {phase !== "pending" && phase !== "signing" && (
            <button className="btn ghost" onClick={flow.reset}>
              {phase === "done" ? "Close" : "Cancel"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function ParamRow({ k, v }: { k: string; v: ReactNode }) {
  return (
    <>
      <dt>{k}</dt>
      <dd className="break">{v}</dd>
    </>
  );
}
