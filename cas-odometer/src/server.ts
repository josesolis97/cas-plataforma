import { createServer, type Server } from "node:http";
import type { Scheduler } from "./scheduler";
import type { OdometerStore } from "./store";

export interface AppDeps {
  store: Pick<OdometerStore, "pragma">;
  scheduler: Pick<Scheduler, "status">;
}

/** Only liveness for now; the trip meter and report routes arrive with the API change. */
export function createApp(deps: AppDeps): Server {
  return createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    const path = new URL(req.url ?? "/", "http://localhost").pathname.replace(/\/+$/, "") || "/";
    if (req.method === "GET" && path === "/odometer-api/health") {
      let db: "ok" | "error" = "ok";
      try {
        deps.store.pragma("journal_mode");
      } catch {
        db = "error";
      }
      // Scheduler trouble (e.g. Traccar down) is reported but is not a liveness failure: restarting would not help.
      return send(db === "ok" ? 200 : 503, { status: db === "ok" ? "ok" : "degraded", db, scheduler: deps.scheduler.status() });
    }
    send(404, { error: "not found" });
  });
}
