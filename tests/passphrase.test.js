import assert from "node:assert/strict";
import { test } from "node:test";
import { generate, STRONG, strength } from "../extension/passphrase.js";

test("easy passphrases are refused, good ones are not", () => {
  for (const weak of ["", "123456789012", "aaaaaaaaaaaaaaaa", "abcdefghijklmnop", "short one"]) {
    assert.ok(strength(weak) < STRONG, weak);
  }
  for (const strong of ["correct horse battery", "床前明月光疑是", generate()]) {
    assert.ok(strength(strong) >= STRONG, strong);
  }
  assert.notEqual(generate(), generate());
});
