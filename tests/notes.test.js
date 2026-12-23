import assert from "node:assert/strict";
import { test } from "node:test";
import { editNote, listNotes, mergeNotes } from "../extension/notes.js";
import { KEEP_CLOSED_MS } from "../extension/shared.js";

const texts = (notes) => listNotes(notes).map(([, note]) => note.text);
const both = (one, two, now) => {
  const before = structuredClone(one);
  mergeNotes(one, [structuredClone(two)], now);
  mergeNotes(two, [before], now);
  assert.deepEqual(one, two);
};

test("for edits on two computers, the latest wins and nothing else is lost", () => {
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

test("an old copy doesn't bring back a deleted note", () => {
  const one = {};
  editNote(one, "a", { text: "milk" }, 1);
  const old = structuredClone(one);
  editNote(one, "a", { text: "" }, 2);
  mergeNotes(one, [old], KEEP_CLOSED_MS * 2);
  assert.deepEqual(texts(one), []);
  mergeNotes(one, [], KEEP_CLOSED_MS * 2);
  assert.deepEqual(one, {});
});

test("invalid notes are ignored", () => {
  const one = {};
  mergeNotes(one, [{ a: null, b: { text: 5, at: 1, t: 1 }, c: { text: "x", at: 1 } }], 1);
  assert.deepEqual(one, {});
});

test("a note from the far future is ignored, and a local one can still be edited", () => {
  const now = Date.now();
  const one = {};
  editNote(one, "a", { text: "milk" }, now);
  const last = { text: "x", done: false, at: 1, t: 1.7e308 };
  mergeNotes(one, [{ a: last, b: { ...last, t: 8.64e15 }, c: { deleted: true, t: -1 } }], now);
  assert.deepEqual(texts(one), ["milk"]);
  // A note can't be newer than its last change.
  mergeNotes(one, [{ d: { ...last, at: 1.7e308, t: now } }], now);
  assert.equal(one.d.at, now);
});
