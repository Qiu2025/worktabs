import assert from "node:assert/strict";
import { test } from "node:test";
import { checkProof, decrypt, deriveKey, encrypt, makeProof, newSalt, padding } from "../extension/crypto.js";

test("text can only be decrypted with the same passphrase and file name", async () => {
  const salt = newSalt();
  const key = await deriveKey("correct horse battery", salt);
  const value = { tabs: [{ url: "https://example.com/private", title: "标签页" }] };
  const text = await encrypt(key, "one", value);

  assert.deepEqual(await decrypt(key, "one", text), value);
  assert.notEqual(await encrypt(key, "one", value), text);
  await assert.rejects(decrypt(key, "two", text));

  const wrong = await deriveKey("correct horse batterz", salt);
  await assert.rejects(decrypt(wrong, "one", text));
  assert.equal(await checkProof(key, await makeProof(key)), true);
  assert.equal(await checkProof(wrong, await makeProof(key)), false);
});

test("the size of a file doesn't reveal how similar its contents are", async () => {
  const key = await deriveKey("correct horse battery", newSalt());
  const token = "8f3a1c5e9b7d2046";
  const size = async (guess, pad) =>
    (await encrypt(key, "one", { tabs: [`token=${token}`, `token=${guess}`], ...(pad && { pad: padding() }) })).length;
  assert.ok(await size(token) < await size("0d92b6e47a1f5c83")); // what the size reveals
  const sizes = await Promise.all(Array.from({ length: 200 }, () => size(token, true)));
  assert.ok(Math.max(...sizes) - Math.min(...sizes) > 100);
  const lengths = Array.from({ length: 5_000 }, () => padding().length);
  assert.ok(Math.min(...lengths) < 5);
  assert.ok(Math.max(...lengths) > 250 && Math.max(...lengths) < 256);
});
