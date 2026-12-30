import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/config";

test("no unit is enabled unless it is listed", () => {
  assert.equal(loadConfig({}).deviceIds.size, 0);
  assert.deepEqual([...loadConfig({ CAMERA_DEVICE_IDS: " 545, 12,x,,-3,0 " }).deviceIds], [545, 12]);
});
