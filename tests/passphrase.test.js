import assert from "node:assert/strict";
import { test } from "node:test";
import { generate } from "../extension/passphrase.js";

test("generated passphrases are well-formed and unique", () => {
  const made = Array.from({ length: 1_000 }, generate);
  assert.equal(new Set(made).size, 1_000);
  for (const passphrase of made) assert.match(passphrase, /^([a-z2-9]{5}-){3}[a-z2-9]{5}$/);
});
