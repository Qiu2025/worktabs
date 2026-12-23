import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const root = new URL("../extension/", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const locales = Object.fromEntries(readdirSync(new URL("_locales", root))
  .map((name) => [name, JSON.parse(read(`_locales/${name}/messages.json`))]));

test("every text exists in every language, and every one is used", () => {
  const code = readdirSync(root).filter((name) => /\.(js|html|json)$/.test(name))
    .map(read).join("\n");
  const used = new Set([
    ...[...code.matchAll(/data-(?:t|label)="(\w+)"|__MSG_(\w+)__/g)].map((m) => m[1] || m[2]),
    ...[...code.matchAll(/\bt\((?:"\w+"|\w+ \? "\w+" : "\w+")/g)]
      .flatMap((m) => m[0].match(/\w+(?=")/g)),
    ...[...code.matchAll(/(?:SyncError\(|error: )"(\w+)"/g)].map((m) => `error_${m[1]}`),
    "error_internal",
  ]);
  for (const [name, messages] of Object.entries(locales)) {
    assert.deepEqual(Object.keys(messages).sort(), [...used].sort(), name);
    for (const [key, { message }] of Object.entries(messages)) {
      assert.ok(message, `${name}: ${key}`);
      assert.doesNotMatch(message, /[.。]$/, `${name}: ${key} ends with a full stop`);
      // The help page makes links of these.
      for (const [, link] of message.matchAll(/\{(\w+)\}/g)) {
        assert.ok(key.startsWith("answer") && messages[link] && new RegExp(`\\b${link}: `).test(read("help.js")), `${key}: ${link}`);
      }
      assert.deepEqual(message.match(/\$\d/g), locales.en[key].message.match(/\$\d/g), key);
    }
  }
});
