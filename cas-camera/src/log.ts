export type LogFn = (level: "info" | "warn" | "error", event: string, fields?: Record<string, unknown>) => void;

export const log: LogFn = (level, event, fields = {}) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...fields });
  (level === "error" ? process.stderr : process.stdout).write(line + "\n");
};
