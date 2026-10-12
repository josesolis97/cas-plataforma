import { createServer, type Server } from "node:http";
import { tokenMatches } from "./auth";
import type { Config } from "./config";
import type { LogFn } from "./log";
import type { OptInCache } from "./optin";
import { handleSms, type RouterDeps } from "./router";

const MAX_BODY_BYTES = 64 * 1024;

export function createApp(config: Config, deps: RouterDeps, cache: Pick<OptInCache, "ageSeconds">, log: LogFn): Server {
  return createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    try {
      const path = (req.url ?? "/").split("?")[0];

      if (req.method === "GET" && path === "/health") {
        return send(200, {
          status: "ok",
          whatsappConfigured: config.whatsapp !== null,
          fallbackConfigured: config.fallback !== null,
          optInCacheAgeSeconds: cache.ageSeconds(),
        });
      }
      if (req.method !== "POST" || (path !== "/" && path !== "/sms")) return send(404, { error: "not found" });

      if (!tokenMatches(req.headers.authorization, config.inboundToken)) {
        log("warn", "unauthorized");
        return send(401, { error: "unauthorized" });
      }

      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > MAX_BODY_BYTES) return send(413, { error: "payload too large" });
        chunks.push(chunk as Buffer);
      }
      const result = await handleSms(Buffer.concat(chunks).toString("utf8"), deps);
      return send(result.status, { via: result.via });
    } catch (err) {
      log("error", "unhandled", { error: String(err) });
      send(500, { error: "internal error" });
    }
  });
}
