// Windows that were closed, or did not come back after a shutdown, can be brought back.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { keepClosed } from "../extension/closed.js";
import { connectBoth, one, shots, until, useTwoComputers } from "./computers.js";

const look = (name) => shots && one.panel.screenshot({ path: join(shots, `${name}.png`) });

const DAY = 24 * 60 * 60 * 1000;
let ids = 0;
const page = (name, tab, win = 1) => ({ url: `https://example.com/${name}`, title: name, pinned: false, used: 1, tab, win });
const here = (name, id) => ({ url: `https://example.com/${name}`, id });
const keep = (closed, values) => keepClosed(closed, {
  before: [], tabs: [], session: "s", restarted: false, now: 100 * DAY, newId: () => `id${++ids}`, ...values,
});
const urls = ({ closed }) => Object.values(closed).map(({ url }) => url.split("/").at(-1)).sort();

test("closing keeps a tab; going to another page, moving and duplicates do not", () => {
  const before = [page("a", 1), page("b", 2), page("c", 3), page("d", 4), page("d", 5)];
  assert.deepEqual(urls(keep({}, { before, tabs: [here("a", 1), here("other", 2), here("d", 4)] })), ["c"]);
});

test("what a restart lost is kept through later ones, until it is open again or a month old", () => {
  const first = keep({}, { before: [page("a", 1), page("b", 2, 2)], tabs: [here("new", 1)], restarted: true });
  assert.equal(first.lost, true);
  assert.deepEqual(urls(first), ["a", "b"]);
  assert.equal(new Set(Object.values(first.closed).map(({ win }) => win)).size, 2);
  const later = keep(first.closed, {
    before: [page("new", 1)], tabs: [here("a", 9)], restarted: true, now: 120 * DAY,
  });
  assert.deepEqual(urls(later), ["b", "new"]);
  assert.deepEqual(urls(keep(later.closed, { now: 131 * DAY })), ["new"]);
  const restored = keep(first.closed, { tabs: [here("a", 1), here("b", 2)], restarted: true });
  assert.deepEqual([urls(restored), restored.lost], [[], false]);
});

useTwoComputers(() => connectBoth("separate", "mail"));

test("windows lost in a shutdown come back with one press, even after another one", async () => {
  await one.openWindow("hotel", "train", "museum");
  await one.openWindow("lecture", "exercise");
  await one.sync();
  const windows = await one.windows();
  for (const wait of [false, true, true]) {
    await one.stop();
    await one.start();
    if (!wait) continue; // off again before it could look
    await until(async () => {
      await one.sync();
      const { closed, reopen } = await one.state();
      return !reopen && Object.keys(closed).length === 6;
    }, "they are not kept");
    assert.deepEqual(await one.tabs(), []);
  }
  await one.popup();
  await one.panel.waitForSelector("#here[aria-pressed=true]"); // first thing to see
  await look("lost");
  assert.deepEqual((await one.panel.locator(".frame").allTextContents()).sort(), ["2", "3"]);
  await one.panel.click(".tab.all");
  await until(async () => (await one.tabs()).length === 6, "they did not come back");
  // The page that was alone joins the window that is in use.
  assert.deepEqual(await one.windows(), windows);
  await one.sync();
  assert.deepEqual((await one.state()).closed, {});
});

test("a window closed to save memory opens again with one press", async () => {
  const windows = await one.windows();
  await one.panel.evaluate(async () => {
    const tab = (await chrome.tabs.query({})).find(({ url }) => decodeURIComponent(url).includes("/page/hotel"));
    await chrome.windows.remove(tab.windowId);
  });
  await one.sync();
  await one.popup();
  await one.panel.click("#here");
  await one.panel.locator(".windowRow .bare").click();
  await until(async () => (await one.tabs()).length === 6, "it did not come back");
  assert.deepEqual(await one.windows(), windows);
});

test("a page that was ticked off goes back on the list, not on it twice", async () => {
  await one.panel.evaluate(() => chrome.runtime.sendMessage(
    { type: "note", id: "n", text: "Hotel", url: "https://example.com/hotel", done: true }));
  await one.panel.addInitScript(() => {
    const query = chrome.tabs?.query;
    if (query) chrome.tabs.query = async (what) => (what.currentWindow ? [{ id: 1, url: "https://example.com/hotel", title: "Hotel" }] : query.call(chrome.tabs, what));
  });
  await one.popup();
  await one.panel.click("#showNotes");
  await one.panel.click("#addPage button");
  await until(async () => (await one.state()).notes.n.done === false, "still ticked");
  assert.equal(await one.panel.locator(".note").count(), 1);
});
