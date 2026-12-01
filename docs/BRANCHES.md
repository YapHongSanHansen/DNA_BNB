# Feature branches

Each feature lives on its own branch so it can be reviewed and validated in isolation. Branches stack: each one starts from the branch it depends on, so `git diff <parent>..<branch>` shows exactly that feature.

```
main
└─ feat/contracts        Solidity contracts, mocks, 26 Foundry tests, deploy script
   └─ feat/testnet-deploy   BSC testnet deployment record, owner-power disclosure, verify script
      └─ feat/sdk            @dna/sdk: ABIs, addresses, commitments, PaperMath port, price sources, interface contract
         ├─ feat/keeper      apps/keeper: intake, readiness receipts, lock, checkpoint advance, settle, backup fallback
         ├─ feat/judge-ai    apps/judge: evidence collector, Judge.ai (Claude Opus 5.5), strategy agent
         ├─ feat/api         apps/api: indexer (node:sqlite) + DNA Intelligence API
         ├─ feat/web         apps/web: lobby, strategy builder, live battle, results, profile, leaderboard, Fund.agent
         └─ feat/e2e         scripts/e2e-battle.ts: live testnet battle against the deployed contracts
```

## How to validate each branch

| Branch | Validate with | Diff against |
| --- | --- | --- |
| `feat/contracts` | `cd contracts && forge test` | `main` |
| `feat/testnet-deploy` | Contracts at the addresses in `docs/DEPLOYMENTS.md` have code and are wired (`cast call <arena> "primaryKeeper()(address)"`) | `feat/contracts` |
| `feat/sdk` | `cd packages/sdk && npm test` (checks commitments against the live testnet Arena) | `feat/testnet-deploy` |
| `feat/keeper` | `cd apps/keeper && npm test` (Anvil end-to-end) | `feat/sdk` |
| `feat/judge-ai` | `cd apps/judge && npm test` | `feat/sdk` |
| `feat/api` | `cd apps/api && npm test` | `feat/sdk` |
| `feat/web` | `cd apps/web && npm run build` | `feat/sdk` |
| `feat/e2e` | `npx tsx scripts/e2e-battle.ts --ruleset 2` (needs funded `.env`) | `feat/sdk` |
