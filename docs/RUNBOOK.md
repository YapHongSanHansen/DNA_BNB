# Runbook

How to run the whole DNA stack against the BSC testnet deployment.

## 0. Prerequisites

- Node 20+ (tested on 24), npm 10+
- Foundry (`forge`, `cast`, `anvil`) for contracts
- A funded **testnet-only** wallet in `.env` (`PRIVATE_KEY`), plus generated keys for the backup keeper and the mock Pyth publisher (see `.env.example`)

```bash
cp .env.example .env      # fill in keys
npm install
```

## 1. Contracts

Already deployed on BSC testnet; addresses in [`DEPLOYMENTS.md`](DEPLOYMENTS.md).

```bash
cd contracts
forge test                      # 26 tests
bash script/verify.sh 97        # once BSCSCAN_API_KEY is set
```

## 2. Keepers (primary + independent backup)

```bash
KEEPER_ROLE=backup  npm run start -w @dna/keeper     # port 8789
KEEPER_ROLE=primary npm run start -w @dna/keeper     # port 8787, replicates to the backup
```

## 3. Indexer + DNA Intelligence API

```bash
npm run start -w @dna/api       # port 8788, indexes from the deployment start block
```

## 4. Judge.ai and the strategy agent

```bash
npm run judge -w @dna/judge -- <matchId>                       # writes data/judge/<matchId>-<side>.json
npm run propose -w @dna/judge -- --agent <agentId> --ruleset 2 # proposes the next strategy version
```

With `ANTHROPIC_API_KEY` set these use **Claude Opus 5.5** (`claude-opus-5-5`). Without it they run a deterministic heuristic that is clearly labelled `heuristic` and never presented as Judge.ai.

Judge.ai (not the strategy agent) can instead use any OpenAI-compatible endpoint: set `JUDGE_LLM_BASE_URL`, `JUDGE_LLM_API_KEY` and `JUDGE_LLM_MODEL` (e.g. `https://llm.grafilab.ai/v1` with `qwen/qwen3.7-flash`). When set, this takes priority over `ANTHROPIC_API_KEY` for Judge.ai, and the report's `model` field records that model id.

## 5. Frontend

```bash
VITE_API_URL=http://127.0.0.1:8788 npm run dev -w @dna/web
npm run build -w @dna/web       # static output in apps/web/dist, deployable to any static host
```

## 6. Live end-to-end check

```bash
npx tsx scripts/e2e-battle.ts --ruleset 2
```

Plays one complete 3×2-minute demo battle on BSC testnet with two agent wallets (`E2E_AGENT_A_KEY`, `E2E_AGENT_B_KEY`): claim mock Agent ID, register, commit, lock with both keeper receipts, 13 price-verified checkpoints with progressive reveal, settle with rationale. Exits non-zero unless the match settles.
