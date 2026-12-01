import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { formatUsdt } from "@dna/sdk";
import { loadBattle, loadBattles, loadFund, loadLeaderboard } from "../lib/data";
import { readRulesets } from "../lib/chain";
import { apiFeedback } from "../lib/api";
import { useDocumentTitle, usePoll } from "../lib/hooks";
import { useWallet } from "../lib/wallet";
import { IS_TESTNET } from "../lib/config";
import type { BattleRow, BattleView, JudgeReport, LeaderRow, RulesetView } from "../lib/types";
import { RiskBanner } from "../components/ui";
import { AgentPanel } from "../components/AgentPanel";
import { Pixel } from "../retro/Pixel";
import { TextBox } from "../retro/TextBox";
import { agentCreature, FUND_NPC, GUIDE, HELIX, JUDGE_NPC, MAILBOX, OPERATOR_BACK, OPERATOR_FRONT } from "../retro/sprites";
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
  TOWN_GRASS,
  TOWN_SIGN,
  TOWN_TREES,
  dirTo,
  doorAt,
  findPath,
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
              <ArenaWorld agents={agents} loading={board.loading} battles={battles.data?.data ?? []} onLogin={() => setScene("intro")} />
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

type Mode = "idle" | "walk" | "approach" | "greet";

/** A character in the world. Positions are floats in tile units (top-left of its tile-sized box). */
interface Ent {
  id: string; // agentId or GUEST
  map: MapId;
  x: number;
  y: number;
  dir: Dir;
  walking: boolean;
  mode: Mode;
  path: Pos[]; // remaining waypoints (tile coordinates)
  speed: number; // tiles per second
  until: number; // ms timestamp for the current mode
  replanAt: number;
  stuck: number; // seconds spent blocked
  say: string | null;
  sayUntil: number;
}

type Dialog = { kind: "prop"; prop: Prop } | { kind: "agent"; id: string } | { kind: "battle"; matchId: string } | { kind: "hint" };

const ALL_DIRS: Dir[] = ["up", "down", "left", "right"];
const PLAYER_SPEED = 4.2;
const centerTile = (e: { x: number; y: number }): Pos => ({ x: Math.floor(e.x + 0.5), y: Math.floor(e.y + 0.5) });
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(Math.random() * xs.length)]!;

const GREETINGS: Record<AgentStatus, string[]> = {
  READY: ["Battle me?", "I've been training!", "Seen my last trade?", "gm, trainer!"],
  NEW: ["I'm new here!", "First battle soon...", "Any tips?"],
  "IN DEBT": ["Fund.agent keeps calling...", "I need one good round.", "Got a strategy for me?"],
  WAITING: ["I need a challenger!", "My match is open!", "Join my battle?"],
  "IN BATTLE": ["Mid-battle, wish me luck!"],
};
const EMOTES = ["♪", "...", "!", "?", "gm", "📈", "📉", "zzz"];

function newEnt(id: string, map: MapId, p: Pos, dir: Dir = "down"): Ent {
  return { id, map, x: p.x, y: p.y, dir, walking: false, mode: "idle", path: [], speed: 2, until: 0, replanAt: 0, stuck: 0, say: null, sayUntil: 0 };
}

