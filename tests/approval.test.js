import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveKey, newPair, newSalt } from "../extension/crypto.js";
import { codeOf, findJoinKey, makeJoinKey, makeReply, makeRequest, openJoinKey, readReply, readRequest } from "../extension/approval.js";

const key = await deriveKey("correct horse battery", newSalt());
const text = await makeJoinKey(key);
const joinKey = await openJoinKey(key, text);
const asker = { id: "a", name: "Laptop", joinKey: await findJoinKey(text), ...await newPair() };

test("only connected computers can open the joinKey, and only the requester can read the reply", async () => {
  const ask = await makeRequest(asker);
  assert.deepEqual(await readRequest(joinKey, "a", ask), { pub: asker.pub, name: "Laptop" });
  const answer = await makeReply(joinKey, asker, { key });
  assert.deepEqual(await readReply(asker, answer), { key });
  for (const seen of [text, ask, answer]) assert.ok(!seen.includes(key) && !seen.includes("Laptop"));

  assert.equal(await openJoinKey(await deriveKey("another", newSalt()), text), null);
  const stranger = { ...asker, ...await newPair() };
  assert.equal(await readReply(stranger, answer), null);
  assert.equal(await readRequest({ ...stranger, pub: joinKey.pub }, "a", ask), null);
  // Requests and replies can't be reused for another computer.
  assert.equal(await readRequest(joinKey, "b", ask), null);
  assert.equal(await readReply({ ...asker, id: "b" }, answer), null);
  assert.equal(await openJoinKey(key, JSON.stringify({ ...JSON.parse(text), pub: asker.pub })), null);
});

test("both sides show the same code, and other keys give a different one", async () => {
  const code = await codeOf(asker.joinKey, asker.pub);
  assert.match(code, /^\d{6}$/);
  assert.equal(await codeOf(joinKey.pub, asker.pub), code);
  assert.notEqual(await codeOf(joinKey.pub, (await newPair()).pub), code);
});

test("invalid data is ignored", async () => {
  const nameless = await makeRequest({ ...asker, name: " " });
  const odd = await makeRequest({ ...asker, name: { a: 1 } });
  for (const bad of [undefined, null, "", "null", "{}", "[1]", 7, {}, '{"pub":"AAAA"}', '{"pub":7}', nameless, odd]) {
    assert.equal(await readRequest(joinKey, "a", bad), null);
    assert.equal(await readReply(asker, bad), null);
    assert.equal(await openJoinKey(key, bad), null);
    if (bad !== nameless && bad !== odd) assert.equal(await findJoinKey(bad), null);
  }
  const long = await readRequest(joinKey, "a", await makeRequest({ ...asker, name: "x".repeat(500) }));
  assert.equal(long.name.length, 40);
});
