/** Tile maps (outdoor town + arena interior), collision, doors and path-finding. */

export const COLS = 20;
export const ROWS = 14;

export type Dir = "up" | "down" | "left" | "right";
export type MapId = "town" | "arena";
export interface Pos {
  x: number;
  y: number;
}
export interface Rect {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

export const DIRS: Record<Dir, Pos> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

export const inRect = (p: Pos, r: Rect) => p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;
export const key = (p: Pos) => `${p.x},${p.y}`;
export const same = (a: Pos, b: Pos) => a.x === b.x && a.y === b.y;
export const step = (p: Pos, d: Dir): Pos => ({ x: p.x + DIRS[d].x, y: p.y + DIRS[d].y });

export interface Door {
  at: Pos;
  to: MapId;
  spawn: Pos;
  dir: Dir;
}

export type Prop = "judge" | "fund" | "board" | "sign";

export interface MapDef {
  id: MapId;
  name: string;
  /** Static obstacles (trees, buildings, walls, desks). Doors are never blocked. */
  solid: (p: Pos) => boolean;
  doors: Door[];
  /** Talkable props, keyed by the tile you face to talk to them. */
  propAt: (p: Pos) => Prop | null;
  /** Battle field: only battling agents stand inside. */
  field?: Rect;
  fieldSlots?: [Pos, Pos][];
  /** Where the player appears when arriving fresh. */
  start: Pos;
  /** Tiles where wandering agents may spawn. */
  spawnArea: Rect;
}

// ------------------------------------------------------------------ town (outdoors)

export const TOWN_TREES: Rect[] = [
  { x0: 0, x1: 19, y0: 0, y1: 0 },
  { x0: 0, x1: 19, y0: 13, y1: 13 },
  { x0: 0, x1: 0, y0: 0, y1: 13 },
  { x0: 19, x1: 19, y0: 0, y1: 13 },
  { x0: 1, x1: 6, y0: 1, y1: 2 },
];
export const TOWN_BUILDING: Rect = { x0: 12, x1: 18, y0: 1, y1: 5 };
export const TOWN_DOOR: Pos = { x: 15, y: 5 };
export const TOWN_SIGN: Pos = { x: 11, y: 6 };
export const TOWN_FIELD: Rect = { x0: 2, x1: 9, y0: 8, y1: 11 };
export const TOWN_GRASS: Rect[] = [
  { x0: 1, x1: 6, y0: 3, y1: 4 },
  { x0: 13, x1: 18, y0: 10, y1: 12 },
];

export const TOWN: MapDef = {
  id: "town",
  name: "DNA TOWN",
  solid: (p) => {
    if (p.x < 0 || p.y < 0 || p.x >= COLS || p.y >= ROWS) return true;
    if (same(p, TOWN_DOOR)) return false;
    if (TOWN_TREES.some((r) => inRect(p, r))) return true;
    if (inRect(p, TOWN_BUILDING)) return true;
    return same(p, TOWN_SIGN);
  },
  doors: [{ at: TOWN_DOOR, to: "arena", spawn: { x: 10, y: 12 }, dir: "up" }],
  propAt: (p) => (same(p, TOWN_SIGN) ? "sign" : null),
  field: TOWN_FIELD,
  fieldSlots: [
    [{ x: 3, y: 9 }, { x: 6, y: 9 }],
    [{ x: 3, y: 11 }, { x: 6, y: 11 }],
    [{ x: 7, y: 9 }, { x: 9, y: 9 }],
  ],
  start: { x: 15, y: 7 },
  spawnArea: { x0: 1, x1: 18, y0: 3, y1: 12 },
};

// ------------------------------------------------------------------ arena (indoors)

export const DESKS = {
  judge: { x0: 2, x1: 5, y: 3 },
  fund: { x0: 14, x1: 17, y: 3 },
} as const;
export const ARENA_BOARD: Rect = { x0: 8, x1: 11, y0: 2, y1: 2 };
export const ARENA_EXIT: Pos[] = [
  { x: 9, y: 13 },
  { x: 10, y: 13 },
];
export const ARENA_PLANTS: Pos[] = [
  { x: 0, y: 12 },
  { x: 19, y: 12 },
  { x: 0, y: 4 },
  { x: 19, y: 4 },
];

export const ARENA: MapDef = {
  id: "arena",
  name: "ARENA",
  solid: (p) => {
    if (p.x < 0 || p.y < 0 || p.x >= COLS || p.y >= ROWS) return true;
    if (ARENA_EXIT.some((e) => same(e, p))) return false;
    if (p.y <= 2 || p.y === 13) return true;
    for (const d of Object.values(DESKS)) if (p.y === d.y && p.x >= d.x0 && p.x <= d.x1) return true;
    return ARENA_PLANTS.some((d) => same(d, p));
  },
  doors: ARENA_EXIT.map((at) => ({ at, to: "town" as MapId, spawn: { x: 15, y: 6 }, dir: "down" as Dir })),
  propAt: (p) => {
    if (inRect(p, ARENA_BOARD)) return "board";
    for (const [id, d] of Object.entries(DESKS)) if (p.y === d.y && p.x >= d.x0 && p.x <= d.x1) return id as Prop;
    return null;
  },
  start: { x: 10, y: 11 },
  spawnArea: { x0: 1, x1: 18, y0: 5, y1: 11 },
};

export const MAPS: Record<MapId, MapDef> = { town: TOWN, arena: ARENA };

export const doorAt = (m: MapDef, p: Pos) => m.doors.find((d) => same(d.at, p)) ?? null;
export const inField = (m: MapDef, p: Pos) => !!m.field && inRect(p, m.field);

export function dirTo(from: Pos, to: Pos): Dir {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? "right" : "left";
  return dy >= 0 ? "down" : "up";
}

/** Breadth-first path from `from` to `to` (exclusive of start). Returns [] if unreachable. */
export function findPath(from: Pos, to: Pos, blocked: (p: Pos) => boolean, maxNodes = 800): Pos[] {
  if (same(from, to)) return [];
  const prev = new Map<string, string>();
  const seen = new Set([key(from)]);
  const queue: Pos[] = [from];
  while (queue.length && seen.size < maxNodes) {
    const cur = queue.shift()!;
    for (const d of Object.keys(DIRS) as Dir[]) {
      const n = step(cur, d);
      const k = key(n);
      if (seen.has(k)) continue;
      const isGoal = same(n, to);
      if (!isGoal && blocked(n)) continue;
      seen.add(k);
      prev.set(k, key(cur));
      if (isGoal) {
        const path: Pos[] = [];
        let c: string | undefined = k;
        while (c && c !== key(from)) {
          const [x, y] = c.split(",").map(Number);
          path.unshift({ x: x!, y: y! });
          c = prev.get(c);
        }
        return path;
      }
      queue.push(n);
    }
  }
  return [];
}

/** Deterministic starting tile for an agent on a map, so the scene looks the same between visits. */
export function spawnFor(m: MapDef, id: string, taken: Set<string>): Pos {
  let h = 2166136261;
  for (const c of id + m.id) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  const a = m.spawnArea;
  for (let i = 0; i < 500; i++) {
    h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0;
    const p = { x: a.x0 + (h % (a.x1 - a.x0 + 1)), y: a.y0 + ((h >>> 8) % (a.y1 - a.y0 + 1)) };
    const nearDoor = m.doors.some((d) => Math.abs(d.at.x - p.x) + Math.abs(d.at.y - p.y) <= 2);
    if (!m.solid(p) && !nearDoor && !inField(m, p) && !taken.has(key(p))) return p;
  }
  return m.start;
}
