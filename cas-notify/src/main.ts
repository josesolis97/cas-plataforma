import { loadConfig } from "./config";
import { log } from "./log";
import { loadOptedInPhones, OptInCache } from "./optin";
import { createApp } from "./server";

const config = loadConfig(process.env);
const cache = new OptInCache(() => loadOptedInPhones(config.traccar, fetch), config.optInCacheSeconds * 1000);

const app = createApp(
  config,
  { fetch, optIn: cache, whatsapp: config.whatsapp, fallback: config.fallback, log },
  cache,
  log,
);

app.listen(config.port, () => {
  log("info", "listening", {
    port: config.port,
    whatsappConfigured: config.whatsapp !== null,
    fallbackConfigured: config.fallback !== null,
  });
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => app.close(() => process.exit(0)));
}
