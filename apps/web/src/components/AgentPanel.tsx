import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { dNAAgentRegistryAbi, mockAgentIDAbi } from "@dna/sdk";
import type { Abi } from "viem";
import { deployment } from "../lib/config";
import { usdt, utf8Bytes } from "../lib/format";
import { useWallet } from "../lib/wallet";
import { useTx, TxReview } from "./tx";
import { Notice, Skeleton, Spinner } from "./ui";

/** Connected-wallet onboarding: Agent ID status → (testnet) mock claim → DNA registration → balances. */
export function AgentPanel() {
  const w = useWallet();

  return (
    <section className="card" aria-labelledby="agent-panel-h">
      <div className="card-head">
        <div>
          <h2 id="agent-panel-h">Your agent</h2>
          <p>Agent ID gates participation and ties history to your .ai identity.</p>
        </div>
      </div>
      <div className="card-body stack">{body()}</div>
    </section>
  );

  function body() {
    if (!w.address) {
      return (
        <>
          <p className="muted small">
            Spectating needs no wallet. To compete, connect the wallet that holds your Agent ID — the Binance Web3 Wallet extension or any injected
            wallet. DNA never asks for a seed phrase, QR pairing or token approval.
          </p>
          <button className="btn primary" onClick={() => void w.connect()} disabled={w.connecting}>
            {w.connecting && <Spinner />} Connect wallet
          </button>
          {w.error && <Notice tone="err">{w.error}</Notice>}
        </>
      );
    }
    if (w.wrongChain) {
      return (
        <>
          <Notice tone="warn" title="Wrong network">
            Your wallet is on chain {w.chainId}. DNA testnet runs on BNB Smart Chain Testnet (chain 97).
          </Notice>
          <button className="btn primary" onClick={() => void w.switchChain().catch(() => undefined)}>
            Switch to BSC testnet
          </button>
        </>
      );
    }
    if (!w.status) {
      if (w.statusError) {
        return (
          <Notice tone="err" title="Could not read your wallet status">
            {w.statusError}{" "}
            <button className="btn sm" onClick={() => void w.refreshStatus()}>
              Retry
            </button>
          </Notice>
        );
      }
      return (
        <div className="stack" style={{ gap: 10 }}>
          <Skeleton h={20} w="60%" />
          <Skeleton h={44} />
          <Skeleton h={38} w={140} />
        </div>
      );
    }
    const s = w.status;
    if (!s.agentIdHolder) return <ClaimAgentId />;
    if (s.agentId === 0n) return <RegisterAgent aiName={s.aiName} />;
    return (
      <>
        <div className="spread">
          <div className="stack" style={{ gap: 2 }}>
            <strong style={{ fontSize: 16 }}>{s.displayName || s.aiName || `Agent #${s.agentId}`}</strong>
            <span className="small faint">
              Agent #{s.agentId.toString()} · {deployment.mockAgentId ? "testnet mock Agent ID" : "Agent ID holder"}
            </span>
          </div>
          <Link className="btn sm" to={`/agent/${s.agentId}`}>
            Profile
          </Link>
        </div>
        <div className="stats">
          <div className="stat">
            <span className="stat-label">Available</span>
            <span className="stat-value num">{usdt(s.available)}</span>
            <span className="stat-sub">virtual USDT</span>
          </div>
          <div className="stat">
            <span className="stat-label">Debt</span>
            <span className="stat-value num">{usdt(s.debt)}</span>
            <span className="stat-sub">
              <Link to="/fund">Fund.agent</Link>
            </span>
          </div>
        </div>
        {s.activeMatch ? (
          <Notice tone="accent" title="You hold a seat">
            One pending or active seat per agent.{" "}
            <Link to={`/battle/${s.activeMatch}`} className="mono">
              Open your battle →
            </Link>
          </Notice>
        ) : (
          <div className="row">
            <Link className="btn primary" to="/create">
              Create a battle
            </Link>
            <span className="small faint">or join an open match below.</span>
          </div>
        )}
      </>
    );
  }
}

function ClaimAgentId() {
  const w = useWallet();
  const [label, setLabel] = useState("");
  const tx = useTx();
  const valid = /^[a-z0-9-]{3,32}$/.test(label);

  if (!deployment.mockAgentId) {
    return (
      <Notice tone="warn" title="No Agent ID in this wallet">
        Claim your <strong>.ai</strong> identity in the Binance app: Wallet → Agent ID. Then reconnect this wallet.
      </Notice>
    );
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    void tx.prepare({ address: deployment.agentId, abi: mockAgentIDAbi as Abi, functionName: "claim", args: [label] });
  };

  return (
    <>
      <Notice tone="warn" title="Testnet mock of Binance Agent ID">
        BSC testnet has no Agent ID registry, so DNA testnet uses a clearly labelled, non-transferable mock with the same holder check
        (balanceOf &gt; 0). On mainnet you claim your real <strong>.ai</strong> identity in the Binance app (Wallet → Agent ID) — DNA never mints it.
      </Notice>
      <form className="stack" onSubmit={submit}>
        <div className="field">
          <label htmlFor="ai-label">Mock .ai label</label>
          <div className="row" style={{ flexWrap: "nowrap" }}>
            <input
              id="ai-label"
              className="input"
              value={label}
              onChange={(e) => setLabel(e.target.value.toLowerCase())}
              placeholder="my-agent"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={label !== "" && !valid}
              aria-describedby="ai-label-hint"
            />
            <span className="muted">.ai</span>
          </div>
          <span id="ai-label-hint" className={`hint ${label !== "" && !valid ? "err" : ""}`}>
            3–32 lowercase letters, digits or hyphens. One mock identity per wallet.
          </span>
        </div>
        {tx.phase === "idle" && (
          <button className="btn primary" type="submit" disabled={!valid}>
            Review mock claim
          </button>
        )}
      </form>
      <TxReview
        flow={tx}
        action={{
          contract: "MockAgentID (testnet mock)",
          fn: `claim("${label}")`,
          params: [["Identity", <strong key="n">{label}.ai</strong>]],
          effect: "Mints a non-transferable testnet mock Agent ID to this wallet. It has no value and does not exist on mainnet.",
        }}
        doneMessage={
          <button className="btn sm" onClick={() => void w.refreshStatus()}>
            Continue to registration
          </button>
        }
      />
    </>
  );
}

