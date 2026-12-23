import assert from "node:assert/strict";
import { test } from "node:test";
import { generate, isGenerated } from "../extension/passphrase.js";

test("generated passphrases are recognised and unique", () => {
  const made = Array.from({ length: 1_000 }, generate);
  assert.equal(new Set(made).size, 1_000);
  assert.ok(made.every(isGenerated));
  for (const chosen of [undefined, "", "correct horse battery", "abcde-fghij", ` ${made[0]}`, `${made[0]}-abcde`]) {
    assert.equal(isGenerated(chosen), false, chosen);
  }
});
