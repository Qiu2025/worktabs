import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isNewer, VERSION } from "../extension/update.js";

test("only a higher version is an update", () => {
  assert.ok(isNewer("0.10.0", "0.9.3"));
  assert.ok(isNewer("1.0.0", "0.9.3"));
  for (const same of ["0.9.3", "0.9.2", "0.1.10", "", undefined, "<b>", "9"]) {
    assert.ok(!isNewer(same, "0.9.3"));
  }
});

test("the code knows its own version", () => {
  const manifest = readFileSync(new URL("../extension/manifest.json", import.meta.url));
  assert.equal(VERSION, JSON.parse(manifest).version);
});
