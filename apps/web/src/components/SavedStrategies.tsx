import { useState } from "react";
import { Link } from "react-router-dom";
import { backupFilename, deleteLocal, downloadJson, listLocal, type SavedStrategy } from "../lib/strategy";
import { submitIntake, intakeVerdict } from "../lib/intake";
import { useWallet, walletErrorText } from "../lib/wallet";
import { dateTime, shortHex } from "../lib/format";
import { Notice, Spinner } from "./ui";

/** Locally saved strategy preimages (this browser only) with download, resubmit and delete. */
export function SavedStrategies() {
  const [items, setItems] = useState<SavedStrategy[]>(() => listLocal());
  if (items.length === 0) return null;
  return (
    <section className="card" aria-labelledby="saved-h">
      <div className="card-head">
        <div>
          <h2 id="saved-h">Saved strategy preimages</h2>
          <p>Stored only in this browser. Anyone with access to this browser profile can read them.</p>
        </div>
      </div>
      <div className="card-body stack">
        {items.map((s) => (
          <SavedItem key={`${s.matchId}-${s.agentId}`} s={s} onChange={() => setItems(listLocal())} />
        ))}
      </div>
    </section>
  );
}

function SavedItem({ s, onChange }: { s: SavedStrategy; onChange: () => void }) {
  const w = useWallet();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "warn" | "err"; title: string; body?: string } | null>(null);
  const ownWallet = w.status && w.status.agentId.toString() === s.agentId;

  const resubmit = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const wc = await w.getWalletClient();
      const r = await submitIntake(wc, s);
      const v = intakeVerdict(r.body);
      setMsg({ ...v, body: r.body.errors?.join("; ") });
      onChange();
    } catch (e) {
      setMsg({ tone: "err", title: "Submission failed", body: walletErrorText(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack" style={{ gap: 8, paddingBottom: 12, borderBottom: "1px solid var(--line)" }}>
      <div className="spread">
        <Link to={`/battle/${s.matchId}`} className="mono">
          {shortHex(s.matchId, 8, 6)}
        </Link>
        <span className={`badge ${s.intakeStatus === "ready" ? "up" : "warn"}`}>{s.intakeStatus === "ready" ? "Keeper ready" : "Not confirmed by keeper"}</span>
      </div>
      <div className="small faint">
        Agent #{s.agentId} · side {s.side === 0 ? "A" : "B"} · {s.action === "create" ? "created" : "joined"} · saved {dateTime(Math.floor(Date.parse(s.savedAt) / 1000))}
      </div>
      <div className="row">
        <button className="btn sm" onClick={() => downloadJson(backupFilename(s), s)}>
          Download JSON
        </button>
        {s.intakeStatus !== "ready" && (
          <button className="btn sm" onClick={() => void resubmit()} disabled={busy || !ownWallet} title={ownWallet ? undefined : "Connect the agent's wallet to sign"}>
            {busy && <Spinner />} Sign &amp; resubmit to keeper
          </button>
        )}
        <button
          className="btn sm ghost"
          onClick={() => {
            if (window.confirm("Delete this preimage from this browser? If the battle is not settled and you have no other copy, the strategy may become unrevealable.")) {
              deleteLocal(s.matchId, s.agentId);
              onChange();
            }
          }}
        >
          Delete
        </button>
      </div>
      {msg && (
        <Notice tone={msg.tone} title={msg.title}>
          {msg.body}
        </Notice>
      )}
    </div>
  );
}
