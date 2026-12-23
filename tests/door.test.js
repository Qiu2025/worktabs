import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveKey, newPair, newSalt } from "../extension/crypto.js";
import { codeOf, findDoor, makeDoor, makeReply, makeRequest, openDoor, readReply, readRequest } from "../extension/door.js";

const key = await deriveKey("correct horse battery", newSalt());
const text = await makeDoor(key);
const door = await openDoor(key, text);
const asker = { id: "a", name: "Laptop", door: await findDoor(text), ...await newPair() };

test("only connected computers can open the door, and only the requester can read the reply", async () => {
  const ask = await makeRequest(asker);
  assert.deepEqual(await readRequest(door, "a", ask), { pub: asker.pub, name: "Laptop" });
  const answer = await makeReply(door, asker, { key });
  assert.deepEqual(await readReply(asker, answer), { key });
  for (const seen of [text, ask, answer]) assert.ok(!seen.includes(key) && !seen.includes("Laptop"));

  assert.equal(await openDoor(await deriveKey("another", newSalt()), text), null);
  const stranger = { ...asker, ...await newPair() };
  assert.equal(await readReply(stranger, answer), null);
  assert.equal(await readRequest({ ...stranger, pub: door.pub }, "a", ask), null);
  // Requests and replies can't be reused for another computer.
  assert.equal(await readRequest(door, "b", ask), null);
  assert.equal(await readReply({ ...asker, id: "b" }, answer), null);
  assert.equal(await openDoor(key, JSON.stringify({ ...JSON.parse(text), pub: asker.pub })), null);
});

test("both sides show the same code, and other keys give a different one", async () => {
  const code = await codeOf(asker.door, asker.pub);
  assert.match(code, /^\d{6}$/);
  assert.equal(await codeOf(door.pub, asker.pub), code);
  assert.notEqual(await codeOf(door.pub, (await newPair()).pub), code);
});

test("invalid data is ignored", async () => {
  const nameless = await makeRequest({ ...asker, name: " " });
  const odd = await makeRequest({ ...asker, name: { a: 1 } });
  for (const bad of [undefined, null, "", "null", "{}", "[1]", 7, {}, '{"pub":"AAAA"}', '{"pub":7}', nameless, odd]) {
    assert.equal(await readRequest(door, "a", bad), null);
    assert.equal(await readReply(asker, bad), null);
    assert.equal(await openDoor(key, bad), null);
    if (bad !== nameless && bad !== odd) assert.equal(await findDoor(bad), null);
  }
  const long = await readRequest(door, "a", await makeRequest({ ...asker, name: "x".repeat(500) }));
  assert.equal(long.name.length, 40);
});
