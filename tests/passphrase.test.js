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

test("what is repeated or runs along the keyboard is no harder to guess", () => {
  for (const weak of ["passwordpassword", "letmeinletmein", "我爱你我爱你", "qwertyuiopasdfgh",
    "1q2w3e4r5t6y7u8i", "1qaz2wsx3edc4rfv", "mnbvcxzlkjhgfdsa", "qweasdzxcqweasdzxc"]) {
    assert.ok(strength(weak) < STRONG, weak);
  }
  assert.equal(strength("qx"), 2);
  for (let i = 0; i < 1_000; i++) assert.ok(strength(generate()) >= STRONG);
});
