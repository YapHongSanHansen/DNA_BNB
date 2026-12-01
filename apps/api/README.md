# @dna/api — indexer + DNA Intelligence API

Indexes the four DNA contracts (Registry, Treasury, Arena, FundAgent) from the deployment `startBlock` into SQLite (`node:sqlite`, no native deps) and serves the read API described in `docs/INTERFACES.md` on port 8788.

```sh
npm install                      # at the repo root
cd apps/api
npm start                        # indexer loop + HTTP server
npx tsx src/main.ts --once       # index to head - CONFIRMATIONS, then exit
npx tsx src/main.ts --serve-only # HTTP only (another process indexes)
npm test                         # offline tests (synthetic events, fake chain, stub keeper)
npx tsc --noEmit
```

| Env | Default | |
| --- | --- | --- |
| `BSC_TESTNET_RPC` | `https://bsc-testnet-rpc.publicnode.com` | RPC (via `@dna/sdk` `rpcUrl`) |
| `CHAIN_ID` / `DEPLOYMENT_FILE` | `97` / — | deployment from `@dna/sdk` or a JSON file |
| `DNA_DATA_DIR` | `<repo>/data` | DB at `api/index.sqlite`; reads `judge/` and `agents/{id}/memory.json` |
| `CONFIRMATIONS` | `15` | only index up to `head - CONFIRMATIONS` |
| `INDEX_INTERVAL_MS` | `4000` | poll interval (exponential backoff on errors) |
| `INDEX_MAX_CHUNK` | `5000` | initial/max `getLogs` range; halved on range/limit errors |
| `REORG_WINDOW` | `128` | stored block hashes checked when walking back after a mismatch |
| `API_PORT` | `8788` | |
| `KEEPER_URL` | `http://127.0.0.1:8787` | target of the `POST /v1/battles/{id}/strategies` proxy |
| `CORS_ORIGIN` | `*` | |

## Design notes

- **Raw events** are stored once per `(txHash, logIndex)` (`INSERT OR IGNORE`); a derived-table update runs only when the insert actually happened, so retries never double-apply loans or settlements. Each chunk (events, block hashes, cursor) commits in one transaction.
- **Reorgs**: each pass compares the newest stored block hash with the chain; on mismatch it walks back to the newest matching block, deletes events and hashes from the fork point, and rebuilds every derived table by replaying the remaining events.
- **Balances**: after each pass the indexer snapshots `getAccount`, `netEquity` and `getStats` (multicall) at the indexed block for agents touched since the last snapshot. Responses use that snapshot (`account.basis: "chain"`) unless a newer indexed event touched the agent, in which case they fall back to the event-derived ledger (`"events"`). The two are cross-checked; disagreements show in `/health` as `indexer.ledgerMismatches`.
- **Privacy**: battle data comes only from emitted events (`TradeRevealed`, `ReasoningPublished`, ...). `/v1/agents/{id}/memory` replaces any leg from `memory.json` that has no on-chain reveal with `{ round, revealed: false }` and never relays rationale or salts. The strategy-intake proxy forwards the body byte-for-byte and never logs it.
