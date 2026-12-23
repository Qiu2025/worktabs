import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveKey, newPair, newSalt } from "../extension/crypto.js";
import { codeOf, findDoor, makeAsk, makeDoor, makeLet, openDoor, readAsk, readLet } from "../extension/door.js";

const key = await deriveKey("correct horse battery", newSalt());
const text = await makeDoor(key);
const door = await openDoor(key, text);
const asker = { id: "a", name: "Laptop", door: await findDoor(text), ...await newPair() };

test("only connected computers can open the door, and only the requester can read the reply", async () => {
  const ask = await makeAsk(asker);
  assert.deepEqual(await readAsk(door, "a", ask), { pub: asker.pub, name: "Laptop" });
  const answer = await makeLet(door, asker, { key });
  assert.deepEqual(await readLet(asker, answer), { key });
  for (const seen of [text, ask, answer]) assert.ok(!seen.includes(key) && !seen.includes("Laptop"));

  assert.equal(await openDoor(await deriveKey("another", newSalt()), text), null);
  const stranger = { ...asker, ...await newPair() };
  assert.equal(await readLet(stranger, answer), null);
  assert.equal(await readAsk({ ...stranger, pub: door.pub }, "a", ask), null);
  // Requests and replies can't be reused for another computer.
  assert.equal(await readAsk(door, "b", ask), null);
  assert.equal(await readLet({ ...asker, id: "b" }, answer), null);
  assert.equal(await openDoor(key, JSON.stringify({ ...JSON.parse(text), pub: asker.pub })), null);
});

test("both sides show the same code, and other keys give a different one", async () => {
  const code = await codeOf(asker.door, asker.pub);
  assert.match(code, /^\d{6}$/);
  assert.equal(await codeOf(door.pub, asker.pub), code);
  assert.notEqual(await codeOf(door.pub, (await newPair()).pub), code);
});

test("invalid data is ignored", async () => {
  const nameless = await makeAsk({ ...asker, name: " " });
  const odd = await makeAsk({ ...asker, name: { a: 1 } });
  for (const bad of [undefined, null, "", "null", "{}", "[1]", 7, {}, '{"pub":"AAAA"}', '{"pub":7}', nameless, odd]) {
    assert.equal(await readAsk(door, "a", bad), null);
    assert.equal(await readLet(asker, bad), null);
    assert.equal(await openDoor(key, bad), null);
    if (bad !== nameless && bad !== odd) assert.equal(await findDoor(bad), null);
  }
  const long = await readAsk(door, "a", await makeAsk({ ...asker, name: "x".repeat(500) }));
  assert.equal(long.name.length, 40);
});
