import assert from "node:assert/strict";
import { test } from "node:test";
import { arrange, movedWindows, moves, sorted } from "../extension/order.js";

const all = () => true;
const window = (ids, pinned = "") => [...ids].map((id) => ({ id, pinned: pinned.includes(id) }));

test("a window that already matches changes nothing", () => {
  assert.deepEqual(arrange([..."abcd"], [window("bd"), window("ac")], all), [..."abcd"]);
});

test("moving a tab moves it in the list, and leaves other windows alone", () => {
  assert.deepEqual(arrange([..."axbyc"], [window("cab"), window("xy")], all), [..."cxayb"]);
});

test("a new tab goes next to its neighbour, wherever it is opened", () => {
  assert.deepEqual(arrange([..."abc"], [window("axbc")], all), [..."axbc"]);
  assert.deepEqual(arrange([..."abc"], [window("xabc")], all), [..."xabc"]);
  assert.deepEqual(arrange([..."abc"], [window("abc"), window("xy")], all), [..."abcxy"]);
  assert.deepEqual(arrange([], [window("abc")], all), [..."abc"]);
});

test("closed tabs leave the list", () => {
  assert.deepEqual(arrange([..."abc"], [window("ac")], (id) => id !== "b"), [..."ac"]);
});

test("a window is put in the order of the list, pinned tabs first", () => {
  assert.deepEqual(sorted([..."abcd"], window("dbca")), [..."abcd"]);
  assert.deepEqual(sorted([..."abcd"], window("dbca", "dc")), [..."cdab"]);
  assert.deepEqual(sorted([..."ab"], window("xba")), [..."abx"]);
});

test("two computers with different windows settle", () => {
  let ids = [..."abcdef"];
  const one = [window("fab"), window("ced")];
  ids = arrange(ids, one, all);
  const two = [window("abcdef")].map((w) => window(sorted(ids, w)));
  assert.deepEqual(arrange(ids, two, all), ids);
  assert.deepEqual(arrange(ids, one, all), ids);
});

test("moving leaves tabs that are not shared in their places", () => {
  for (const [all, wanted, result] of [
    ["aUbc", "cba", "cUba"], ["UabV", "ba", "UbaV"], ["abc", "abc", "abc"], ["aUbVc", "bca", "bUcVa"],
  ]) {
    const tabs = [...all];
    for (const [tab, index] of moves(tabs.slice(), [...wanted])) {
      tabs.splice(tabs.indexOf(tab), 1);
      tabs.splice(index, 0, tab);
    }
    assert.equal(tabs.join(""), result);
  }
});

test("only the windows in which a tab changed places count as moved", () => {
  const tabs = (...windows) => windows.flatMap((ids, windowId) =>
    [...ids].map((id, index) => ({ id, windowId, index, pinned: false })));
  assert.deepEqual(movedWindows(tabs("abc", "xy"), tabs("abc", "xy")), []);
  assert.deepEqual(movedWindows(tabs("abc", "xy"), tabs("bac", "xy")), [0]);
  assert.deepEqual(movedWindows(tabs("abc", "xy"), tabs("ab", "cxy")), []); // to another window
  assert.deepEqual(movedWindows(tabs("abc", "xy"), tabs("ac", "xny")), []); // closed, opened
});
