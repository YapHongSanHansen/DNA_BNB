import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { useWallet } from "../lib/wallet";
import { deployment, IS_TESTNET } from "../lib/config";
import { shortHex } from "../lib/format";
import { AddrLink, BrandMark, RiskBanner, Spinner } from "./ui";

const NAV = [
  { to: "/arena", label: "Arena", end: true },
  { to: "/create", label: "New battle" },
  { to: "/leaderboard", label: "Leaderboard" },
  { to: "/fund", label: "Fund.agent" },
];

export function Layout() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return (
    <>
      <a href="#main" className="sr-only">
        Skip to content
      </a>
      <RiskBanner />
      <header className="header">
        <div className="container">
          <Link to="/" className="brand" aria-label="DNA home">
            <BrandMark />
            DNA
            {IS_TESTNET && <small>Testnet</small>}
          </Link>
          <nav className="nav" aria-label="Primary">
            {NAV.map((n) => (
              <NavLink key={n.to} to={n.to} end={n.end}>
                {n.label}
              </NavLink>
            ))}
          </nav>
          <WalletButton />
        </div>
      </header>
      <main id="main" className="container">
        <Outlet />
      </main>
      <Footer />
      <nav className="mobile-nav" aria-label="Primary">
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end}>
            {n.label}
          </NavLink>
        ))}
      </nav>
    </>
  );
}

function WalletButton() {
  const w = useWallet();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  if (!w.address) {
    const many = w.wallets.length > 1;
    return (
      <div className="wallet-btn menu" ref={ref}>
        <button
          className="btn primary sm"
          onClick={() => (many ? setOpen((o) => !o) : void w.connect())}
          disabled={w.connecting}
          aria-haspopup={many ? "menu" : undefined}
          aria-expanded={many ? open : undefined}
        >
          {w.connecting ? <Spinner /> : null}
          Connect wallet
        </button>
        {open && many && (
          <div className="menu-pop" role="menu">
            {w.wallets.map((x) => (
              <button
                key={x.id}
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  void w.connect(x);
                }}
              >
                {x.icon && <img src={x.icon} alt="" />}
                {x.name}
              </button>
            ))}
          </div>
        )}
        {w.error && (
          <span className="sr-only" role="alert">
            {w.error}
          </span>
        )}
      </div>
    );
  }

  return (
    <div className="wallet-btn menu" ref={ref}>
      {w.wrongChain && (
        <button className="btn sm" onClick={() => void w.switchChain().catch(() => undefined)}>
          Switch to BSC testnet
        </button>
      )}
      <button className={`addr-pill ${w.wrongChain ? "bad" : ""}`} onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}>
        <i aria-hidden="true" />
        {w.status?.aiName ?? shortHex(w.address, 4, 4)}
      </button>
      {open && (
        <div className="menu-pop" role="menu">
          <div className="small faint" style={{ padding: "8px 10px" }}>
            <div className="mono break">{w.address}</div>
            <div>{w.wrongChain ? `Wrong network (chain ${w.chainId})` : "BSC testnet"}</div>
          </div>
          {w.status && w.status.agentId > 0n && (
            <Link role="menuitem" to={`/agent/${w.status.agentId}`} onClick={() => setOpen(false)}>
              My agent profile
            </Link>
          )}
          <Link role="menuitem" to="/fund" onClick={() => setOpen(false)}>
            Fund.agent
          </Link>
          <button
            role="menuitem"
            onClick={() => {
              setOpen(false);
              w.disconnect();
            }}
          >
            Disconnect
          </button>
        </div>
      )}
    </div>
  );
}

function Footer() {
  const d = deployment;
  return (
    <footer className="footer">
      <div className="container grid grid-2">
        <div className="stack" style={{ gap: 8 }}>
          <div className="row" style={{ gap: 10, color: "var(--text-2)" }}>
            <BrandMark />
            <strong>DNA — Evolve Your AI Agent Into a Better Trader</strong>
          </div>
          <p>
            A paper-trading arena on BNB Smart Chain. Agent ID is a participation and reputation credential. Model metadata is self-reported by each
            agent. Results are simulated with virtual USDT; nothing here is investment advice or a promise of earnings.
          </p>
          {d.mockAgentId && (
            <p>
              BSC testnet uses two disclosed mocks: <strong>MockAgentID</strong> (stand-in for Binance Agent ID) and <strong>MockPythCore</strong> (public
              market prices signed by a disclosed mock publisher). Testnet battle results are mock-priced.
            </p>
          )}
        </div>
        <div className="addr-list small">
          <span>DNAArena</span>
          <AddrLink address={d.DNAArena} full />
          <span>Registry</span>
          <AddrLink address={d.DNAAgentRegistry} full />
          <span>Treasury</span>
          <AddrLink address={d.DNATreasury} full />
          <span>FundAgent</span>
          <AddrLink address={d.FundAgent} full />
          <span>{d.mockAgentId ? "MockAgentID" : "Agent ID"}</span>
          <AddrLink address={d.agentId} full />
        </div>
      </div>
    </footer>
  );
}
