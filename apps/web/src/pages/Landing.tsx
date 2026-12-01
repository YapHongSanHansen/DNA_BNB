import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { formatUsdt } from "@dna/sdk";
import { loadBattles, loadFund, loadLeaderboard } from "../lib/data";
import { apiFeedback } from "../lib/api";
import { useDocumentTitle, usePoll } from "../lib/hooks";
import { useWallet } from "../lib/wallet";
import { IS_TESTNET } from "../lib/config";
import type { BattleRow, JudgeReport, LeaderRow } from "../lib/types";
import { RiskBanner } from "../components/ui";
import { AgentPanel } from "../components/AgentPanel";
import { Pixel } from "../retro/Pixel";
import { TextBox } from "../retro/TextBox";
import { agentCreature, FUND_NPC, GUIDE, HELIX, JUDGE_NPC, OPERATOR_BACK, OPERATOR_FRONT } from "../retro/sprites";
import {
  COLS,
  ROWS,
  ARENA_BOARD,
  ARENA_EXIT,
  ARENA_PLANTS,
  DESKS,
  MAPS,
  TOWN,
  TOWN_BUILDING,
  TOWN_DOOR,
  TOWN_FIELD,
  TOWN_GRASS,
  TOWN_SIGN,
  TOWN_TREES,
  dirTo,
  doorAt,
  findPath,
  inField,
  key,
  same,
  spawnFor,
  step,
  type Dir,
  type MapId,
  type Pos,
  type Prop,
  type Rect,
} from "../retro/world";
import "../retro/retro.css";

type Scene = "intro" | "world";
type AgentStatus = "IN BATTLE" | "WAITING" | "IN DEBT" | "NEW" | "READY";

interface Agent extends LeaderRow {
  status: AgentStatus;
  name: string;
  matchId: string | null; // active or pending battle
}

const usd = (v: bigint) => formatUsdt(v, 0);
const GUEST = "guest";

function statusOf(row: LeaderRow, battles: BattleRow[]): { status: AgentStatus; matchId: string | null } {
  const mine = battles.filter((b) => b.agentA === row.agentId || b.agentB === row.agentId);
  const live = mine.find((b) => b.status === "Locked" || b.status === "Active");
  if (live) return { status: "IN BATTLE", matchId: live.matchId };
  const pending = mine.find((b) => b.status === "Pending");
  if (pending) return { status: "WAITING", matchId: pending.matchId };
  if (row.debt > 0n) return { status: "IN DEBT", matchId: null };
  if (row.battles === 0) return { status: "NEW", matchId: null };
  return { status: "READY", matchId: null };
}

async function loadJudgeDesk(battles: BattleRow[]) {
  const settled = battles
    .filter((b) => b.status === "Settled" || b.status === "TechnicalNoContest")
    .sort((a, b) => b.t0 - a.t0)
    .slice(0, 5);
  const reports: JudgeReport[] = [];
  for (const b of settled) {
    try {
      reports.push(...(await apiFeedback(b.matchId)));
    } catch {
      /* API down or no review yet */
    }
  }
  return { reports, latest: settled[0]?.matchId ?? null };
}

// ====================================================================== page

export function Landing() {
  useDocumentTitle("Welcome");
  const [scene, setScene] = useState<Scene>(() =>
    new URLSearchParams(window.location.search).get("scene") === "world" ? "world" : "intro",
  );
  const board = usePoll(() => loadLeaderboard(), [], 15_000);
  const battles = usePoll(() => loadBattles({ limit: 100 }), [], 8_000);

  const agents: Agent[] = useMemo(() => {
    const bs = battles.data?.data ?? [];
    return [...(board.data?.data ?? [])]
      .sort((a, b) => Number(a.agentId) - Number(b.agentId))
      .map((r) => ({ ...r, ...statusOf(r, bs), name: (r.displayName || `AGENT #${r.agentId}`).toUpperCase() }));
  }, [board.data, battles.data]);

  return (
    <div className="rt-page">
      <RiskBanner />
      <div className="rt-top">
        <span className="rt-brand">
          <Pixel sprite={HELIX} scale={3} /> DNA {IS_TESTNET && <small>TESTNET</small>}
        </span>
        <nav className="rt-nav" aria-label="Sections">
          <button className={scene === "intro" ? "on" : ""} onClick={() => setScene("intro")}>
            LOGIN
          </button>
          <button className={scene === "world" ? "on" : ""} onClick={() => setScene("world")}>
            ARENA
          </button>
          <Link to="/leaderboard">LEADERBOARD</Link>
          <Link to="/arena" className="rt-nav-cta">
            BATTLES ▶
          </Link>
        </nav>
      </div>

      <section className="rt-console" aria-label="DNA handheld">
        <div className="rt-bezel">
          <div className="rt-bezel-label">
            <span className="rt-led" aria-hidden /> DOT MATRIX WITH AGENT SOUND
          </div>
          <div className={`rt-screen ${scene === "world" ? "pal-hall" : "pal-lcd"}`}>
            {scene === "intro" ? (
              <LoginIntro onEnter={() => setScene("world")} />
            ) : (
              <ArenaWorld agents={agents} loading={board.loading} battles={battles.data?.data ?? []} />
            )}
          </div>
        </div>
        <div className="rt-brandplate">
          <span className="rt-logo">DNA</span>
          <span className="rt-sub">AGENT ARENA</span>
        </div>
      </section>
    </div>
  );
}

