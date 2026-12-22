import assert from "node:assert/strict";
import { test } from "node:test";
import { editNote, listNotes, mergeNotes } from "../extension/notes.js";
import { KEEP_CLOSED_MS } from "../extension/shared.js";

const isSyncable = (url) => /^https?:/.test(url);
const texts = (notes) => listNotes(notes).map(([, note]) => note.text);
const both = (one, two, now) => {
  const before = structuredClone(one);
  mergeNotes(one, [structuredClone(two)], now, isSyncable);
  mergeNotes(two, [before], now, isSyncable);
  assert.deepEqual(one, two);
};

test("edits on two computers settle on the latest, and nothing else is lost", () => {
  const one = {};
  const two = {};
  editNote(one, "a", { text: " milk " }, 1);
  editNote(two, "b", { text: "bread" }, 2);
  both(one, two, 3);
  assert.deepEqual(texts(one), ["bread", "milk"]);
  editNote(one, "a", { done: true }, 4);
  editNote(two, "a", { text: "oat milk" }, 5);
  editNote(two, "b", { text: "" }, 5);
  both(one, two, 6);
  assert.deepEqual(texts(one), ["oat milk"]);
});

test("a deleted note does not come back from an old copy", () => {
  const one = {};
  editNote(one, "a", { text: "milk" }, 1);
  const old = structuredClone(one);
  editNote(one, "a", { text: "" }, 2);
  mergeNotes(one, [old], KEEP_CLOSED_MS * 2, isSyncable);
  assert.deepEqual(texts(one), []);
  mergeNotes(one, [], KEEP_CLOSED_MS * 2, isSyncable);
  assert.deepEqual(one, {});
});

test("damaged notes are ignored", () => {
  const one = {};
  mergeNotes(one, [{ a: null, b: { text: 5, at: 1, t: 1 }, c: { text: "x", at: 1 } }], 1, isSyncable);
  assert.deepEqual(one, {});
});

test("a page stays with its note, but only a web address is taken over", () => {
  const url = "https://example.com/";
  const one = {};
  const two = {};
  editNote(one, "a", { text: "Example", url }, 1);
  both(one, two, 2);
  editNote(two, "a", { done: true }, 3);
  both(one, two, 4);
  assert.deepEqual(one.a, { text: "Example", url, done: true, at: 1, t: 3 });
  mergeNotes(one, [{ b: { ...one.a, url: "javascript:alert(1)" } }], 5, isSyncable);
  assert.equal(one.b.url, undefined);
});

test("a note from the end of time is left out, and one here can still be changed", () => {
  const now = Date.now();
  const one = {};
  editNote(one, "a", { text: "milk" }, now);
  const last = { text: "x", done: false, at: 1, t: 1.7e308 };
  mergeNotes(one, [{ a: last, b: { ...last, t: 8.64e15 }, c: { gone: true, t: -1 } }], now, isSyncable);
  assert.deepEqual(texts(one), ["milk"]);
  // A date of its own cannot be later than its last change.
  mergeNotes(one, [{ d: { ...last, at: 1.7e308, t: now } }], now, isSyncable);
  assert.equal(one.d.at, now);
});
