/**
 * Original pixel sprites for the retro landing. Each sprite is a list of equal-width rows.
 * Cell codes: "." transparent, "0" lightest, "1" light, "2" mid, "3" darkest.
 * Shades map to CSS variables (--px0..--px3), so one sprite renders in any palette.
 */

export type Sprite = string[];

/** The guide: a field researcher holding a glowing helix capsule. */
export const GUIDE: Sprite = [
  "......33333.........",
  "....33222223........",
  "...3222222223.......",
  "..32233222223.......",
  "..3231111132233.....",
  "..3311111111323.....",
  "...31331133113......",
  "...31301130113......",
  "...31331133113......",
  "...31111111113......",
  "....3111331113......",
  ".....31111113.......",
  "....3331111333......",
  "...310033330013.....",
  "..31000323230003....",
  "..30000322230000 3..",
  ".300003322330000 3..",
  ".300033111133000 3..",
  ".30003111111330003..",
  ".300031121211300003.",
  ".300031112111300003.",
  ".300003111113000003.",
  ".330000333330000033.",
  "..3000003230000003..",
  "..3000003230000003..",
  "..3000003230000003..",
  "..3000003230000003..",
  "...30000323000003...",
  "...33333323333333...",
  "....3222232222223...",
  "....3222232222223...",
  "....3223.....3223...",
  "...33333.....33333..",
  "..3222223...3222223.",
  "..3333333...3333333.",
].map((r) => r.replace(/ /g, "."));

/** The player seen from behind: cap, hair, jacket and a keeper backpack. */
export const OPERATOR_BACK: Sprite = [
  "........33333333........",
  "......332222222233......",
  ".....32222222222223.....",
  "....3222222222222223....",
  "....3222222222222223....",
  "...333333333333333333...",
  "....3333333333333333....",
  "....3332333333332333....",
  ".....33333333333333.....",
  "......333111111333......",
  "...333311111111113333...",
  "..31111333333333311113..",
  ".3111113222222223111113.",
  ".3111113200000023111113.",
  ".3111113203333023111113.",
  ".3111113200000023111113.",
  ".3111113222222223111113.",
  ".3111111333333331111113.",
  "311111111111111111111113",
  "311111111111111111111113",
  "322222222222222222222223",
];

/** Guest operator, top-down front view (16x16) for walking around the arena. */
export const OPERATOR_FRONT: Sprite = [
  ".....333333.....",
  "...3322222233...",
  "..322222222223..",
  ".33333333333333.",
  "..311111111113..",
  "..313111111313..",
  "..311111111113..",
  "...3111331113...",
  "....33111133....",
  "..333222222333..",
  ".32222322322223.",
  "3122223223222213",
  "3112222332222113",
  ".33222222222233.",
  "..322233332223..",
  "..33333..33333..",
];

/** Judge.ai clerk behind the counter: visor bot with a balance emblem. */
export const JUDGE_NPC: Sprite = [
  ".....33333333.....",
  "....3222222223....",
  "...322222222223...",
  "...323333333323...",
  "...3230.0.0.023...",
  "...323333333323...",
  "...322222222223...",
  "....3222332223....",
  ".....33333333.....",
  "...333111111333...",
  "..31111113111113..",
  ".3111113333311113.",
  ".3111131131131113.",
  ".3111311131113111 3",
  ".3113333131333311 3",
  ".3111111131111111 3",
  ".3111111333111111 3",
].map((r) => r.replace(/ /g, ".").padEnd(19, ".").slice(0, 19));

/** Fund.agent clerk: banker with a visor cap and a coin. */
export const FUND_NPC: Sprite = [
  "....3333333333.....",
  "...322222222223....",
  "..33333333333333...",
  "....3111111113.....",
  "....3131111313.....",
  "....3111111113.....",
  "....3113333113.....",
  ".....31111113......",
  "...333111111333....",
  "..3222233332222 3..",
  ".32222223322222 3..",
  ".3222223000032223..",
  ".3222230333303223..",
  ".3222230300303223..",
  ".3222230333303223..",
  ".3222223000032223..",
  ".3222222333322223..",
].map((r) => r.replace(/ /g, ".").padEnd(19, ".").slice(0, 19));

