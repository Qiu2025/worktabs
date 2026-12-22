import assert from "node:assert/strict";
import { test } from "node:test";
import { checkProof, decrypt, deriveKey, encrypt, makeProof, newSalt }
  from "../extension/crypto.js";

test("only the same passphrase and file name read the text back", async () => {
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
