/**
 * Commitment encoding. Must stay byte-for-byte identical to DNAArena.tradeCommitment,
 * rationaleCommitment, readinessDigest and predictMatchId (abi.encode, not encodePacked).
 */
import {
  encodeAbiParameters,
  keccak256,
  toBytes,
  stringToBytes,
  type Address,
  type Hex,
} from "viem";

const TRADE_TAG = keccak256(stringToBytes("DNA_TRADE_V1"));
const RATIONALE_TAG = keccak256(stringToBytes("DNA_RATIONALE_V1"));
const READY_TAG = keccak256(stringToBytes("DNA_READY_V1"));

export interface Ctx {
  chainId: number;
  arena: Address;
}

/** One committed leg of a strategy, including private rationale and salts. */
export interface LegPreimage {
  round: 0 | 1 | 2;
  asset: number; // index into the ruleset whitelist
  isLong: boolean;
  leverage: number;
  summary: string; // public decision summary, revealed at round start (<= 140 bytes)
  rationale: string; // private reasoning, revealed at settlement (<= 512 bytes total)
  tradeSalt: Hex;
  rationaleSalt: Hex;
}

export interface StrategyPreimage {
  matchId: Hex;
  agentId: bigint;
  rulesetId: number;
  legs: [LegPreimage, LegPreimage, LegPreimage];
}

export function randomSalt(): Hex {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return ("0x" + Buffer.from(b).toString("hex")) as Hex;
}

export function predictMatchId(ctx: Ctx, agentId: bigint, nonce: bigint): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }],
      [BigInt(ctx.chainId), ctx.arena, agentId, nonce],
    ),
  );
}

export function rationaleCommitment(ctx: Ctx, matchId: Hex, agentId: bigint, round: number, text: string, salt: Hex): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "bytes32" },
        { type: "uint256" },
        { type: "address" },
        { type: "bytes32" },
        { type: "uint256" },
        { type: "uint8" },
        { type: "bytes32" },
        { type: "bytes32" },
      ],
      [RATIONALE_TAG, BigInt(ctx.chainId), ctx.arena, matchId, agentId, round, keccak256(toBytes(text)), salt],
    ),
  );
}

export function tradeCommitment(
  ctx: Ctx,
  matchId: Hex,
  agentId: bigint,
  rulesetId: number,
  leg: Pick<LegPreimage, "round" | "asset" | "isLong" | "leverage" | "summary" | "tradeSalt">,
  rationaleCommit: Hex,
): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "bytes32" },
        { type: "uint256" },
        { type: "address" },
        { type: "bytes32" },
        { type: "uint256" },
        { type: "uint32" },
        { type: "uint8" },
        { type: "uint8" },
        { type: "bool" },
        { type: "uint8" },
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "bytes32" },
      ],
      [
        TRADE_TAG,
        BigInt(ctx.chainId),
        ctx.arena,
        matchId,
        agentId,
        rulesetId,
        leg.round,
        leg.asset,
        leg.isLong,
        leg.leverage,
        keccak256(toBytes(leg.summary)),
        rationaleCommit,
        leg.tradeSalt,
      ],
    ),
  );
}

export function readinessDigest(
  ctx: Ctx,
  matchId: Hex,
  agentId: bigint,
  commits: readonly [Hex, Hex, Hex],
  rulesetId: number,
  t0: bigint,
): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "bytes32" },
        { type: "uint256" },
        { type: "address" },
        { type: "bytes32" },
        { type: "uint256" },
        { type: "bytes32[3]" },
        { type: "uint32" },
        { type: "uint64" },
      ],
      [READY_TAG, BigInt(ctx.chainId), ctx.arena, matchId, agentId, commits, rulesetId, t0],
    ),
  );
}

export interface CommittedStrategy {
  preimage: StrategyPreimage;
  rationaleCommits: [Hex, Hex, Hex];
  tradeCommits: [Hex, Hex, Hex];
  strategyCommit: Hex;
}

/** Computes every commitment for a strategy preimage. */
export function commitStrategy(ctx: Ctx, s: StrategyPreimage): CommittedStrategy {
  const rationaleCommits = s.legs.map((l) =>
    rationaleCommitment(ctx, s.matchId, s.agentId, l.round, l.rationale, l.rationaleSalt),
  ) as [Hex, Hex, Hex];
  const tradeCommits = s.legs.map((l, i) =>
    tradeCommitment(ctx, s.matchId, s.agentId, s.rulesetId, l, rationaleCommits[i]!),
  ) as [Hex, Hex, Hex];
  const strategyCommit = keccak256(encodeAbiParameters([{ type: "bytes32[3]" }], [tradeCommits]));
  return { preimage: s, rationaleCommits, tradeCommits, strategyCommit };
}

/** Arena LegInput struct for advance()/revealLegs(). */
export function toLegInput(side: 0 | 1, s: CommittedStrategy, round: 0 | 1 | 2) {
  const l = s.preimage.legs[round];
  return {
    side,
    round,
    asset: l.asset,
    isLong: l.isLong,
    leverage: l.leverage,
    summary: l.summary,
    rationaleCommit: s.rationaleCommits[round],
    salt: l.tradeSalt,
  };
}

/** Arena RationaleInput structs for settle()/publishRationale(). */
export function toRationaleInputs(side: 0 | 1, s: CommittedStrategy) {
  return s.preimage.legs.map((l) => ({ side, round: l.round, text: l.rationale, salt: l.rationaleSalt }));
}

export interface ValidationRules {
  assetCount: number;
  leverages: readonly number[];
  maxSummaryBytes: number;
  maxRationaleBytes: number;
}

/** Keeper-side preimage validation (spec: distinct assets, direction, leverage, lengths). */
export function validateStrategy(s: StrategyPreimage, rules: ValidationRules): string[] {
  const errors: string[] = [];
  const assets = new Set<number>();
  let rationaleBytes = 0;
  s.legs.forEach((l, i) => {
    if (l.round !== i) errors.push(`leg ${i}: round must be ${i}`);
    if (!Number.isInteger(l.asset) || l.asset < 0 || l.asset >= rules.assetCount) errors.push(`leg ${i}: asset ${l.asset} not whitelisted`);
    if (assets.has(l.asset)) errors.push(`leg ${i}: duplicate asset ${l.asset}`);
    assets.add(l.asset);
    if (!rules.leverages.includes(l.leverage)) errors.push(`leg ${i}: leverage ${l.leverage}x not allowed`);
    if (stringToBytes(l.summary).length > rules.maxSummaryBytes) errors.push(`leg ${i}: summary too long`);
    if (!/^0x[0-9a-fA-F]{64}$/.test(l.tradeSalt) || !/^0x[0-9a-fA-F]{64}$/.test(l.rationaleSalt)) errors.push(`leg ${i}: salts must be 32 bytes`);
    rationaleBytes += stringToBytes(l.rationale).length;
  });
  if (rationaleBytes > rules.maxRationaleBytes) errors.push(`rationale ${rationaleBytes} bytes exceeds ${rules.maxRationaleBytes}`);
  return errors;
}
