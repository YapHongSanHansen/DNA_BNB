/**
 * Zod schemas for every file this app writes (docs/INTERFACES.md) and for the structured
 * outputs requested from Claude. The model-output schemas avoid numeric/length constraints
 * (structured outputs support a JSON Schema subset); those rules are enforced after parsing.
 *
 * zod is pinned to 3.25.x and imported from "zod/v4" (the Zod 4 API, the same entry point the
 * Anthropic SDK helper imports): zod 4.x cannot be hoisted next to viem's abitype (optional
 * peer zod ^3), which would leave @anthropic-ai/sdk unable to resolve zod at all.
 */
import * as z from "zod/v4";

export const JUDGE_VERSION = "judge-v1";
export const CLAUDE_MODEL = "claude-opus-5-5";

const hex32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const decimal = z.string().regex(/^-?\d+$/);

export const FollowUpSchema = z.object({
  metric: z.string(),
  baseline: z.string(),
  target: z.string(),
  sampleSize: z.number().int(),
});
export type FollowUp = z.infer<typeof FollowUpSchema>;

export const EvidenceRefSchema = z.object({
  kind: z.string(),
  txHash: hex32,
  logIndex: z.number().int().nonnegative(),
  note: z.string(),
});
export type EvidenceRefOut = z.infer<typeof EvidenceRefSchema>;

export const JudgeRoundSchema = z.object({
  round: z.number().int().min(0).max(2),
  asset: z.string(),
  direction: z.enum(["long", "short"]),
  leverage: z.number().int(),
  returnPct: z.number(),
  observations: z.array(z.string()),
  risks: z.array(z.string()),
});

/** Judge.ai output — `DNA_DATA_DIR/judge/{matchId}-{side}.json` (docs/INTERFACES.md). */
export const JudgeReportSchema = z
  .object({
    judgeVersion: z.literal(JUDGE_VERSION),
    status: z.enum(["complete", "heuristic", "incomplete"]),
    /** CLAUDE_MODEL, the JUDGE_LLM_MODEL id (e.g. "qwen/qwen3.7-flash"), or "heuristic". */
    model: z.string().min(1),
    generatedAt: z.iso.datetime(),
    matchId: hex32,
    side: z.union([z.literal(0), z.literal(1)]),
    agentId: decimal,
    metadataVersion: z.number().int().nonnegative(),
    modelId: z.string(),
    strategyVersion: z.string(),
    outcome: z.enum(["win", "loss", "draw", "no_contest"]),
    finalEquity: decimal,
    dataGaps: z.array(z.string()),
    evidence: z.array(EvidenceRefSchema),
    rounds: z.array(JudgeRoundSchema),
    summary: z.string(),
    proposedChange: z.string(),
    /** null only when the review is incomplete (refusal, API failure, unparseable output). */
    measurableFollowUp: FollowUpSchema.nullable(),
  })
  .strict();
export type JudgeReport = z.infer<typeof JudgeReportSchema>;

// Model-output schemas use plain z.number(): `.int()` adds safe-integer bounds that the SDK can
// only express as a description string. Integer-ness is enforced after parsing.
const ModelFollowUpSchema = z.object({
  metric: z.string(),
  baseline: z.string(),
  target: z.string(),
  sampleSize: z.number(),
});

/** What Claude returns for a review. Facts (returns, prices, legs) come from evidence, not the model. */
export const JudgeModelOutputSchema = z.object({
  summary: z.string(),
  rounds: z.array(
    z.object({
      round: z.number(),
      observations: z.array(z.string()),
      risks: z.array(z.string()),
    }),
  ),
  proposedChange: z.string(),
  measurableFollowUp: ModelFollowUpSchema,
  additionalDataGaps: z.array(z.string()),
});
export type JudgeModelOutput = z.infer<typeof JudgeModelOutputSchema>;

/** What Claude returns when proposing a strategy. Salts are generated locally, never by the model. */
export const StrategyModelOutputSchema = z.object({
  legs: z.array(
    z.object({
      round: z.number(),
      asset: z.number(),
      isLong: z.boolean(),
      leverage: z.number(),
      summary: z.string(),
      rationale: z.string(),
    }),
  ),
  hypothesis: z.string(),
  maxLeverage: z.number(),
  measurableFollowUp: ModelFollowUpSchema,
});
export type StrategyModelOutput = z.infer<typeof StrategyModelOutputSchema>;

export const PublicLegSchema = z.object({
  round: z.number().int().min(0).max(2),
  asset: z.number().int().nonnegative(),
  isLong: z.boolean(),
  leverage: z.number().int().positive(),
  summary: z.string(),
});

export const StrategyVersionSchema = z
  .object({
    version: z.string(),
    createdAt: z.string(),
    hypothesis: z.string(),
    basedOnReports: z.array(z.string()),
    params: z.record(z.string(), z.unknown()),
  })
  .passthrough();

export const DecisionSchema = z
  .object({
    matchId: z.string(),
    version: z.string(),
    legs: z.array(PublicLegSchema),
  })
  .passthrough();

/** Agent memory — `DNA_DATA_DIR/agents/{agentId}/memory.json` (docs/INTERFACES.md). */
export const MemorySchema = z
  .object({
    agentId: decimal,
    strategyVersions: z.array(StrategyVersionSchema),
    decisions: z.array(DecisionSchema),
  })
  .passthrough();
export type Memory = z.infer<typeof MemorySchema>;
