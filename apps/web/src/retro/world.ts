/** Tile map, collision and path-finding for the walkable arena. */

export const COLS = 20;
export const ROWS = 14;

export type Dir = "up" | "down" | "left" | "right";
export interface Pos {
  x: number;
  y: number;
}

export const DIRS: Record<Dir, Pos> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

/** Desks the player can talk to, by the floor tiles directly in front of them. */
export const DESKS = {
  judge: { x0: 2, x1: 5, y: 3, label: "JUDGE.AI" },
  fund: { x0: 14, x1: 17, y: 3, label: "FUND.AGENT" },
} as const;
export type DeskId = keyof typeof DESKS;

/** Battle ring: only agents currently in a battle stand inside it. */
export const RING = { x0: 7, x1: 12, y0: 8, y1: 12 };
/** Fixed face-off spots inside the ring (pairs). */
export const RING_SLOTS: [Pos, Pos][] = [
  [{ x: 8, y: 9 }, { x: 11, y: 9 }],
  [{ x: 8, y: 11 }, { x: 11, y: 11 }],
];

const DECOR: Pos[] = [
  { x: 0, y: 13 },
  { x: 19, y: 13 },
  { x: 0, y: 4 },
  { x: 19, y: 4 },
];

export function inRing(p: Pos) {
  return p.x >= RING.x0 && p.x <= RING.x1 && p.y >= RING.y0 && p.y <= RING.y1;
}

/** Static walls, desks and decor. */
export function isWall(p: Pos): boolean {
  if (p.x < 0 || p.y < 0 || p.x >= COLS || p.y >= ROWS) return true;
  if (p.y <= 2) return true;
  for (const d of Object.values(DESKS)) if (p.y === d.y && p.x >= d.x0 && p.x <= d.x1) return true;
  return DECOR.some((d) => d.x === p.x && d.y === p.y);
}

export function deskAt(p: Pos): DeskId | null {
  for (const [id, d] of Object.entries(DESKS)) if (p.y === d.y && p.x >= d.x0 && p.x <= d.x1) return id as DeskId;
  return null;
}

export const key = (p: Pos) => `${p.x},${p.y}`;
export const step = (p: Pos, d: Dir): Pos => ({ x: p.x + DIRS[d].x, y: p.y + DIRS[d].y });

export function dirTo(from: Pos, to: Pos): Dir {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? "right" : "left";
  return dy >= 0 ? "down" : "up";
}

/** Breadth-first path from `from` to `to` (exclusive of start). Returns [] if unreachable. */
export function findPath(from: Pos, to: Pos, blocked: (p: Pos) => boolean, maxNodes = 600): Pos[] {
  if (from.x === to.x && from.y === to.y) return [];
  const prev = new Map<string, string>();
  const seen = new Set([key(from)]);
  const queue: Pos[] = [from];
  while (queue.length && seen.size < maxNodes) {
    const cur = queue.shift()!;
    for (const d of Object.keys(DIRS) as Dir[]) {
      const n = step(cur, d);
      const k = key(n);
      if (seen.has(k)) continue;
      const isGoal = n.x === to.x && n.y === to.y;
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

/** Deterministic starting tile for an agent, so the room looks the same between visits. */
export function spawnFor(id: string, taken: Set<string>): Pos {
  let h = 2166136261;
  for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  for (let i = 0; i < 400; i++) {
    h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0;
    const p = { x: 1 + (h % (COLS - 2)), y: 5 + ((h >>> 8) % (ROWS - 6)) };
    if (!isWall(p) && !inRing(p) && !taken.has(key(p))) return p;
  }
  return { x: 1, y: 6 };
}