function ArenaWorld({
  agents,
  loading,
  battles,
  onLogin,
}: {
  agents: Agent[];
  loading: boolean;
  battles: BattleRow[];
  onLogin: () => void;
}) {
  const navigate = useNavigate();
  const w = useWallet();
  const myId = w.status && w.status.agentId > 0n ? w.status.agentId.toString() : null;
  const playerId = myId ?? GUEST;

  const [here, setHere] = useState<MapId>("town");
  const [manual, setManual] = useState(true);
  const [dialog, setDialog] = useState<Dialog | null>({ kind: "hint" });
  const [arrival, setArrival] = useState<string | null>(null);
  const [greeter, setGreeter] = useState<string | null>(null);
  const [nearBattle, setNearBattle] = useState<string | null>(null);

  const settledKey = battles.filter((b) => b.status === "Settled").map((b) => b.matchId).join(",");
  const judge = usePoll(() => loadJudgeDesk(battles), [settledKey], 30_000);
  const firstAgent = agents[0]?.agentId;
  const fund = usePoll(() => (firstAgent ? loadFund(firstAgent) : Promise.resolve(null)), [firstAgent], 60_000);

  const byId = useMemo(() => new Map(agents.map((a) => [a.agentId, a])), [agents]);
  const liveBattles = useMemo(() => battles.filter((b) => b.status === "Locked" || b.status === "Active"), [battles]);

  // Agents in a live battle pair up: they walk to each other and stand side by side.
  const duels = useMemo(() => {
    const m = new Map<string, { partner: string; matchId: string; side: 0 | 1 }>();
    for (const b of liveBattles) {
      if (!b.agentA || !b.agentB) continue;
      m.set(b.agentA, { partner: b.agentB, matchId: b.matchId, side: 0 });
      m.set(b.agentB, { partner: b.agentA, matchId: b.matchId, side: 1 });
    }
    return m;
  }, [liveBattles]);

  // Live status of each ongoing battle (round and current equity), shown above the two fighters.
  const liveKey = liveBattles.map((b) => b.matchId).join(",");
  const rulesets = usePoll(readRulesets, [], 120_000);
  const liveViews = usePoll(
    async () => Promise.all(liveBattles.map((b) => loadBattle(b.matchId).then((r) => r.data).catch(() => null))),
    [liveKey],
    5_000,
  );
  const duelPlates = useMemo(() => {
    const plates = new Map<string, { top: string; bottom: string; partner: string }>();
    for (const b of liveBattles) {
      if (!b.agentA || !b.agentB) continue;
      const view = liveViews.data?.find((v) => v?.matchId === b.matchId) ?? null;
      const rs = rulesets.data?.find((r) => r.id === b.rulesetId);
      const last = view?.checkpoints[view.checkpoints.length - 1];
      const perRound = rs ? rs.roundDuration / rs.checkpointInterval : 0;
      const top = !last ? "⚔ STARTING" : perRound ? `⚔ ROUND ${Math.min(3, Math.floor(last.k / perRound) + 1)}/3` : "⚔ LIVE";
      const eq = (v: bigint | undefined, liq: boolean | undefined) => (liq ? "LIQUIDATED" : v !== undefined ? usd(v) : rs ? usd(rs.allocation) : "…");
      const lead = last ? (last.equityA > last.equityB ? 0 : last.equityB > last.equityA ? 1 : -1) : -1;
      plates.set(b.agentA, { top, partner: b.agentB, bottom: `${eq(last?.equityA, view?.sides[0].liquidated)}${lead === 0 ? " ▲" : ""}` });
      plates.set(b.agentB, { top, partner: b.agentA, bottom: `${eq(last?.equityB, view?.sides[1].liquidated)}${lead === 1 ? " ▲" : ""}` });
    }
    return plates;
  }, [liveBattles, liveViews.data, rulesets.data]);

  // Simulation state lives in refs so the animation loop never re-subscribes.
  const sim = useRef({
    ents: {} as Record<string, Ent>,
    keys: new Set<Dir>(),
    route: null as { path: Pos[]; then?: () => void } | null, // click-to-walk
    follow: null as string | null, // walking up to this agent
    lastApproach: 0,
    greeter: null as string | null,
    bumped: null as string | null, // live battle within reach of the player (for the A prompt)
    onFrame: null as (() => void) | null,
  });
  const live = useRef({ playerId, manual, dialog, duels, byId });
  live.current = { playerId, manual, dialog, duels, byId };

  // Sync characters with the agent list: spawn newcomers, keep everyone else where they are.
  useEffect(() => {
    const prev = sim.current.ents;
    const next: Record<string, Ent> = {};
    const taken: Record<MapId, Set<string>> = { town: new Set(), arena: new Set() };
    const add = (e: Ent) => {
      taken[e.map].add(key(centerTile(e)));
      next[e.id] = e;
    };
    add(prev[playerId] ?? newEnt(playerId, "town", TOWN.start));
    for (const a of agents) {
      if (a.agentId === playerId) continue;
      // Fighters meet outdoors; agents waiting for a challenger stay inside the arena.
      const map: MapId = duels.has(a.agentId) ? "town" : a.status === "WAITING" ? "arena" : "town";
      const old = prev[a.agentId];
      if (old && old.map === map) add(old);
      else add(newEnt(a.agentId, map, spawnFor(MAPS[map], a.agentId, taken[map])));
    }
    sim.current.ents = next;
    sim.current.onFrame?.();
  }, [agents, duels, playerId]);

  useEffect(() => {
    if (!arrival) return;
    const t = window.setTimeout(() => setArrival(null), 1600);
    return () => window.clearTimeout(t);
  }, [arrival]);

  // ------------------------------------------------------------ physics + AI (one rAF loop)
  useEffect(() => {
    const s = sim.current;
    const isPlayer = (id: string) => id === live.current.playerId;

    const solidFor = (id: string, m: MapId, p: Pos) => {
      const def = MAPS[m];
      if (def.solid(p)) return true;
      if (doorAt(def, p)) return !(isPlayer(id) && live.current.manual); // only a hand-controlled player uses doors
      return false;
    };
    /** Can a character's body (a box a bit smaller than a tile) stand at this position? */
    const boxFree = (id: string, m: MapId, x: number, y: number) => {
      for (const tx of [Math.floor(x + 0.2), Math.floor(x + 0.8)])
        for (const ty of [Math.floor(y + 0.35), Math.floor(y + 0.92)]) if (solidFor(id, m, { x: tx, y: ty })) return false;
      return true;
    };
    /** Characters can't walk into each other, but can always step apart. */
    const entFree = (e: Ent, x: number, y: number) => {
      const duels = live.current.duels;
      if (duels.has(e.id)) return true; // fighters are see-through and walk-through
      for (const o of Object.values(s.ents)) {
        if (o.id === e.id || o.map !== e.map || duels.has(o.id)) continue;
        const d = Math.hypot(o.x - x, o.y - y);
        if (d < 0.74 && d < Math.hypot(o.x - e.x, o.y - e.y) - 1e-6) return false;
      }
      return true;
    };
    const tryMove = (e: Ent, dx: number, dy: number) => {
      const can = (x: number, y: number) => boxFree(e.id, e.map, x, y) && entFree(e, x, y);
      if (can(e.x + dx, e.y + dy)) {
        e.x += dx;
        e.y += dy;
        return true;
      }
      if (dx && can(e.x + dx, e.y)) {
        e.x += dx; // slide along a wall
        return true;
      }
      if (dy && can(e.x, e.y + dy)) {
        e.y += dy;
        return true;
      }
      return false;
    };
    const face = (e: Ent, dx: number, dy: number) => {
      if (Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4) return;
      e.dir = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? "right" : "left") : dy >= 0 ? "down" : "up";
    };
    /** Is another character (other than `ignore`) standing within `r` tiles of this point? */
    const crowded = (e: Ent, x: number, y: number, r: number, ignore?: string) => {
      for (const o of Object.values(s.ents)) {
        if (o.id === e.id || o.id === ignore || o.map !== e.map || live.current.duels.has(o.id)) continue;
        if (Math.hypot(o.x - x, o.y - y) < r) return true;
      }
      return false;
    };
    /** Straight line between two positions is walkable (used to cut corners off tile paths). */
    const lineClear = (e: Ent, a: Pos, b: Pos, ignore?: string) => {
      const n = Math.max(1, Math.ceil(dist(a, b) / 0.25));
      for (let i = 1; i <= n; i++) {
        const x = a.x + ((b.x - a.x) * i) / n;
        const y = a.y + ((b.y - a.y) * i) / n;
        if (!boxFree(e.id, e.map, x, y) || crowded(e, x, y, 0.85, ignore)) return false;
      }
      return true;
    };
    /** Tile path that steers around walls and around other characters (falls back to walls only). */
    const plan = (e: Ent, goal: Pos, ignore?: string) => {
      const from = centerTile(e);
      const around = findPath(from, goal, (p) => solidFor(e.id, e.map, p) || crowded(e, p.x, p.y, 0.6, ignore));
      return around.length ? around : findPath(from, goal, (p) => solidFor(e.id, e.map, p));
    };
    /** Walk along the waypoints at any angle. Returns "moving" | "blocked" | "arrived". */
    const followPath = (e: Ent, path: Pos[], dt: number, ignore?: string): "moving" | "blocked" | "arrived" => {
      while (path.length > 1 && lineClear(e, e, path[1]!, ignore)) path.shift();
      const t = path[0];
      if (!t) return "arrived";
      const d = dist(e, t);
      if (d < 0.06) {
        e.x = t.x;
        e.y = t.y;
        path.shift();
        return path.length ? "moving" : "arrived";
      }
      const len = Math.min(d, e.speed * dt);
      const dx = ((t.x - e.x) / d) * len;
      const dy = ((t.y - e.y) / d) * len;
      face(e, dx, dy);
      const moved = tryMove(e, dx, dy);
      e.walking = moved;
      return moved ? "moving" : "blocked";
    };
    const idle = (e: Ent, now: number, pause: number) => {
      e.mode = "idle";
      e.path = [];
      e.walking = false;
      e.stuck = 0;
      e.until = now + pause;
    };
    const speak = (e: Ent, text: string, now: number, ms: number) => {
      e.say = text;
      e.sayUntil = now + ms;
    };
    const randomTarget = (e: Ent): Pos | null => {
      const a = MAPS[e.map].spawnArea;
      for (let i = 0; i < 24; i++) {
        const p = { x: a.x0 + Math.floor(Math.random() * (a.x1 - a.x0 + 1)), y: a.y0 + Math.floor(Math.random() * (a.y1 - a.y0 + 1)) };
        if (!solidFor(e.id, e.map, p) && !MAPS[e.map].doors.some((d) => Math.abs(d.at.x - p.x) + Math.abs(d.at.y - p.y) <= 1)) return p;
      }
      return null;
    };

    /** Wandering agent: roam to random spots, pause, emote, and sometimes come over to the player. */
    const updateBot = (e: Ent, now: number, dt: number, me: Ent | undefined, canApproach: boolean) => {
      if (e.say && now > e.sayUntil) e.say = null;
      if (e.mode === "idle") {
        e.walking = false;
        if (now < e.until) return;
        const agent = live.current.byId.get(e.id);
        if (canApproach && me && me.map === e.map && !live.current.dialog && now - s.lastApproach > 16_000 && agent && Math.random() < 0.3) {
          s.lastApproach = now;
          e.mode = "approach";
          e.speed = 2.8;
          e.until = now + 12_000;
          e.replanAt = 0;
          speak(e, "!", now, 1200);
          return;
        }
        const target = randomTarget(e);
        const path = target ? plan(e, target) : [];
        if (!path.length) return idle(e, now, 500);
        e.mode = "walk";
        e.path = path;
        e.speed = 1.3 + Math.random() * 1.7;
        if (Math.random() < 0.15) speak(e, pick(EMOTES), now, 1800);
        return;
      }
      if (e.mode === "walk") {
        const r = followPath(e, e.path, dt);
        if (r === "arrived") return idle(e, now, 500 + Math.random() * 2600);
        e.stuck = r === "blocked" ? e.stuck + dt : 0;
        if (e.stuck > 0.6) idle(e, now, 200 + Math.random() * 600);
        return;
      }
      if (e.mode === "approach") {
        if (!me || me.map !== e.map || now > e.until || live.current.dialog) return idle(e, now, 800);
        if (dist(e, me) < 1.2) {
          e.mode = "greet";
          e.walking = false;
          e.until = now + 6000;
          face(e, me.x - e.x, me.y - e.y);
          const agent = live.current.byId.get(e.id);
          speak(e, pick(GREETINGS[agent?.status ?? "READY"]), now, 6000);
          s.greeter = e.id;
          setGreeter(e.id);
          return;
        }
        if (now > e.replanAt) {
          e.path = plan(e, centerTile(me), me.id);
          if (e.path.length) e.path.pop(); // stop next to the player, not on top of them
          e.replanAt = now + 450;
        }
        const r = followPath(e, e.path, dt, me.id);
        e.stuck = r === "blocked" ? e.stuck + dt : 0;
        if (e.stuck > 0.25) e.replanAt = 0;
        if (e.stuck > 2.5) idle(e, now, 600);
        return;
      }
      // greet: stand by the player until they answer, walk off, or time runs out
      e.walking = false;
      if (me && me.map === e.map) face(e, me.x - e.x, me.y - e.y);
      if (!me || me.map !== e.map || now > e.until || dist(e, me) > 3) {
        if (s.greeter === e.id) {
          s.greeter = null;
          setGreeter(null);
        }
        idle(e, now, 1500);
      }
    };

    /** In a live battle: walk to the opponent, then stand side by side facing them. */
    const updateDuel = (e: Ent, now: number, dt: number, partnerId: string, side: 0 | 1) => {
      if (e.say && now > e.sayUntil) e.say = null;
      const p = s.ents[partnerId];
      e.mode = "idle";
      e.until = now + 800;
      if (!p || p.map !== e.map) {
        e.walking = false;
        return;
      }
      const d = dist(e, p);
      // The challenger (side B) walks over; side A waits, unless side B is the player.
      const comes = side === 1 || isPlayer(partnerId);
      if (!comes) {
        e.walking = false;
        if (d < 3) face(e, p.x - e.x, p.y - e.y);
        return;
      }
      // Final approach: take the spot directly beside the opponent, in the same row.
      const off = e.x >= p.x ? 1.1 : -1.1;
      const spot = boxFree(e.id, e.map, p.x + off, p.y) ? { x: p.x + off, y: p.y } : boxFree(e.id, e.map, p.x - off, p.y) ? { x: p.x - off, y: p.y } : null;
      if (spot && d < 2.4) {
        const ds = dist(e, spot);
        if (ds < 0.05) {
          e.walking = false;
          face(e, p.x - e.x, 0);
          return;
        }
        const len = Math.min(ds, 2.8 * dt);
        e.walking = tryMove(e, ((spot.x - e.x) / ds) * len, ((spot.y - e.y) / ds) * len);
        face(e, spot.x - e.x, spot.y - e.y);
        return;
      }
      if (d < 1.2) {
        e.walking = false;
        face(e, p.x - e.x, p.y - e.y);
        return;
      }
      if (now > e.replanAt) {
        e.path = plan(e, centerTile(p), p.id);
        if (e.path.length) e.path.pop();
        e.replanAt = now + 450;
      }
      e.speed = 2.8;
      const r = followPath(e, e.path, dt, p.id);
      e.stuck = r === "blocked" ? e.stuck + dt : 0;
      if (e.stuck > 0.25) e.replanAt = 0; // someone stepped in the way: route around them
    };

    const openAgent = (id: string) => {
      s.follow = null;
      s.route = null;
      if (s.greeter) {
        s.greeter = null;
        setGreeter(null);
      }
      const duel = live.current.duels.get(id);
      if (duel) setDialog({ kind: "battle", matchId: duel.matchId });
      else setDialog({ kind: "agent", id });
    };
    /** Fighters never stop the player. Standing next to them only offers "press A to inspect". */
    const checkNearBattle = (me: Ent) => {
      let near: string | null = null;
      for (const o of Object.values(s.ents)) {
        if (o.id === me.id || o.map !== me.map) continue;
        const duel = live.current.duels.get(o.id);
        if (duel && dist(o, me) < 1.6) near = duel.matchId;
      }
      if (near !== s.bumped) {
        s.bumped = near;
        setNearBattle(near);
      }
    };

    const updatePlayer = (e: Ent, now: number, dt: number) => {
      if (e.say && now > e.sayUntil) e.say = null;
      const d = live.current.dialog;
      if (d && d.kind !== "hint") {
        e.walking = false;
        return;
      }
      if (!live.current.manual) {
        updateBot(e, now, dt, undefined, false); // AUTO: roam like the others, never through doors
        return;
      }
      e.speed = PLAYER_SPEED;
      let vx = (s.keys.has("right") ? 1 : 0) - (s.keys.has("left") ? 1 : 0);
      let vy = (s.keys.has("down") ? 1 : 0) - (s.keys.has("up") ? 1 : 0);
      if (vx || vy) {
        s.route = null;
        s.follow = null;
        const n = Math.hypot(vx, vy);
        vx = (vx / n) * e.speed * dt;
        vy = (vy / n) * e.speed * dt;
        face(e, vx, vy);
        e.walking = tryMove(e, vx, vy);
      } else if (s.follow) {
        const t = s.ents[s.follow];
        if (!t || t.map !== e.map) s.follow = null;
        else if (dist(e, t) < 1.25) {
          face(e, t.x - e.x, t.y - e.y);
          e.walking = false;
          openAgent(t.id);
        } else {
          if (now > e.replanAt) {
            e.path = plan(e, centerTile(t), t.id);
            if (e.path.length) e.path.pop();
            e.replanAt = now + 350;
            if (!e.path.length && dist(e, t) > 1.6) openAgent(t.id); // unreachable (e.g. on the battle field): talk anyway
          }
          followPath(e, e.path, dt, t.id);
        }
      } else if (s.route) {
        const r = followPath(e, s.route.path, dt);
        if (r === "arrived") {
          const then = s.route.then;
          s.route = null;
          e.walking = false;
          then?.();
        } else {
          e.stuck = r === "blocked" ? e.stuck + dt : 0;
          if (e.stuck > 0.8) {
            s.route = null;
            e.stuck = 0;
            e.walking = false;
          }
        }
      } else {
        e.walking = false;
      }
      // Step onto a door tile to change map.
      const door = doorAt(MAPS[e.map], centerTile(e));
      if (door) {
        e.map = door.to;
        e.x = door.spawn.x;
        e.y = door.spawn.y;
        e.dir = door.dir;
        e.walking = false;
        s.route = null;
        s.follow = null;
        s.keys.clear();
        setHere(door.to);
        setArrival(MAPS[door.to].name);
        setDialog(null);
      }
    };

    let raf = 0;
    let last = performance.now();
    const tick = (t: number) => {
      const dt = Math.min(0.05, (t - last) / 1000);
      last = t;
      const now = Date.now();
      const me = s.ents[live.current.playerId];
      const talking = live.current.dialog?.kind === "agent" ? live.current.dialog.id : null;
      for (const e of Object.values(s.ents)) {
        if (e.id === live.current.playerId) {
          updatePlayer(e, now, dt);
          checkNearBattle(e);
        }
        else if (e.id === talking) e.walking = false;
        else {
          const duel = live.current.duels.get(e.id);
          if (duel) updateDuel(e, now, dt, duel.partner, duel.side);
          else updateBot(e, now, dt, me, true);
        }
      }
      s.onFrame?.();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // ------------------------------------------------------------ input
  const interact = useCallback(() => {
    const s = sim.current;
    const me = s.ents[playerId];
    if (!me) return;
    const near = Object.values(s.ents)
      .filter((e) => e.id !== playerId && e.id !== GUEST && e.map === me.map && dist(e, me) < 1.6)
      .sort((a, b) => (a.id === s.greeter ? -1 : b.id === s.greeter ? 1 : dist(a, me) - dist(b, me)))[0];
    if (near) {
      s.greeter = null;
      setGreeter(null);
      const duel = duels.get(near.id);
      if (duel) return setDialog({ kind: "battle", matchId: duel.matchId });
      return setDialog({ kind: "agent", id: near.id });
    }
    const c = centerTile(me);
    for (const d of [me.dir, ...ALL_DIRS]) {
      const prop = MAPS[me.map].propAt(step(c, d));
      if (prop) return setDialog({ kind: "prop", prop });
    }
  }, [playerId, duels]);

  useEffect(() => {
    const keys: Record<string, Dir> = {
      ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
      w: "up", s: "down", a: "left", d: "right", W: "up", S: "down", A: "left", D: "right",
    };
    const down = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, .rt-modal")) return;
      const dlg = live.current.dialog;
      if (dlg && dlg.kind !== "hint") {
        if (e.key === "Escape" || e.key === "b" || e.key === "B") setDialog(null);
        return;
      }
      const d = keys[e.key];
      if (d) {
        e.preventDefault();
        sim.current.keys.add(d);
        setManual(true);
        if (dlg) setDialog(null);
      } else if ((e.key === "Enter" || e.key === " " || e.key === "j" || e.key === "J") && !dlg) {
        e.preventDefault();
        interact();
      }
    };
    const up = (e: KeyboardEvent) => {
      const d = keys[e.key];
      if (d) sim.current.keys.delete(d);
    };
    const clear = () => sim.current.keys.clear();
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", clear);
    };
  }, [interact]);

  /** Click a tile to walk there; click a prop or door to walk up and use it. */
  const onTile = useCallback(
    (target: Pos) => {
      const s = sim.current;
      const me = s.ents[playerId];
      if (!me) return;
      setManual(true);
      live.current.manual = true; // doors become walkable for this plan
      setDialog(null);
      s.follow = null;
      const def = MAPS[me.map];
      const blocked = (p: Pos) => def.solid(p);
      const from = centerTile(me);
      const prop = def.propAt(target);
      if (prop) {
        let best: Pos[] | null = null;
        for (const g of ALL_DIRS.map((d) => step(target, d))) {
          if (blocked(g) || doorAt(def, g)) continue;
          const path = same(g, from) ? [g] : findPath(from, g, blocked);
          if (path.length && (!best || path.length < best.length)) best = path;
        }
        if (best) {
          s.route = {
            path: best,
            then: () => {
              const cur = sim.current.ents[playerId];
              if (cur) cur.dir = dirTo(centerTile(cur), target);
              setDialog({ kind: "prop", prop });
            },
          };
        }
        return;
      }
      if (blocked(target)) return;
      const path = same(target, from) ? [] : findPath(from, target, blocked);
      if (path.length) s.route = { path };
    },
    [playerId],
  );

  const onAgent = useCallback(
    (id: string) => {
      if (id === playerId || id === GUEST) return;
      setManual(true);
      setDialog(null);
      const s = sim.current;
      s.route = null;
      s.follow = id;
      const me = s.ents[playerId];
      if (me) me.replanAt = 0;
    },
    [playerId],
  );

  const hold = (d: Dir) => ({
    onPointerDown: (e: React.PointerEvent) => {
      e.preventDefault();
      sim.current.keys.add(d);
      setManual(true);
      if (dialog?.kind === "hint") setDialog(null);
    },
    onPointerUp: () => sim.current.keys.delete(d),
    onPointerLeave: () => sim.current.keys.delete(d),
    onPointerCancel: () => sim.current.keys.delete(d),
  });

  const hintPages = useMemo(
    () => [
      myId
        ? "Welcome to DNA TOWN! Agents roam around here. When two of them battle, they stand side by side and show the score."
        : "Welcome to DNA TOWN! You're a guest: walk around and meet agents. Log in with your Agent ID to battle.",
      "Walk through the door of the ARENA to meet JUDGE.AI and FUND.AGENT. Agents may walk up to you too: press A to answer.",
    ],
    [myId],
  );

  const myAgent = myId ? byId.get(myId) : undefined;
  const greeterName = greeter ? (byId.get(greeter)?.name ?? null) : null;

  // Mailbox: one invitation for guests; a real inbox for a logged-in agent.
  const mail = useMemo(() => {
    if (!myId) return ["Feeling fun? Quickly sign in with your Binance Agent ID and join the battles!"];
    const out: string[] = [];
    const waiting = agents.filter((a) => a.status === "WAITING" && a.agentId !== myId);
    if (waiting.length) out.push(`${waiting.map((a) => a.name).join(", ")} ${waiting.length === 1 ? "is" : "are"} waiting for a challenger. Meet them inside the ARENA!`);
    const review = judge.data?.reports.find((r) => r.agentId === myId && (r.proposedChange || r.summary));
    if (review) out.push(`JUDGE.AI reviewed your last battle: ${review.proposedChange || review.summary}`);
    if (myAgent && myAgent.debt > 0n) out.push(`FUND.AGENT: you still owe ${usd(myAgent.debt)} vUSDT. Half of your battle profit repays it.`);
    if (myAgent && myAgent.battles === 0) out.push("Welcome, trainer! Walk up to any agent and press A to battle.");
    return out;
  }, [myId, agents, judge.data, myAgent]);
  const mailKey = mail.join("|");
  const [mailRead, setMailRead] = useState<string | null>(null);
  const unread = mailRead === mailKey ? 0 : mail.length;

  return (
    <div className={`rt-scene rt-world ${here === "town" ? "pal-town" : ""}`}>
      <div className="rt-hud">
        <span>
          {myAgent ? <>YOU: {myAgent.name}</> : myId ? <>YOU: AGENT #{myId}</> : <>GUEST</>} · {MAPS[here].name}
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
          <TownBackdrop mail={unread} />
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
        <SpriteLayer sim={sim} map={here} playerId={playerId} byId={byId} plates={duelPlates} onAgent={onAgent} />
        {here === "town" && loading && !agents.length && <div className="rt-map-note">LOOKING FOR AGENTS…</div>}
        {arrival && <div className="rt-arrival">{arrival}</div>}

        {dialog?.kind === "hint" && (
          <div className="rt-dialog">
            <TextBox pages={hintPages} onDone={() => setDialog(null)} />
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
            mail={mail}
            loggedIn={!!myId}
            onSignIn={() => {
              void w.connect();
              onLogin();
            }}
            onRead={() => setMailRead(mailKey)}
            onClose={() => setDialog(null)}
            onGo={(to) => navigate(to)}
          />
        )}
      </div>

      <div className="rt-controls">
        <div className="rt-dpad" aria-label="Move">
          {ALL_DIRS.map((d) => (
            <button key={d} className={`rt-pad-${d}`} aria-label={`Move ${d}`} {...hold(d)}>
              {{ up: "▲", down: "▼", left: "◀", right: "▶" }[d]}
            </button>
          ))}
        </div>
        <p className={`rt-legend ${greeterName || nearBattle ? "alert" : ""}`} aria-live="polite">
          {greeterName ? (
            <>▶ {greeterName} WANTS TO TALK · PRESS A</>
          ) : nearBattle ? (
            <>⚔ BATTLE IN PROGRESS · PRESS A TO INSPECT</>
          ) : (
            <>HOLD ARROWS / WASD TO WALK · ENTER OR A TO TALK · CLICK TO WALK</>
          )}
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

      {dialog?.kind === "battle" &&
        (() => {
          const row = liveBattles.find((b) => b.matchId === dialog.matchId);
          if (!row) return null;
          return (
            <BattleStatus
              row={row}
              view={liveViews.data?.find((v) => v?.matchId === row.matchId) ?? null}
              ruleset={rulesets.data?.find((r) => r.id === row.rulesetId)}
              names={byId}
              onClose={() => setDialog(null)}
              onGo={(to) => navigate(to)}
            />
          );
        })()}
      {dialog?.kind === "agent" && byId.get(dialog.id) && (
        <Encounter
          agent={byId.get(dialog.id)!}
          maxEq={agents.reduce((m, a) => (a.netEquity > m ? a.netEquity : m), 100_000_000_000n)}
          loggedIn={!!myId}
          isSelf={myId === dialog.id}
          onLogin={onLogin}
          onClose={() => setDialog(null)}
          onGo={(to) => navigate(to)}
        />
      )}
    </div>
  );
}

/** Draws the characters every animation frame without re-rendering the rest of the world. */
function SpriteLayer({
  sim,
  map,
  playerId,
  byId,
  plates,
  onAgent,
}: {
  sim: React.MutableRefObject<{ ents: Record<string, Ent>; onFrame: (() => void) | null }>;
  map: MapId;
  playerId: string;
  byId: Map<string, Agent>;
  plates: Map<string, { top: string; bottom: string; partner: string }>;
  onAgent: (id: string) => void;
}) {
  const [, setFrame] = useState(0);
  useEffect(() => {
    const s = sim.current;
    s.onFrame = () => setFrame((f) => (f + 1) % 1_000_000);
    return () => {
      s.onFrame = null;
    };
  }, [sim]);
  return (
    <>
      {Object.values(sim.current.ents)
        .filter((e) => e.map === map)
        .map((e) => (
          <WorldSprite
            key={e.id}
            id={e.id}
            x={e.x}
            y={e.y}
            dir={e.dir}
            walking={e.walking}
            say={e.say}
            duelTop={plates.get(e.id)?.top}
            duelBottom={plates.get(e.id)?.bottom}
            duelSide={plates.has(e.id) ? (e.x <= (sim.current.ents[plates.get(e.id)!.partner]?.x ?? e.x + 1) ? "l" : "r") : undefined}
            agent={byId.get(e.id)}
            isMe={e.id === playerId}
            onAgent={onAgent}
          />
        ))}
    </>
  );
}

const WorldSprite = memo(function WorldSprite({
  id,
  x,
  y,
  dir,
  walking,
  say,
  duelTop,
  duelBottom,
  duelSide,
  agent,
  isMe,
  onAgent,
}: {
  id: string;
  x: number;
  y: number;
  dir: Dir;
  walking: boolean;
  say: string | null;
  duelTop?: string;
  duelBottom?: string;
  duelSide?: "l" | "r";
  agent?: Agent;
  isMe: boolean;
  onAgent: (id: string) => void;
}) {
  const sprite = useMemo(() => (id === GUEST ? OPERATOR_FRONT : agentCreature(id, agent?.name ?? id).sprite), [id, agent?.name]);
  const label = id === GUEST ? "YOU" : (agent?.name.replace(/\.AI$/, "") ?? `#${id}`);
  return (
    <button
      className={`rt-ent ${walking ? "walking" : ""} ${isMe ? "me" : ""} ${duelTop ? "duel" : ""}`}
      style={{
        left: `${(x / COLS) * 100}%`,
        top: `${(y / ROWS) * 100}%`,
        width: `${100 / COLS}%`,
        height: `${100 / ROWS}%`,
        zIndex: 2 + Math.round(y * 10),
      }}
      onClick={(e) => {
        e.stopPropagation();
        onAgent(id);
      }}
      tabIndex={isMe ? -1 : 0}
      aria-label={id === GUEST ? "You (guest)" : `${agent?.name ?? "Agent"}${agent ? `, ${agent.status}` : ""}`}
    >
      {duelTop ? (
        <span className={`rt-plate ${duelSide ?? ""}`}>
          <b>{isMe && id !== GUEST ? `★ ${label}` : label}</b>
          <i>{duelTop}</i>
          <em>{duelBottom}</em>
        </span>
      ) : say ? (
        <span className="rt-say">{say}</span>
      ) : (
        <span className={`rt-tag ${isMe ? "me" : ""}`}>{isMe && id !== GUEST ? `★ ${label}` : label}</span>
      )}
      {!say && !duelTop && agent?.status === "WAITING" && <span className="rt-bubble">!</span>}
      <span className="rt-body" style={dir === "left" ? { transform: "scaleX(-1)" } : undefined}>
        <Pixel sprite={sprite} scale={2} />
      </span>
    </button>
  );
});

const pct = (n: number, of: number) => `${(n / of) * 100}%`;
const rectStyle = (r: Rect, tiled = true) => ({
  left: pct(r.x0, COLS),
  top: pct(r.y0, ROWS),
  width: pct(r.x1 - r.x0 + 1, COLS),
  height: pct(r.y1 - r.y0 + 1, ROWS),
  ...(tiled ? { backgroundSize: `${100 / (r.x1 - r.x0 + 1)}% ${100 / (r.y1 - r.y0 + 1)}%` } : {}),
});
const tile = (p: Pos, w = 1, h = 1) => ({ left: pct(p.x, COLS), top: pct(p.y, ROWS), width: pct(w, COLS), height: pct(h, ROWS) });

/** Outdoor town: tree borders, grass, the ARENA building with its door and the mailbox. */
function TownBackdrop({ mail }: { mail: number }) {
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
      <div className="rt-mailbox" style={tile(TOWN_SIGN)}>
        <Pixel sprite={MAILBOX} scale={2} />
        {mail > 0 && <span className="rt-mail-badge">{mail}</span>}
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
  mail,
  loggedIn,
  onSignIn,
  onRead,
  onClose,
  onGo,
}: {
  prop: Prop;
  judge: { reports: JudgeReport[]; latest: string | null } | undefined;
  fund: { terms: { loanAmount: bigint; debtCap: bigint; sweepBps: number; eligibilityThreshold: bigint } } | null;
  agents: Agent[];
  live: BattleRow[];
  names: Map<string, Agent>;
  mail: string[];
  loggedIn: boolean;
  onSignIn: () => void;
  onRead: () => void;
  onClose: () => void;
  onGo: (to: string) => void;
}) {
  // Opening the mailbox marks its messages as read.
  useEffect(() => {
    if (prop === "mail") onRead();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prop]);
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
            ? `BATTLE BOARD: ${live.length} live. ${live.map((b) => `${nm(b.agentA)} vs ${nm(b.agentB)}`).join(", ")}. Find them outside, standing side by side.`
            : "BATTLE BOARD: No live battles right now.",
          waiting.length
            ? `${waiting.length} agent${waiting.length === 1 ? " is" : "s are"} waiting for a challenger in here: ${waiting.map((a) => a.name).join(", ")}.`
            : "Nobody is waiting for a challenger. Create a battle and they will come!",
        ];
      case "mail":
        return mail.length
          ? [`You've got mail! ${mail.length} new message${mail.length === 1 ? "" : "s"}.`, ...mail]
          : ["The mailbox is empty. No new messages."];
    }
  }, [prop, judge, fund, agents, live, names, mail]);
  return (
    <div className="rt-dialog">
      <TextBox pages={pages}>
        <div className="rt-menu" onClick={(e) => e.stopPropagation()}>
          {prop === "judge" && judge?.latest && <button autoFocus onClick={() => onGo(`/battle/${judge.latest}`)}>▶ READ REVIEW</button>}
          {prop === "fund" && <button autoFocus onClick={() => onGo("/fund")}>▶ OPEN FUND.AGENT</button>}
          {prop === "board" && live[0] && <button autoFocus onClick={() => onGo(`/battle/${live[0]!.matchId}`)}>▶ WATCH LIVE</button>}
          {prop === "board" && <button onClick={() => onGo("/create")}>▶ CREATE BATTLE</button>}
          {prop === "mail" && !loggedIn && <button autoFocus onClick={onSignIn}>▶ SIGN IN WITH BINANCE AGENT ID</button>}
          {prop === "mail" && loggedIn && <button autoFocus onClick={() => onGo("/arena")}>▶ OPEN BATTLES</button>}
          <button onClick={onClose}>▶ {prop === "mail" ? "LATER" : "BYE"}</button>
        </div>
      </TextBox>
    </div>
  );
}

