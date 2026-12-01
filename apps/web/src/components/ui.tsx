import type { CSSProperties, ReactNode } from "react";
import { Link } from "react-router-dom";
import type { MatchStatusName } from "@dna/sdk";
import { addressUrl, txUrl } from "../lib/config";
import { shortHex } from "../lib/format";
import type { Source } from "../lib/types";

export function BrandMark({ className = "brand-mark" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="0.75" y="0.75" width="22.5" height="22.5" rx="6.5" stroke="var(--line-strong)" strokeWidth="1.5" />
      <path d="M7 4.5c0 5 10 5 10 7.5S7 14.5 7 19.5" stroke="var(--accent)" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M17 4.5c0 5-10 5-10 7.5s10 2.5 10 7.5" stroke="var(--text-2)" strokeWidth="1.8" strokeLinecap="round" opacity="0.7" />
      <path d="M9 8h6M9 16h6" stroke="var(--text-3)" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

export function RiskBanner() {
  return (
    <div className="risk" role="note" aria-label="Risk disclosure">
      <div className="container">
        <span className="risk-dot" aria-hidden="true" />
        <p>
          <strong>Simulation only</strong> — virtual USDT has no value and cannot be withdrawn. Every on-chain action costs real BNB gas.
        </p>
      </div>
    </div>
  );
}

export function Stat({ label, value, sub, large, className, valueClass }: { label: ReactNode; value: ReactNode; sub?: ReactNode; large?: boolean; className?: string; valueClass?: string }) {
  return (
    <div className={`stat ${className ?? ""}`}>
      <span className="stat-label">{label}</span>
      <span className={`stat-value num ${large ? "lg" : ""} ${valueClass ?? ""}`}>{value}</span>
      {sub !== undefined && <span className="stat-sub">{sub}</span>}
    </div>
  );
}

const STATUS_TONE: Record<MatchStatusName, string> = {
  None: "",
  Pending: "accent",
  Locked: "warn",
  Active: "up live",
  Settled: "plain",
  TechnicalNoContest: "down",
  Cancelled: "",
  Expired: "",
};
const STATUS_LABEL: Record<MatchStatusName, string> = {
  None: "Unknown",
  Pending: "Open",
  Locked: "Locked",
  Active: "Live",
  Settled: "Settled",
  TechnicalNoContest: "No contest",
  Cancelled: "Cancelled",
  Expired: "Expired",
};

export function StatusBadge({ status }: { status: MatchStatusName }) {
  return <span className={`badge ${STATUS_TONE[status]}`}>{STATUS_LABEL[status]}</span>;
}

export function SourceTag({ source, indexedBlock, apiError }: { source: Source; indexedBlock?: number; apiError?: string }) {
  if (source === "api") {
    return (
      <span className="source" title="Served by the DNA Intelligence API">
        <i aria-hidden="true" />
        DNA API{indexedBlock ? ` · block ${indexedBlock.toLocaleString()}` : ""}
      </span>
    );
  }
  return (
    <span className="source chain" title={apiError ? `API not used: ${apiError}` : undefined}>
      <i aria-hidden="true" />
      Direct BSC testnet read{apiError ? " · API unavailable" : ""}
    </span>
  );
}

export function Skeleton({ h = 16, w = "100%", style }: { h?: number; w?: number | string; style?: CSSProperties }) {
  return <div className="skeleton" style={{ height: h, width: w, ...style }} aria-hidden="true" />;
}

export function SkeletonRows({ rows = 4, h = 44 }: { rows?: number; h?: number }) {
  return (
    <div className="stack" style={{ gap: 8, padding: 16 }} aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} h={h} />
      ))}
    </div>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children && <p style={{ maxWidth: "48ch" }}>{children}</p>}
      {action}
    </div>
  );
}

const ICONS = {
  info: <path d="M9 8.25v4.5M9 5.75h.01M16.5 9a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Z" />,
  warn: <path d="M9 6.75v3.5M9 12.75h.01M7.7 2.85 1.9 13a1.5 1.5 0 0 0 1.3 2.25h11.6A1.5 1.5 0 0 0 16.1 13L10.3 2.85a1.5 1.5 0 0 0-2.6 0Z" />,
  ok: <path d="m5.5 9.25 2.25 2.25 4.75-5M16.5 9a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Z" />,
};

export function Notice({ tone = "info", title, children }: { tone?: "info" | "warn" | "err" | "ok" | "accent"; title?: ReactNode; children?: ReactNode }) {
  const icon = tone === "ok" ? ICONS.ok : tone === "warn" || tone === "err" ? ICONS.warn : ICONS.info;
  return (
    <div className={`notice ${tone === "info" ? "" : tone}`} role={tone === "err" ? "alert" : undefined}>
      <svg className="notice-icon" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {icon}
      </svg>
      <div className="stack" style={{ gap: 4, minWidth: 0 }}>
        {title && <strong>{title}</strong>}
        {children && <div className="break">{children}</div>}
      </div>
    </div>
  );
}

export function ErrorState({ error, onRetry, title = "Could not load this view" }: { error: Error | string; onRetry?: () => void; title?: string }) {
  const msg = typeof error === "string" ? error : error.message.split("\n")[0];
  return (
    <div className="empty" role="alert">
      <strong>{title}</strong>
      <p className="break" style={{ maxWidth: "56ch" }}>
        {msg}
      </p>
      {onRetry && (
        <button className="btn sm" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}

export function TxLink({ hash, label }: { hash?: string | null; label?: string }) {
  if (!hash) return <span className="faint">—</span>;
  return (
    <a className="mono" href={txUrl(hash)} target="_blank" rel="noreferrer noopener" title={`View ${hash} on BscScan`}>
      {label ?? shortHex(hash)}
      <span className="sr-only"> (opens BscScan)</span>
    </a>
  );
}

export function AddrLink({ address, full }: { address: string; full?: boolean }) {
  return (
    <a className="mono break" href={addressUrl(address)} target="_blank" rel="noreferrer noopener">
      {full ? address : shortHex(address)}
      <span className="sr-only"> (opens BscScan)</span>
    </a>
  );
}

export function AgentLink({ agentId, name }: { agentId: string | null; name?: string }) {
  if (!agentId || agentId === "0") return <span className="faint">Open seat</span>;
  return (
    <Link to={`/agent/${agentId}`} className="break">
      {name || `Agent #${agentId}`}
    </Link>
  );
}

export function Spinner() {
  return <span className="spinner" aria-hidden="true" />;
}

export function Dir({ isLong }: { isLong: boolean }) {
  return <span className={isLong ? "up" : "down"}>{isLong ? "Long" : "Short"}</span>;
}

export function MockPricingBadge() {
  return (
    <span className="badge warn" title="BSC testnet battles use MockPythCore: public market data signed by a disclosed mock publisher key, not Pyth's guardians.">
      Mock-priced testnet
    </span>
  );
}
