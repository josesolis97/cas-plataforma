import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { loadConfig } from "./config";
import { log } from "./log";
import { createApp } from "./server";
import { createSessionResolver } from "./session";
import { retentionCutoff, VisitStore } from "./store";

const config = loadConfig(process.env);
mkdirSync(dirname(config.dbPath), { recursive: true });
const store = new VisitStore(config.dbPath);

function purge(): void {
  try {
    const removed = store.purgeBefore(retentionCutoff(new Date(), config.retentionDays));
    log("info", "purged", { removed, retentionDays: config.retentionDays });
  } catch (err) {
    log("error", "purge_failed", { error: err instanceof Error ? err.name : "unknown" });
  }
}
purge();
const purgeTimer = setInterval(purge, 24 * 60 * 60 * 1000);
purgeTimer.unref();

const app = createApp({ config, store, resolveSession: createSessionResolver(fetch, config.traccarUrl), log });

app.listen(config.port, () => log("info", "listening", { port: config.port, dbPath: config.dbPath }));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () =>
    app.close(() => {
      store.close();
      process.exit(0);
    }),
  );
}