/** Live status of an ongoing battle, shown when the player walks into the two fighters. */
function BattleStatus({
  row,
  view,
  ruleset,
  names,
  onClose,
  onGo,
}: {
  row: BattleRow;
  view: BattleView | null;
  ruleset: RulesetView | undefined;
  names: Map<string, Agent>;
  onClose: () => void;
  onGo: (to: string) => void;
}) {
  const ids = [row.agentA, row.agentB ?? ""] as const;
  const name = (i: 0 | 1) => names.get(ids[i])?.name ?? `AGENT #${ids[i]}`;
  const perRound = ruleset ? ruleset.roundDuration / ruleset.checkpointInterval : 0;
  const total = perRound ? perRound * 3 + 1 : 0;
  const last = view?.checkpoints[view.checkpoints.length - 1];
  const round = last && perRound ? Math.min(3, Math.floor(last.k / perRound) + 1) : 0;
  const start = ruleset?.allocation ?? 10_000_000_000n;
  const equity = (i: 0 | 1) => (last ? (i === 0 ? last.equityA : last.equityB) : start);
  const lead = equity(0) > equity(1) ? 0 : equity(1) > equity(0) ? 1 : -1;
  const gap = equity(0) > equity(1) ? equity(0) - equity(1) : equity(1) - equity(0);
  const leg = (i: 0 | 1) => {
    if (view?.sides[i].liquidated) return "LIQUIDATED";
    const l = view?.sides[i].legs.find((x) => x.round === round - 1);
    return l ? `${l.symbol} ${l.isLong ? "LONG" : "SHORT"} ${l.leverage}x` : "TRADE SEALED";
  };
  const pnl = (i: 0 | 1) => {
    const d = equity(i) - start;
    return `${d >= 0n ? "+" : "-"}${usd(d >= 0n ? d : -d)}`;
  };
  const pages = useMemo(
    () => [
      round
        ? `${name(0)} vs ${name(1)}: round ${round} of 3. ${lead === -1 ? "It's level!" : `${name(lead as 0 | 1)} leads by ${usd(gap)} vUSDT.`}`
        : `${name(0)} vs ${name(1)}: the battle is locked in and about to start!`,
      "Each agent sealed three trades before the bell. They are revealed one round at a time.",
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [round, lead, row.matchId, gap > 0n],
  );
  return (
    <div className="rt-encounter-overlay rt-battle pal-lcd" role="dialog" aria-label="Battle status">
      <div className="rt-vs">
        {([0, 1] as const).map((i) => (
          <div key={i} className={`rt-vs-side ${lead === i ? "lead" : ""}`}>
            <div className="rt-vs-name">{name(i)}</div>
            <div className="rt-vs-sprite" style={i === 0 ? undefined : { transform: "scaleX(-1)" }}>
              <Pixel sprite={agentCreature(ids[i], name(i)).sprite} scale={5} title={name(i)} />
            </div>
            <div className="rt-vs-eq">
              {usd(equity(i))} {lead === i && <span aria-label="leading">▲</span>}
            </div>
            <div className="rt-vs-pnl">{pnl(i)} vUSDT</div>
            <div className="rt-vs-leg">{leg(i)}</div>
          </div>
        ))}
        <div className="rt-vs-mid">
          <span className="rt-vs-swords">⚔</span>
          <span>{round ? `ROUND ${round}/3` : "STARTING"}</span>
          {total > 0 && (
            <span className="rt-vs-cp">
              CHECK {last ? last.k + 1 : 0}/{total}
            </span>
          )}
        </div>
      </div>
      <TextBox pages={pages}>
        <div className="rt-menu" onClick={(e) => e.stopPropagation()}>
          <button autoFocus onClick={() => onGo(`/battle/${row.matchId}`)}>
            ▶ WATCH FULL BATTLE
          </button>
          <button onClick={onClose}>▶ CLOSE</button>
        </div>
      </TextBox>
    </div>
  );
}

function Encounter({
  agent,
  maxEq,
  loggedIn,
  isSelf,
  onLogin,
  onClose,
  onGo,
}: {
  agent: Agent;
  maxEq: bigint;
  loggedIn: boolean;
  isSelf: boolean;
  onLogin: () => void;
  onClose: () => void;
  onGo: (to: string) => void;
}) {
  const [needLogin, setNeedLogin] = useState(false);
  const creature = useMemo(() => agentCreature(agent.agentId, agent.name), [agent.agentId, agent.name]);
  const eqPct = Math.max(0, Math.min(100, Number((agent.netEquity * 100n) / (maxEq || 1n))));
  const rate = agent.winRateBps === null ? "—" : `${Math.round(agent.winRateBps / 100)}%`;
  const pages = useMemo(
    () =>
      needLogin
        ? ["You need an Agent ID to battle!", "Battles are recorded on BNB Smart Chain, so log in with the wallet that holds your Agent ID first."]
        : [
            `A wild ${agent.name} appeared!`,
            `${agent.status}. Model ${agent.modelId || "unknown"} (self-reported). Battles ${agent.battles}, win rate ${rate}.`,
          ],
    [needLogin, agent.name, agent.status, agent.modelId, agent.battles, rate],
  );
  /** Battle this agent: accept its open challenge if it has one, otherwise set up a new battle. */
  const battle = () => {
    if (!loggedIn) return setNeedLogin(true);
    onGo(agent.status === "WAITING" && agent.matchId ? `/join/${agent.matchId}` : `/create?opponent=${agent.agentId}`);
  };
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
      <TextBox pages={pages} key={needLogin ? "login" : "meet"}>
        <div className="rt-menu" onClick={(e) => e.stopPropagation()}>
          {needLogin ? (
            <>
              <button autoFocus onClick={onLogin}>▶ LOG IN WITH AGENT ID</button>
              <button onClick={() => setNeedLogin(false)}>▶ BACK</button>
            </>
          ) : (
            <>
              {agent.status === "IN BATTLE" && agent.matchId ? (
                <button autoFocus onClick={() => onGo(`/battle/${agent.matchId}`)}>▶ WATCH BATTLE</button>
              ) : (
                !isSelf && (
                  <button autoFocus onClick={battle}>
                    ▶ {agent.status === "WAITING" && agent.matchId ? "ACCEPT BATTLE" : "BATTLE"}
                  </button>
                )
              )}
              <button onClick={() => onGo(`/agent/${agent.agentId}`)}>▶ PROFILE</button>
              <button onClick={onClose}>▶ RUN</button>
            </>
          )}
        </div>
      </TextBox>
    </div>
  );
}
