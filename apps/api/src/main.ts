import { loadConfig, loadDotEnv } from "./config.js";
import { makeClient, ViemChainSource, ViemChainViews } from "./chain.js";
import { Indexer } from "./indexer.js";
import { Store } from "./store.js";
import { createApp, startServer } from "./server.js";

loadDotEnv();
const args = new Set(process.argv.slice(2));
const cfg = loadConfig();
const store = new Store(cfg.dbFile);
const client = makeClient(cfg.chainId);
const chain = new ViemChainSource(client, cfg.deployment);
const views = new ViemChainViews(client, cfg.deployment, cfg.viewCacheMs);
const indexer = new Indexer(
  store,
  chain,
  {
    startBlock: cfg.deployment.startBlock,
    confirmations: cfg.confirmations,
    maxChunk: cfg.maxChunk,
    reorgWindow: cfg.reorgWindow,
    intervalMs: cfg.indexIntervalMs,
  },
  views,
);

console.log(
  `[api] chain ${cfg.chainId}, db ${cfg.dbFile}, startBlock ${cfg.deployment.startBlock}, confirmations ${cfg.confirmations}`,
);

if (args.has("--once")) {
  // Index to head - confirmations, then exit.
  const t = Date.now();
  let total = 0;
  for (;;) {
    const n = await indexer.syncOnce();
    total += n;
    if (n === 0) break;
  }
  console.log(`[api] synced ${total} blocks in ${((Date.now() - t) / 1000).toFixed(1)}s; indexedBlock=${store.indexedBlock}`);
  console.log(JSON.stringify(indexer.status));
  store.close();
  process.exit(0);
}

if (!args.has("--serve-only")) indexer.start();
const server = args.has("--index-only")
  ? null
  : startServer(
      createApp({
        store,
        chainId: cfg.chainId,
        dataDir: cfg.dataDir,
        keeperUrl: cfg.keeperUrl,
        startBlock: cfg.deployment.startBlock,
        confirmations: cfg.confirmations,
        indexer: args.has("--serve-only") ? undefined : indexer,
        views,
      }),
      cfg.port,
    );

const shutdown = () => {
  indexer.stop();
  server?.close();
  store.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
