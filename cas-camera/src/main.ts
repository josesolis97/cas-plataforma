import { loadConfig } from "./config";
import { log } from "./log";
import { createApp } from "./server";
import { createUnitGateway, createUserTraccar } from "./traccar";

const config = loadConfig(process.env);
const app = createApp({
  user: createUserTraccar(fetch, config.traccarUrl),
  gateway: config.token ? createUnitGateway(fetch, config.traccarUrl, config.token) : null,
  deviceIds: config.deviceIds,
  publicUrl: config.publicUrl,
  log,
});

app.listen(config.port, () => log("info", "listening", { port: config.port, configured: config.token !== "", units: config.deviceIds.size }));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    app.close(() => process.exit(0));
    app.closeIdleConnections();
  });
}