/** Town mailbox (original): red box on a post with a raised flag. */
export const MAILBOX: Sprite = [
  "..........333...",
  "..........3223..",
  "..........333...",
  "..........3.....",
  "..33333333333...",
  ".3112222222223..",
  "31122222223223..",
  "31122222233223..",
  "31122222223223..",
  "31122222222223..",
  ".3333333333333..",
  "......33........",
  "......33........",
  "......33........",
  "......33........",
  ".....3333.......",
];

/** Small DNA helix glyph for logos and capsules. */
export const HELIX: Sprite = [
  "3.....3",
  ".3...3.",
  "..323..",
  "...3...",
  "..323..",
  ".3...3.",
  "3.....3",
  ".3...3.",
  "..323..",
  "...3...",
];

// ------------------------------------------------------------------ procedural agents

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Creature {
  sprite: Sprite;
  /** Short species label derived from the same seed, e.g. "SPARK-type". */
  type: string;
}

const TYPES = ["MOMENTUM", "MEAN-REV", "VOLATILE", "STEADY", "CONTRARIAN", "ARBITER", "SCALPER", "MACRO"];

/**
 * A unique, symmetric pixel creature for an agent. Deterministic: the same agent id and
 * name always produce the same creature, so it doubles as the agent's visual identity.
 */
export function agentCreature(agentId: string, name: string, size = 16): Creature {
  const rnd = mulberry32(fnv1a(`dna:${agentId}:${name.toLowerCase()}`));
  const half = size / 2;
  const body: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  // Body: denser toward the centre and lower half, mirrored left/right.
  for (let y = 2; y < size - 1; y++) {
    for (let x = 1; x < half; x++) {
      const dx = (half - x) / half; // 0 at centre
      const dy = Math.abs(y - size * 0.58) / (size * 0.5);
      const p = 1.15 - dx * 0.55 - dy * 0.85;
      if (rnd() < p) {
        body[y]![x] = true;
        body[y]![size - 1 - x] = true;
      }
    }
  }
  // Guarantee a solid core so every creature reads as one shape.
  for (let y = Math.floor(size * 0.3); y < Math.floor(size * 0.9); y++) {
    for (let x = half - 3; x < half + 3; x++) body[y]![x] = true;
  }
  // Features: horns/antennae, feet.
  if (rnd() < 0.6) {
    const ax = 2 + Math.floor(rnd() * (half - 3));
    for (let y = 0; y < 3; y++) {
      body[y]![ax] = true;
      body[y]![size - 1 - ax] = true;
    }
  }
  const footX = 2 + Math.floor(rnd() * (half - 3));
  body[size - 1]![footX] = true;
  body[size - 1]![size - 1 - footX] = true;

  const grid: string[][] = Array.from({ length: size }, () => Array(size).fill("."));
  const shadeA = rnd() < 0.5 ? "1" : "0";
  const shadeB = shadeA === "1" ? "2" : "1";
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < half; x++) {
      if (!body[y]![x]) continue;
      const c = y > size * 0.7 ? shadeB : rnd() < 0.18 ? shadeB : shadeA;
      grid[y]![x] = c;
      grid[y]![size - 1 - x] = c;
    }
  }
  // Outline: empty cells touching the body become darkest.
  const out = grid.map((r) => [...r]);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (body[y]![x]) {
        const edge = [[0, 1], [1, 0], [0, -1], [-1, 0]].some(([dx, dy]) => {
          const nx = x + dx!;
          const ny = y + dy!;
          return nx < 0 || ny < 0 || nx >= size || ny >= size || !body[ny]![nx];
        });
        if (edge) out[y]![x] = "3";
      }
    }
  }
  // Eyes: symmetric, on the upper body.
  const eyeY = Math.floor(size * (0.38 + rnd() * 0.12));
  const eyeX = 2 + Math.floor(rnd() * (half - 4));
  const big = rnd() < 0.5;
  for (const x of [half - 1 - eyeX + 1, half + eyeX - 1]) {
    out[eyeY]![x] = "3";
    if (big) out[eyeY - 1]![x] = "3";
    const hx = x < half ? x - 1 : x + 1;
    if (hx >= 0 && hx < size && body[eyeY]![hx]) out[eyeY]![hx] = "0";
  }
  // Mouth.
  const my = Math.min(size - 3, eyeY + 2 + Math.floor(rnd() * 2));
  const mw = 1 + Math.floor(rnd() * 2);
  for (let x = half - mw; x < half + mw; x++) if (body[my]![x]) out[my]![x] = "3";

  return { sprite: out.map((r) => r.join("")), type: TYPES[Math.floor(rnd() * TYPES.length)]! };
}
