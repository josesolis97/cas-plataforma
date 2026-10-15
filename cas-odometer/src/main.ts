import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { loadConfig } from "./config";
import { log } from "./log";
import { createScheduler, disabledScheduler } from "./scheduler";
import { createApp } from "./server";
import { OdometerStore } from "./store";
import { createTraccarReader } from "./traccar";

const config = loadConfig(process.env);
mkdirSync(dirname(config.dbPath), { recursive: true });
const store = new OdometerStore(config.dbPath);
const shutdown = new AbortController();

const scheduler = config.token
  ? createScheduler({
      reader: createTraccarReader({ fetch, traccarUrl: config.traccarUrl, token: config.token, signal: shutdown.signal }),
      store,
      tz: config.tz,
      backfillDays: config.backfillDays,
      log,
      signal: shutdown.signal,
    })
  : disabledScheduler("no_token", log);

const app = createApp({ store, scheduler });

app.listen(config.port, () => {
  log("info", "listening", { port: config.port, dbPath: config.dbPath, tz: config.tz });
  scheduler.start();
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    shutdown.abort();
    scheduler.stop();
    app.close(() => {
      // Let an in-flight run observe the abort before the database goes away.
      void scheduler.idle().then(() => {
        store.close();
        process.exit(0);
      });
    });
  });
}