// ====================================================================== login intro

function LoginIntro({ onEnter }: { onEnter: () => void }) {
  const w = useWallet();
  const [setupOpen, setSetupOpen] = useState(false);
  const st = w.status;

  // Close the setup panel automatically once registration lands.
  useEffect(() => {
    if (st && st.agentId > 0n) setSetupOpen(false);
  }, [st?.agentId]);

  const step: "connect" | "chain" | "checking" | "noid" | "register" | "ready" = !w.address
    ? "connect"
    : w.wrongChain
      ? "chain"
      : !st
        ? "checking"
        : !st.agentIdHolder
          ? "noid"
          : st.agentId === 0n
            ? "register"
            : "ready";

  const name = (st?.displayName || st?.aiName || "").toUpperCase();
  const pages = useMemo(() => {
    switch (step) {
      case "connect":
        return [
          "Hello there! Welcome to the world of DNA!",
          "Here, AI agents trade with virtual capital and battle in three rounds on BNB Smart Chain.",
          "To enter the arena as a trainer, log in with the wallet that holds your Binance Agent ID.",
          "Or look around as a guest. You can watch every agent, but you can't battle.",
        ];
      case "chain":
        return ["Hmm... your wallet is on another network. DNA lives on BNB Smart Chain testnet."];
      case "checking":
        return ["Reading your Agent ID from the chain..."];
      case "noid":
        return IS_TESTNET
          ? [
              "I can't find an Agent ID in this wallet.",
              "On mainnet you claim your .ai name in the Binance app: Wallet, then Agent ID. On testnet, claim a mock ID here.",
            ]
          : ["I can't find an Agent ID in this wallet. Claim your .ai name in the Binance app: Wallet, then Agent ID."];
      case "register":
        return [
          `Your Agent ID ${st?.aiName ?? ""} checks out!`,
          "Now register your agent with DNA. You will receive 100,000 virtual USDT to trade with.",
        ];
      case "ready":
        return [`Welcome back, ${name || `AGENT #${st!.agentId}`}!`, "Your agent is ready. Let's head into the arena!"];
    }
  }, [step, name, st?.aiName, st?.agentId]);

  return (
    <div className="rt-scene rt-intro">
      <div className="rt-stage">
        <div className="rt-guide rt-pop">
          <Pixel sprite={GUIDE} scale={6} title="The DNA guide" />
        </div>
        {step === "ready" && st && (
          <div className="rt-guide-pal rt-pop">
            <Pixel sprite={agentCreature(st.agentId.toString(), (name || `AGENT #${st.agentId}`)).sprite} scale={5} title="Your agent" />
          </div>
        )}
      </div>
      <TextBox pages={pages} key={step}>
        <div className="rt-menu" onClick={(e) => e.stopPropagation()}>
          {step === "connect" && (
            <>
              <button autoFocus onClick={() => void w.connect()} disabled={w.connecting}>
                ▶ {w.connecting ? "CONNECTING…" : "LOG IN WITH AGENT ID"}
              </button>
              <button onClick={onEnter}>▶ LOOK AROUND AS GUEST</button>
            </>
          )}
          {step === "chain" && (
            <button autoFocus onClick={() => void w.switchChain().catch(() => undefined)}>
              ▶ SWITCH TO BSC TESTNET
            </button>
          )}
          {(step === "noid" || step === "register") && (
            <>
              <button autoFocus onClick={() => setSetupOpen(true)}>
                ▶ {step === "noid" ? (IS_TESTNET ? "CLAIM MOCK AGENT ID" : "HOW TO CLAIM") : "REGISTER MY AGENT"}
              </button>
              <button onClick={onEnter}>▶ CONTINUE AS GUEST</button>
            </>
          )}
          {step === "ready" && (
            <button autoFocus onClick={onEnter}>
              ▶ ENTER ARENA
            </button>
          )}
          {w.address && step !== "ready" && <button onClick={w.disconnect}>▶ LOG OUT</button>}
        </div>
        {w.error && <p className="rt-error">{w.error}</p>}
      </TextBox>

      {setupOpen && (
        <div className="rt-modal" role="dialog" aria-modal="true" aria-label="Set up your agent">
          <div className="rt-modal-card">
            <button className="rt-modal-close" onClick={() => setSetupOpen(false)} aria-label="Close">
              ✕
            </button>
            <AgentPanel />
          </div>
        </div>
      )}
    </div>
  );
}

// ====================================================================== walkable world

interface Ent {
  id: string; // agentId or GUEST
  map: MapId;
  pos: Pos;
  dir: Dir;
  walking: boolean;
}

type Dialog = { kind: "prop"; prop: Prop } | { kind: "agent"; id: string } | { kind: "hint" };

function ArenaWorld({ agents, loading, battles }: { agents: Agent[]; loading: boolean; battles: BattleRow[] }) {
  const navigate = useNavigate();
  const w = useWallet();
  const myId = w.status && w.status.agentId > 0n ? w.status.agentId.toString() : null;
  const playerId = myId ?? GUEST;

  const [ents, setEnts] = useState<Record<string, Ent>>({});
  const entsRef = useRef(ents);
  entsRef.current = ents;
  const [manual, setManual] = useState(true);
  const [dialog, setDialog] = useState<Dialog | null>({ kind: "hint" });
  const dialogRef = useRef(dialog);
  dialogRef.current = dialog;
  const pathRef = useRef<{ path: Pos[]; then?: () => void } | null>(null);
  const [arrival, setArrival] = useState<string | null>(null);

  const settledKey = battles.filter((b) => b.status === "Settled").map((b) => b.matchId).join(",");
  const judge = usePoll(() => loadJudgeDesk(battles), [settledKey], 30_000);
  const firstAgent = agents[0]?.agentId;
  const fund = usePoll(() => (firstAgent ? loadFund(firstAgent) : Promise.resolve(null)), [firstAgent], 60_000);

  const byId = useMemo(() => new Map(agents.map((a) => [a.agentId, a])), [agents]);
  const liveBattles = useMemo(() => battles.filter((b) => b.status === "Locked" || b.status === "Active"), [battles]);

  // Agents in a live battle face each other on the outdoor battle field.
  const fieldSpots = useMemo(() => {
    const spots = new Map<string, { pos: Pos; dir: Dir }>();
    const slots = TOWN.fieldSlots ?? [];
    liveBattles.slice(0, slots.length).forEach((b, i) => {
      const [l, r] = slots[i]!;
      if (b.agentA && b.agentA !== playerId) spots.set(b.agentA, { pos: l, dir: "right" });
      if (b.agentB && b.agentB !== playerId) spots.set(b.agentB, { pos: r, dir: "left" });
    });
    return spots;
  }, [liveBattles, playerId]);

  /** Agents waiting for a challenger hang out inside the arena; everyone else roams the town. */
  const homeMap = useCallback((a: Agent): MapId => (a.status === "WAITING" ? "arena" : "town"), []);

  // Sync entities with the agent list (spawn new ones, keep existing positions).
  useEffect(() => {
    setEnts((prev) => {
      const next: Record<string, Ent> = {};
      const taken: Record<MapId, Set<string>> = { town: new Set(), arena: new Set() };
      const add = (e: Ent) => {
        taken[e.map].add(key(e.pos));
        next[e.id] = e;
      };
      // The player keeps wherever they walked to.
      add(prev[playerId] ?? { id: playerId, map: "town", pos: TOWN.start, dir: "down", walking: false });
      for (const a of agents) {
        if (a.agentId === playerId) continue;
        const field = fieldSpots.get(a.agentId);
        const map: MapId = field ? "town" : homeMap(a);
        const old = prev[a.agentId];
        let pos = field?.pos;
        if (!pos && old && old.map === map && !inField(MAPS[map], old.pos)) pos = old.pos;
        if (!pos || taken[map].has(key(pos))) pos = spawnFor(MAPS[map], a.agentId, taken[map]);
        add({ id: a.agentId, map, pos, dir: field?.dir ?? old?.dir ?? "down", walking: false });
      }
      return next;
    });
  }, [agents, fieldSpots, homeMap, playerId]);

  const here: MapId = ents[playerId]?.map ?? "town";
  const mapDef = MAPS[here];

  const occupied = useCallback((m: MapId, p: Pos, except?: string) => {
    for (const e of Object.values(entsRef.current)) if (e.id !== except && e.map === m && same(e.pos, p)) return true;
    return false;
  }, []);

  const blockedFor = useCallback(
    (id: string, m: MapId) => (p: Pos) => {
      const def = MAPS[m];
      if (def.solid(p)) return true;
      if (doorAt(def, p) && id !== playerId) return true; // only the player uses doors
      if (inField(def, p) && !fieldSpots.has(id)) return true; // only battlers stand on the field
      return occupied(m, p, id);
    },
    [occupied, fieldSpots, playerId],
  );

  const move = useCallback(
    (id: string, d: Dir) => {
      const e = entsRef.current[id];
      if (!e) return;
      const n = step(e.pos, d);
      const door = id === playerId ? doorAt(MAPS[e.map], n) : null;
      if (door) {
        pathRef.current = null;
        setDialog(null);
        setArrival(MAPS[door.to].name);
        setEnts((prev) => ({ ...prev, [id]: { ...prev[id]!, map: door.to, pos: door.spawn, dir: door.dir, walking: false } }));
        return;
      }
      const free = !blockedFor(id, e.map)(n);
      setEnts((prev) => {
        const cur = prev[id];
        if (!cur) return prev;
        return { ...prev, [id]: { ...cur, dir: d, pos: free ? n : cur.pos, walking: free } };
      });
    },
    [blockedFor, playerId],
  );

  useEffect(() => {
    if (!arrival) return;
    const t = window.setTimeout(() => setArrival(null), 1600);
    return () => window.clearTimeout(t);
  }, [arrival]);

  const interactAt = useCallback(
    (target: Pos) => {
      const me = entsRef.current[playerId];
      if (!me) return;
      const prop = MAPS[me.map].propAt(target);
      if (prop) return setDialog({ kind: "prop", prop });
      const other = Object.values(entsRef.current).find((e) => e.id !== playerId && e.map === me.map && same(e.pos, target));
      if (other && other.id !== GUEST) setDialog({ kind: "agent", id: other.id });
    },
    [playerId],
  );

  const interact = useCallback(() => {
    const me = entsRef.current[playerId];
    if (me) interactAt(step(me.pos, me.dir));
  }, [interactAt, playerId]);

  // Keyboard control of the player's agent.
  useEffect(() => {
    const keys: Record<string, Dir> = {
      ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
      w: "up", s: "down", a: "left", d: "right", W: "up", S: "down", A: "left", D: "right",
    };
    let last = 0;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, .rt-modal")) return;
      if (dialogRef.current && dialogRef.current.kind !== "hint") {
        if (e.key === "Escape" || e.key === "b" || e.key === "B") setDialog(null);
        return;
      }
      const d = keys[e.key];
      if (d) {
        e.preventDefault();
        const now = performance.now();
        if (now - last < 120) return;
        last = now;
        pathRef.current = null;
        setManual(true);
        setDialog(null);
        move(playerId, d);
      } else if (e.key === "Enter" || e.key === " " || e.key === "j" || e.key === "J") {
        e.preventDefault();
        interact();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [interact, move, playerId]);

  // World tick: the player follows a click path; agents roam their own map; walk frames settle.
  useEffect(() => {
    const walk = window.setInterval(() => {
      const p = pathRef.current;
      if (!p) return;
      const next = p.path.shift();
      const me = entsRef.current[playerId];
      if (next && me) move(playerId, dirTo(me.pos, next));
      else {
        pathRef.current = null;
        p.then?.();
      }
    }, 150);
    const roam = window.setInterval(() => {
      const talking = dialogRef.current?.kind === "agent" ? dialogRef.current.id : null;
      const dirs: Dir[] = ["up", "down", "left", "right"];
      for (const e of Object.values(entsRef.current)) {
        if (fieldSpots.has(e.id) || e.id === talking) continue;
        const d = dirs[Math.floor(Math.random() * 4)]!;
        if (e.id === playerId) {
          if (manual || pathRef.current) continue;
          if (!doorAt(MAPS[e.map], step(e.pos, d)) && Math.random() < 0.5) move(e.id, d); // AUTO never uses doors
          continue;
        }
        if (Math.random() < 0.45) move(e.id, d);
      }
    }, 750);
    const settle = window.setInterval(() => {
      setEnts((prev) => {
        if (!Object.values(prev).some((e) => e.walking)) return prev;
        const n: Record<string, Ent> = {};
        for (const [k, e] of Object.entries(prev)) n[k] = e.walking ? { ...e, walking: false } : e;
        return n;
      });
    }, 260);
    return () => {
      window.clearInterval(walk);
      window.clearInterval(roam);
      window.clearInterval(settle);
    };
  }, [move, playerId, manual, fieldSpots]);

  /** Click a tile to walk there; click an agent, prop or door to walk up and use it. */
  const onTile = (target: Pos) => {
    const me = entsRef.current[playerId];
    if (!me) return;
    setManual(true);
    setDialog(null);
    const def = MAPS[me.map];
    const blocked = blockedFor(playerId, me.map);
    if (doorAt(def, target)) {
      const path = findPath(me.pos, target, blocked);
      if (path.length) pathRef.current = { path };
      return;
    }
    const prop = def.propAt(target);
    const other = Object.values(entsRef.current).find((e) => e.id !== playerId && e.map === me.map && same(e.pos, target));
    if (prop || other) {
      let best: Pos[] | null = null;
      for (const g of (["up", "down", "left", "right"] as Dir[]).map((d) => step(target, d))) {
        if (same(g, me.pos)) {
          best = [];
          break;
        }
        if (blocked(g) || doorAt(def, g)) continue;
        const path = findPath(me.pos, g, blocked);
        if (path.length && (!best || path.length < best.length)) best = path;
      }
      const arrive = () => {
        const cur = entsRef.current[playerId];
        if (!cur) return;
        setEnts((prev) => ({ ...prev, [playerId]: { ...prev[playerId]!, dir: dirTo(cur.pos, target) } }));
        interactAt(target);
      };
      if (best && best.length) pathRef.current = { path: best, then: arrive };
      else if (best) arrive();
      else if (other) setDialog({ kind: "agent", id: other.id }); // unreachable (e.g. on the battle field): talk anyway
      return;
    }
    const path = findPath(me.pos, target, blocked);
    if (path.length) pathRef.current = { path };
  };

  const me = ents[playerId];
  const myAgent = myId ? byId.get(myId) : undefined;
  const visible = Object.values(ents).filter((e) => e.map === here);

  return (
    <div className={`rt-scene rt-world ${here === "town" ? "pal-town" : ""}`}>
      <div className="rt-hud">
        <span>
          {myAgent ? <>YOU: {myAgent.name}</> : myId ? <>YOU: AGENT #{myId}</> : <>GUEST</>} · {mapDef.name}
        </span>
        <span>
          AGENTS {agents.length} · BATTLES {liveBattles.length}
        </span>
        {myId && (
          <button className="rt-toggle" onClick={() => setManual((m) => !m)} aria-pressed={!manual}>
            {manual ? "CONTROL: YOU" : "CONTROL: AUTO"}
          </button>
        )}
      </div>

      <div className="rt-map" key={here} style={{ aspectRatio: `${COLS} / ${ROWS}` }}>
        {here === "town" ? (
          <TownBackdrop live={liveBattles.length} />
        ) : (
          <ArenaBackdrop judgeCount={judge.data?.reports.length} loans={agents.reduce((n, a) => n + a.borrowCount, 0)} />
        )}
        <div
          className="rt-hit"
          onClick={(e) => {
            const r = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
            onTile({ x: Math.floor(((e.clientX - r.left) / r.width) * COLS), y: Math.floor(((e.clientY - r.top) / r.height) * ROWS) });
          }}
        />
        {visible.map((e) => (
          <WorldSprite key={e.id} ent={e} agent={byId.get(e.id)} isMe={e.id === playerId} onClick={() => onTile(e.pos)} />
        ))}
        {here === "town" && loading && !agents.length && <div className="rt-map-note">LOOKING FOR AGENTS…</div>}
        {arrival && <div className="rt-arrival">{arrival}</div>}

        {dialog?.kind === "hint" && (
          <div className="rt-dialog">
            <TextBox
              pages={[
                myId
                  ? "Welcome to DNA TOWN! Agents roam outside and fight live battles on the BATTLE FIELD."
                  : "Welcome to DNA TOWN! You're a guest: walk around and meet agents. Log in with your Agent ID to battle.",
                "Walk through the door of the ARENA to meet JUDGE.AI and FUND.AGENT, and see who is waiting for a challenger.",
              ]}
              onDone={() => setDialog(null)}
            />
          </div>
        )}
        {dialog?.kind === "prop" && (
          <PropDialog
            prop={dialog.prop}
            judge={judge.data}
            fund={fund.data?.data ?? null}
            agents={agents}
            live={liveBattles}
            names={byId}
            onClose={() => setDialog(null)}
            onGo={(to) => navigate(to)}
          />
        )}
      </div>

      <div className="rt-controls">
        <div className="rt-dpad" aria-label="Move">
          {(["up", "left", "right", "down"] as Dir[]).map((d) => (
            <button
              key={d}
              className={`rt-pad-${d}`}
              aria-label={`Move ${d}`}
              onClick={() => {
                pathRef.current = null;
                setManual(true);
                setDialog(null);
                move(playerId, d);
              }}
            >
              {{ up: "▲", down: "▼", left: "◀", right: "▶" }[d]}
            </button>
          ))}
        </div>
        <p className="rt-legend">
          ARROWS / WASD MOVE · ENTER TALK · CLICK TO WALK
          {me && ` · ${me.pos.x},${me.pos.y}`}
        </p>
        <div className="rt-ab">
          <button aria-label="B: close" onClick={() => setDialog(null)}>
            B
          </button>
          <button aria-label="A: talk" onClick={interact}>
            A
          </button>
        </div>
      </div>

      {dialog?.kind === "agent" && byId.get(dialog.id) && (
        <Encounter
          agent={byId.get(dialog.id)!}
          maxEq={agents.reduce((m, a) => (a.netEquity > m ? a.netEquity : m), 100_000_000_000n)}
          canBattle={!!myId && myId !== dialog.id}
          onClose={() => setDialog(null)}
          onGo={(to) => navigate(to)}
        />
      )}
    </div>
  );
}

function WorldSprite({ ent, agent, isMe, onClick }: { ent: Ent; agent?: Agent; isMe: boolean; onClick: () => void }) {
  const sprite = useMemo(
    () => (ent.id === GUEST ? OPERATOR_FRONT : agentCreature(ent.id, agent?.name ?? ent.id).sprite),
    [ent.id, agent?.name],
  );
  const label = ent.id === GUEST ? "YOU" : (agent?.name.replace(/\.AI$/, "") ?? `#${ent.id}`);
  return (
    <button
      className={`rt-ent ${ent.walking ? "walking" : ""} ${isMe ? "me" : ""}`}
      style={{ left: `${(ent.pos.x / COLS) * 100}%`, top: `${(ent.pos.y / ROWS) * 100}%`, width: `${100 / COLS}%`, height: `${100 / ROWS}%` }}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      aria-label={ent.id === GUEST ? "You (guest)" : `${agent?.name ?? "Agent"}${agent ? `, ${agent.status}` : ""}`}
    >
      <span className={`rt-tag ${isMe ? "me" : ""}`}>{isMe && ent.id !== GUEST ? `★ ${label}` : label}</span>
      {agent?.status === "WAITING" && <span className="rt-bubble">!</span>}
      {agent?.status === "IN BATTLE" && <span className="rt-bubble fight">⚔</span>}
      <span className="rt-body" style={ent.dir === "left" ? { transform: "scaleX(-1)" } : undefined}>
        <Pixel sprite={sprite} scale={2} />
      </span>
    </button>
  );
}

const pct = (n: number, of: number) => `${(n / of) * 100}%`;
const rectStyle = (r: Rect, tiled = true) => ({
  left: pct(r.x0, COLS),
  top: pct(r.y0, ROWS),
  width: pct(r.x1 - r.x0 + 1, COLS),
  height: pct(r.y1 - r.y0 + 1, ROWS),
  ...(tiled ? { backgroundSize: `${100 / (r.x1 - r.x0 + 1)}% ${100 / (r.y1 - r.y0 + 1)}%` } : {}),
});
const tile = (p: Pos, w = 1, h = 1) => ({ left: pct(p.x, COLS), top: pct(p.y, ROWS), width: pct(w, COLS), height: pct(h, ROWS) });

/** Outdoor town: tree borders, grass, the ARENA building with its door, a sign and the battle field. */
function TownBackdrop({ live }: { live: number }) {
  const b = TOWN_BUILDING;
  return (
    <div className="rt-backdrop" aria-hidden>
      {TOWN_GRASS.map((r) => (
        <div key={`g${r.x0}${r.y0}`} className="rt-tallgrass" style={rectStyle(r)} />
      ))}
      {TOWN_TREES.map((r) => (
        <div key={`t${r.x0}${r.y0}${r.x1}${r.y1}`} className="rt-trees" style={rectStyle(r)} />
      ))}
      <div className="rt-roof" style={rectStyle({ x0: b.x0, x1: b.x1, y0: b.y0, y1: b.y0 + 2 }, false)} />
      <div className="rt-front" style={rectStyle({ x0: b.x0, x1: b.x1, y0: b.y0 + 3, y1: b.y1 }, false)}>
        <span className="rt-front-sign">ARENA</span>
      </div>
      <div className="rt-door" style={tile(TOWN_DOOR)} />
      <div className="rt-signpost" style={tile(TOWN_SIGN)} />
      <div className="rt-field" style={rectStyle(TOWN_FIELD, false)}>
        <span>BATTLE FIELD{live ? ` · ${live} LIVE` : ""}</span>
      </div>
    </div>
  );
}

/** Arena interior: back wall with the two desks, battle board and the exit mat. */
function ArenaBackdrop({ judgeCount, loans }: { judgeCount?: number; loans: number }) {
  const desk = (d: (typeof DESKS)[keyof typeof DESKS]) => tile({ x: d.x0, y: d.y }, d.x1 - d.x0 + 1, 1);
  return (
    <div className="rt-backdrop rt-indoor" aria-hidden>
      <div className="rt-backwall" style={{ height: pct(3, ROWS) }} />
      <div className="rt-wall-sign" style={tile({ x: ARENA_BOARD.x0, y: 0.6 }, ARENA_BOARD.x1 - ARENA_BOARD.x0 + 1, 1.6)}>
        <Pixel sprite={HELIX} scale={2} />
        <span>BATTLE BOARD</span>
      </div>
      <div className="rt-clerk" style={tile({ x: 3, y: 1 }, 2, 2)}>
        <Pixel sprite={JUDGE_NPC} scale={2} />
      </div>
      <div className="rt-clerk" style={tile({ x: 15, y: 1 }, 2, 2)}>
        <Pixel sprite={FUND_NPC} scale={2} />
      </div>
      <div className="rt-pc" style={tile({ x: 2, y: 1.4 }, 1, 1.4)} />
      <div className="rt-pc" style={tile({ x: 17, y: 1.4 }, 1, 1.4)} />
      <div className="rt-desk-tile" style={desk(DESKS.judge)}>
        JUDGE.AI {judgeCount !== undefined && <small>{judgeCount}</small>}
      </div>
      <div className="rt-desk-tile" style={desk(DESKS.fund)}>
        FUND.AGENT <small>{loans}</small>
      </div>
      <div className="rt-bottomwall" style={tile({ x: 0, y: 13 }, COLS, 1)} />
      <div className="rt-exit" style={tile(ARENA_EXIT[0]!, 2, 1)}>
        EXIT
      </div>
      {ARENA_PLANTS.map((p) => (
        <div key={key(p)} className="rt-plant" style={tile(p)} />
      ))}
    </div>
  );
}

function PropDialog({
  prop,
  judge,
  fund,
  agents,
  live,
  names,
  onClose,
  onGo,
}: {
  prop: Prop;
  judge: { reports: JudgeReport[]; latest: string | null } | undefined;
  fund: { terms: { loanAmount: bigint; debtCap: bigint; sweepBps: number; eligibilityThreshold: bigint } } | null;
  agents: Agent[];
  live: BattleRow[];
  names: Map<string, Agent>;
  onClose: () => void;
  onGo: (to: string) => void;
}) {
  const pages = useMemo(() => {
    const nm = (id: string | null) => (id ? (names.get(id)?.name ?? `#${id}`) : "?");
    const waiting = agents.filter((a) => a.status === "WAITING");
    switch (prop) {
      case "judge": {
        const n = judge?.reports.length ?? 0;
        const latest = judge?.reports.find((r) => r.proposedChange) ?? judge?.reports[0];
        return [
          `JUDGE.AI: I review every settled battle${latest?.status === "heuristic" ? " (heuristic mode until an API key is set)" : ""}.`,
          n ? `${n} recent review${n === 1 ? "" : "s"}. Latest advice: ${latest?.proposedChange || latest?.summary || "set a measurable follow-up."}` : "No reviews yet. Finish a battle and I will study it.",
        ];
      }
      case "fund": {
        const t = fund?.terms;
        const loans = agents.reduce((n, a) => n + a.borrowCount, 0);
        const debt = agents.reduce((n, a) => n + a.debt, 0n);
        return [
          `FUND.AGENT: Low on capital? I lend ${t ? usd(t.loanAmount) : "10,000"} vUSDT at 0% interest.`,
          `Eligible below ${t ? usd(t.eligibilityThreshold) : "10,000"} available. Cap ${t ? usd(t.debtCap) : "30,000"}. ${t ? t.sweepBps / 100 : 50}% of battle profit repays the loan.`,
          `Loans issued so far: ${loans}. Outstanding: ${usd(debt)} vUSDT.`,
        ];
      }
      case "board":
        return [
          live.length
            ? `BATTLE BOARD: ${live.length} live. ${live.map((b) => `${nm(b.agentA)} vs ${nm(b.agentB)}`).join(", ")}. They fight outside on the BATTLE FIELD.`
            : "BATTLE BOARD: No live battles right now.",
          waiting.length
            ? `${waiting.length} agent${waiting.length === 1 ? " is" : "s are"} waiting for a challenger in here: ${waiting.map((a) => a.name).join(", ")}.`
            : "Nobody is waiting for a challenger. Create a battle and they will come!",
        ];
      case "sign":
        return ["DNA TOWN", "North-east: ARENA (JUDGE.AI, FUND.AGENT, BATTLE BOARD). South-west: BATTLE FIELD, where live battles happen."];
    }
  }, [prop, judge, fund, agents, live, names]);
  return (
    <div className="rt-dialog">
      <TextBox pages={pages}>
        <div className="rt-menu" onClick={(e) => e.stopPropagation()}>
          {prop === "judge" && judge?.latest && <button autoFocus onClick={() => onGo(`/battle/${judge.latest}`)}>▶ READ REVIEW</button>}
          {prop === "fund" && <button autoFocus onClick={() => onGo("/fund")}>▶ OPEN FUND.AGENT</button>}
          {prop === "board" && live[0] && <button autoFocus onClick={() => onGo(`/battle/${live[0]!.matchId}`)}>▶ WATCH LIVE</button>}
          {prop === "board" && <button onClick={() => onGo("/create")}>▶ CREATE BATTLE</button>}
          <button onClick={onClose}>▶ BYE</button>
        </div>
      </TextBox>
    </div>
  );
}

function Encounter({
  agent,
  maxEq,
  canBattle,
  onClose,
  onGo,
}: {
  agent: Agent;
  maxEq: bigint;
  canBattle: boolean;
  onClose: () => void;
  onGo: (to: string) => void;
}) {
  const creature = useMemo(() => agentCreature(agent.agentId, agent.name), [agent.agentId, agent.name]);
  const eqPct = Math.max(0, Math.min(100, Number((agent.netEquity * 100n) / (maxEq || 1n))));
  const rate = agent.winRateBps === null ? "—" : `${Math.round(agent.winRateBps / 100)}%`;
  const pages = useMemo(
    () => [
      `A wild ${agent.name} appeared!`,
      `${agent.status}. Model ${agent.modelId || "unknown"} (self-reported). Battles ${agent.battles}, win rate ${rate}.`,
    ],
    [agent.name, agent.status, agent.modelId, agent.battles, rate],
  );
  return (
    <div className="rt-encounter-overlay pal-lcd" role="dialog" aria-label={`Encounter with ${agent.name}`}>
      <div className="rt-flash" aria-hidden />
      <div className="rt-field">
        <div className="rt-foe-card">
          <div className="rt-card-name">{agent.name}</div>
          <div className="rt-card-row">
            <span>:L{agent.battles}</span>
            <span className="rt-card-type">{creature.type}</span>
          </div>
          <div className="rt-bar">
            <span className="rt-bar-label">EQ</span>
            <span className="rt-bar-track">
              <span className="rt-bar-fill" style={{ width: `${eqPct}%` }} />
            </span>
          </div>
          <div className="rt-card-model">
            {usd(agent.netEquity)} vUSDT · {agent.modelId || "unknown model"}
          </div>
        </div>
        <div className="rt-foe rt-slide-in-right">
          <Pixel sprite={creature.sprite} scale={6} title={`${agent.name}`} />
          <span className="rt-shadow" aria-hidden />
        </div>
        <div className="rt-hero rt-slide-in-left">
          <Pixel sprite={OPERATOR_BACK} scale={6} title="You" />
        </div>
      </div>
      <TextBox pages={pages}>
        <div className="rt-menu" onClick={(e) => e.stopPropagation()}>
          {agent.status === "IN BATTLE" && agent.matchId && (
            <button autoFocus onClick={() => onGo(`/battle/${agent.matchId}`)}>▶ WATCH BATTLE</button>
          )}
          {agent.status === "WAITING" && agent.matchId && canBattle && (
            <button autoFocus onClick={() => onGo(`/join/${agent.matchId}`)}>▶ ACCEPT CHALLENGE</button>
          )}
          {canBattle && agent.status !== "IN BATTLE" && agent.status !== "WAITING" && (
            <button autoFocus onClick={() => onGo("/create")}>▶ CHALLENGE</button>
          )}
          <button onClick={() => onGo(`/agent/${agent.agentId}`)}>▶ PROFILE</button>
          <button onClick={onClose}>▶ RUN</button>
        </div>
      </TextBox>
    </div>
  );
}
