/**
 * Entry point.
 *   KEEPER_ROLE=primary npx tsx src/main.ts   (port 8787, signs with PRIVATE_KEY)
 *   KEEPER_ROLE=backup  npx tsx src/main.ts   (port 8789, signs with BACKUP_KEEPER_PRIVATE_KEY)
 */
import { configFromEnv, loadDotEnv } from "./config.js";
import { createKeeper } from "./keeper.js";

loadDotEnv();
const keeper = createKeeper(configFromEnv());
await keeper.start();

let stopping = false;
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    if (stopping) process.exit(1);
    stopping = true;
    await keeper.stop();
    process.exit(0);
  });
}
