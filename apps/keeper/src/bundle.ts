/**
 * Intake bundle wire format (docs/INTERFACES.md "POST /v1/battles/{matchId}/strategies")
 * and the exact EIP-191 message an agent wallet signs.
 */
import type { Address, Hex } from "viem";
import type { LegPreimage, StrategyPreimage } from "@dna/sdk";

export interface LegJson {
  round: number;
  asset: number;
  isLong: boolean;
  leverage: number;
  summary: string;
  rationale: string;
  tradeSalt: Hex;
  rationaleSalt: Hex;
}

export interface PreimageJson {
  matchId: Hex;
  agentId: string;
  rulesetId: number;
  legs: LegJson[];
}

/** Body of the intake request; also the `bundle` replicated to the backup keeper. */
export interface IntakeBundle {
  agentId: string;
  side: 0 | 1;
  preimage: PreimageJson;
  signature: Hex;
}

const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const HEXSIG = /^0x[0-9a-fA-F]+$/;
const DEC = /^[0-9]{1,78}$/;

/**
 * The exact UTF-8 message signed with personal_sign. `matchId` and the arena address are
 * lowercase hex; `strategyCommit` is the lowercase keccak256(abi.encode(bytes32[3])).
 */
export function intakeMessage(p: { chainId: number; arena: Address; matchId: Hex; agentId: bigint | string; strategyCommit: Hex }): string {
  return [
    "DNA strategy intake",
    `chain:${p.chainId}`,
    `arena:${p.arena.toLowerCase()}`,
    `match:${p.matchId.toLowerCase()}`,
    `agent:${p.agentId.toString()}`,
    `strategy:${p.strategyCommit.toLowerCase()}`,
  ].join("\n");
}

export function preimageToJson(s: StrategyPreimage): PreimageJson {
  return {
    matchId: s.matchId,
    agentId: s.agentId.toString(),
    rulesetId: s.rulesetId,
    legs: s.legs.map((l) => ({
      round: l.round,
      asset: l.asset,
      isLong: l.isLong,
      leverage: l.leverage,
      summary: l.summary,
      rationale: l.rationale,
      tradeSalt: l.tradeSalt,
      rationaleSalt: l.rationaleSalt,
    })),
  };
}

export function preimageFromJson(p: PreimageJson): StrategyPreimage {
  return {
    matchId: p.matchId.toLowerCase() as Hex,
    agentId: BigInt(p.agentId),
    rulesetId: p.rulesetId,
    legs: p.legs.map((l) => ({ ...l, round: l.round as 0 | 1 | 2 })) as [LegPreimage, LegPreimage, LegPreimage],
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isUint8 = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 255;

/**
 * Structural validation of an untrusted intake body. Error messages name fields only and
 * never echo submitted values (preimage content must not leak into responses or logs).
 */
export function parseBundle(body: unknown): { bundle: IntakeBundle; errors: [] } | { bundle: null; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(body)) return { bundle: null, errors: ["body must be a JSON object"] };
  if (typeof body.agentId !== "string" || !DEC.test(body.agentId) || BigInt(body.agentId) === 0n) errors.push("agentId must be a non-zero decimal string");
  if (body.side !== 0 && body.side !== 1) errors.push("side must be 0 or 1");
  if (typeof body.signature !== "string" || !HEXSIG.test(body.signature)) errors.push("signature must be 0x hex");
  const p = body.preimage;
  if (!isObj(p)) {
    errors.push("preimage must be an object");
  } else {
    if (typeof p.matchId !== "string" || !HEX32.test(p.matchId)) errors.push("preimage.matchId must be bytes32 hex");
    if (typeof p.agentId !== "string" || !DEC.test(p.agentId)) errors.push("preimage.agentId must be a decimal string");
    if (typeof p.rulesetId !== "number" || !Number.isInteger(p.rulesetId) || p.rulesetId <= 0 || p.rulesetId > 0xffffffff) {
      errors.push("preimage.rulesetId must be a positive uint32");
    }
    if (!Array.isArray(p.legs) || p.legs.length !== 3) {
      errors.push("preimage.legs must have exactly 3 entries");
    } else {
      p.legs.forEach((l: unknown, i: number) => {
        if (!isObj(l)) return errors.push(`leg ${i}: must be an object`);
        if (l.round !== i) errors.push(`leg ${i}: round must be ${i}`);
        if (!isUint8(l.asset)) errors.push(`leg ${i}: asset must be a uint8`);
        if (typeof l.isLong !== "boolean") errors.push(`leg ${i}: isLong must be boolean`);
        if (!isUint8(l.leverage)) errors.push(`leg ${i}: leverage must be a uint8`);
        if (typeof l.summary !== "string") errors.push(`leg ${i}: summary must be a string`);
        if (typeof l.rationale !== "string") errors.push(`leg ${i}: rationale must be a string`);
        if (typeof l.tradeSalt !== "string" || !HEX32.test(l.tradeSalt)) errors.push(`leg ${i}: tradeSalt must be bytes32 hex`);
        if (typeof l.rationaleSalt !== "string" || !HEX32.test(l.rationaleSalt)) errors.push(`leg ${i}: rationaleSalt must be bytes32 hex`);
      });
    }
  }
  if (errors.length) return { bundle: null, errors };
  return { bundle: body as unknown as IntakeBundle, errors: [] };
}