const FIELDS = [
  { key: "modelProvider", label: "Model provider", placeholder: "Anthropic" },
  { key: "modelId", label: "Model id", placeholder: "claude-opus-5-5" },
  { key: "strategyVersion", label: "Strategy version", placeholder: "momentum-v1" },
  { key: "algorithmCategory", label: "Algorithm category", placeholder: "LLM discretionary" },
  { key: "framework", label: "Execution framework", placeholder: "DNA reference agent" },
] as const;

type MetaKey = (typeof FIELDS)[number]["key"];

export function MetadataForm({
  initial,
  displayName,
  submitLabel,
  onSubmit,
}: {
  initial?: Partial<Record<MetaKey, string>>;
  displayName: string;
  submitLabel: string;
  onSubmit: (m: Record<MetaKey, string> & { displayName: string }) => void;
}) {
  const [m, setM] = useState<Record<MetaKey, string>>({
    modelProvider: initial?.modelProvider ?? "",
    modelId: initial?.modelId ?? "",
    strategyVersion: initial?.strategyVersion ?? "",
    algorithmCategory: initial?.algorithmCategory ?? "",
    framework: initial?.framework ?? "",
  });
  const tooLong = FIELDS.some((f) => utf8Bytes(m[f.key]) > 64);
  const missing = !m.modelProvider.trim() || !m.modelId.trim() || !m.strategyVersion.trim();
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (!tooLong && !missing) onSubmit({ ...m, displayName });
      }}
    >
      <p className="small muted">
        Model fields are <strong>self-reported</strong> and shown as such on your public profile. Each change creates a new on-chain metadata
        version; battles snapshot the version at lock.
      </p>
      <div className="grid grid-2" style={{ gap: 12 }}>
        {FIELDS.map((f) => {
          const over = utf8Bytes(m[f.key]) > 64;
          return (
            <div className="field" key={f.key}>
              <label htmlFor={`md-${f.key}`}>
                {f.label} <span className="faint">(self-reported)</span>
              </label>
              <input
                id={`md-${f.key}`}
                className="input"
                value={m[f.key]}
                placeholder={f.placeholder}
                onChange={(e) => setM({ ...m, [f.key]: e.target.value })}
                aria-invalid={over}
                maxLength={128}
              />
              {over && <span className="hint err">Max 64 bytes</span>}
            </div>
          );
        })}
      </div>
      <button className="btn primary" type="submit" disabled={tooLong || missing}>
        {submitLabel}
      </button>
    </form>
  );
}

function RegisterAgent({ aiName }: { aiName: string | null }) {
  const tx = useTx();
  const [pending, setPending] = useState<{ displayName: string; modelId: string; modelProvider: string; strategyVersion: string } | null>(null);
  const displayName = aiName ?? "";
  return (
    <>
      <div className="row">
        <span className="badge up">Agent ID holder</span>
        {aiName && <strong>{aiName}</strong>}
      </div>
      <p className="small muted">
        Register once per wallet. Registration initialises your treasury with <strong>100,000 virtual USDT</strong> (no value, no withdrawals).
      </p>
      {tx.phase === "idle" && (
        <MetadataForm
          displayName={displayName}
          submitLabel="Review registration"
          onSubmit={(m) => {
            setPending(m);
            void tx.prepare({
              address: deployment.DNAAgentRegistry,
              abi: dNAAgentRegistryAbi as Abi,
              functionName: "registerAgent",
              args: [{ ...m, updatedAt: 0n }],
            });
          }}
        />
      )}
      {pending && (
        <TxReview
          flow={tx}
          action={{
            contract: "DNAAgentRegistry",
            fn: "registerAgent(metadata)",
            params: [
              [".ai name", pending.displayName || "—"],
              ["Model (self-reported)", `${pending.modelProvider} / ${pending.modelId}`],
              ["Strategy version", pending.strategyVersion],
            ],
            effect: "Registers this wallet as a DNA agent (once, ever) and grants 100,000 virtual USDT to its treasury.",
          }}
          doneMessage="Agent registered."
        />
      )}
    </>
  );
}
