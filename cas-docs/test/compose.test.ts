import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

// Static check of docker-compose.server.yml (text only: nothing is executed and no config is rendered).

function findCompose(): string {
  for (let dir = __dirname; dir !== dirname(dir); dir = dirname(dir)) {
    const f = join(dir, "docker-compose.server.yml");
    if (existsSync(f)) return f;
  }
  throw new Error("cannot locate docker-compose.server.yml");
}

/** Lines of the 2-space-indented service `name` under `services:`, up to the next sibling key. */
function serviceBlock(text: string, name: string): string[] {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l === `  ${name}:`);
  assert.notEqual(start, -1, `service ${name} not found`);
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (/^ {0,2}\S/.test(l) && !l.startsWith("   ") && !/^\s*#/.test(l)) break;
    out.push(l);
  }
  return out;
}

test("the docs service loads ./cas-docs/.env as an optional env_file (required: false)", () => {
  const block = serviceBlock(readFileSync(findCompose(), "utf8"), "docs");
  const i = block.findIndex((l) => l === "    env_file:");
  assert.notEqual(i, -1, "docs has no env_file");
  const entry = block.slice(i + 1, i + 3).map((l) => l.trim());
  assert.deepEqual(entry, ["- path: ./cas-docs/.env", "required: false"]);
});
