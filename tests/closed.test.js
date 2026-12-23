// Restoring windows that were closed or didn't come back after a shutdown.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { keepClosed } from "../extension/closed.js";
import { connectBoth, one, shots, until, useTwoComputers, web } from "./computers.js";

const look = (name) => shots && one.panel.screenshot({ path: join(shots, `${name}.png`) });

const DAY = 24 * 60 * 60 * 1000;
let ids = 0;
const page = (name, tab, win = 1) => ({ url: `https://example.com/${name}`, title: name, pinned: false, used: 1, tab, win });
const here = (name, id) => ({ url: `https://example.com/${name}`, id });
const keep = (closed, values) => keepClosed(closed, {
  before: [], tabs: [], session: "s", restarted: false, now: 100 * DAY, newId: () => `id${++ids}`, ...values,
});
const urls = ({ closed }) => Object.values(closed).map(({ url }) => url.split("/").at(-1)).sort();

test("closed tabs are kept, but not after navigating, moving or closing a duplicate", () => {
  const before = [page("a", 1), page("b", 2), page("c", 3), page("d", 4), page("d", 5)];
  assert.deepEqual(urls(keep({}, { before, tabs: [here("a", 1), here("other", 2), here("d", 4)] })), ["c"]);
});

test("tabs lost in a restart are kept through later restarts until reopened or a month old", () => {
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

test("windows lost in a shutdown can be restored with one click, even after another shutdown", async () => {
  await one.openWindow("hotel", "train", "museum");
  await one.openWindow("lecture", "exercise");
  await one.sync();
  const windows = await one.windows();
  for (const wait of [false, true, true]) {
    await one.stop();
    await one.start();
    if (!wait) continue; // closed again before it could sync
    await until(async () => {
      await one.sync();
      const { closed, reopenWaiting } = await one.state();
      return !reopenWaiting && Object.keys(closed).length === 6;
    }, "the tabs were not kept");
    assert.deepEqual(await one.tabs(), []);
  }
  await one.popup();
  await one.panel.waitForSelector("#lost:not([hidden])"); // the first thing shown
  assert.match(await one.panel.textContent("#lost p"), /^6 tabs/);
  await look("lost");
  await one.panel.click("#showClosed");
  await look("closed");
  assert.deepEqual((await one.panel.locator(".frame").allTextContents()).sort(), ["2", "3"]);
  assert.equal(await one.panel.locator("#closed .tab.all").count(), 1);
  await one.panel.click("#showTabs");
  await one.panel.click("#lostYes");
  await until(async () => (await one.tabs()).length === 6, "the tabs did not come back");
  // The page that was alone in its window joins the current window.
  assert.deepEqual(await one.windows(), windows);
  await one.sync();
  assert.deepEqual((await one.state()).closed, {});
  assert.equal(await one.panel.isVisible("#lost"), false);
});

test("switching modes keeps all recently closed tabs", async () => {
  const { mode } = await one.state();
  const t = Date.now() - 1_000;
  const many = Object.fromEntries(Array.from({ length: 600 }, (_, i) =>
    [`many-${i}`, { url: `https://example.com/${i}`, title: "", closed: true, t }]));
  // Changes the list as the background saves it, because a sync that is still running
  // could overwrite a change made from here.
  const change = async (added, removed) => {
    await one.worker.evaluate(([add, remove]) => {
      const { set } = chrome.storage.local;
      chrome.storage.local.set = (items) => {
        if (items.state) {
          chrome.storage.local.set = set;
          Object.assign(items.state.closed, add);
          for (const id of remove) delete items.state.closed[id];
        }
        return set.call(chrome.storage.local, items);
      };
    }, [added, removed]);
    await one.sync();
  };
  await change(many, []);
  for (const value of ["mirrored", mode.value]) {
    assert.equal((await one.ask({ type: "mode", value })).error, undefined);
    const kept = Object.keys((await one.state()).closed).filter((id) => many[id]).length;
    assert.equal(kept, 600);
  }
  await change({}, Object.keys(many));
});

test("tabs also count as lost if Chrome keeps running without any windows", async () => {
  // Closing the last window would quit the browser here, so pretend there are no
  // windows.
  const tabs = (await one.state()).tabs.length;
  await one.worker.evaluate(() => {
    const { getAll } = chrome.windows;
    chrome.windows.getAll = async () => [];
    globalThis.windowsBack = () => { chrome.windows.getAll = getAll; };
  });
  await one.panel.evaluate(async () => {
    const own = await chrome.tabs.getCurrent();
    const all = await chrome.tabs.query({});
    await chrome.tabs.remove(all.filter(({ id }) => id !== own.id).map(({ id }) => id));
  });
  await one.sync();
  assert.deepEqual((await one.state()).closed, {});
  await one.worker.evaluate(() => globalThis.windowsBack());
  await one.sync();
  await one.popup();
  await one.panel.waitForSelector("#lost:not([hidden])");
  await one.panel.click("#lostNo");
  await one.panel.waitForSelector("#lost", { state: "hidden" });
  assert.equal(Object.keys((await one.state()).closed).length, tabs);
  await one.panel.click("#showClosed");
  await one.panel.click("#closed .tab.all");
  await until(async () => (await one.tabs()).length === tabs, "the tabs did not come back");
  await one.sync();
  // Closing the only tab doesn't count.
  await one.onTab("mail", "close");
  await one.sync();
  assert.equal((await one.state()).lostAt, null);
  await one.open("mail");
  await one.sync();
});

test("a window closed to save memory can be reopened with one click", async () => {
  const windows = await one.windows();
  await one.panel.evaluate(async () => {
    // This page must not close with it.
    await chrome.windows.create({ tabId: (await chrome.tabs.getCurrent()).id });
    const tab = (await chrome.tabs.query({})).find(({ url }) => decodeURIComponent(url).includes("/page/hotel"));
    await chrome.windows.remove(tab.windowId);
  });
  await one.sync();
  await one.popup();
  await one.panel.click("#showClosed");
  await one.panel.locator(".windowRow .bare").click();
  await until(async () => (await one.tabs()).length === 6, "the window did not come back");
  assert.deepEqual(await one.windows(), windows);
});

// The background only knows about tabs that changed after it started.
test("a window closed during a sync is listed as one window", async () => {
  const tries = [[2, 10], [2, 20], [3, 20], [3, 40], [4, 40]];
  for (const [i] of tries.entries()) await one.openWindow(`k${i}a`, `k${i}b`, `k${i}c`);
  await one.sync();
  await one.worker.evaluate(() => chrome.runtime.reload()).catch(() => {});
  await until(() => one.context.serviceWorkers().some((worker) => worker !== one.worker), "the background did not restart");
  one.panel = await one.context.newPage();
  await one.popup();
  await one.panel.waitForTimeout(6_000);
  await one.sync();
  for (const [i, [rounds, delay]] of tries.entries()) {
    await one.onTab(`k${i}a`, "update", { pinned: true });
    await one.panel.waitForTimeout(1_200);
    await one.panel.evaluate(async ([path, n, ms]) => {
      const tab = (await chrome.tabs.query({})).find(({ url }) => url.endsWith(path));
      const all = Array.from({ length: n }, () => chrome.runtime.sendMessage({ type: "sync" }));
      await new Promise((done) => setTimeout(done, ms));
      await chrome.windows.remove(tab.windowId);
      await Promise.all(all);
    }, [`/page/k${i}a`, rounds, delay]);
    await one.sync();
    const entries = Object.values((await one.state()).closed).filter(({ url }) => url.includes(`/page/k${i}`));
    assert.equal(entries.length, 3);
    assert.equal(new Set(entries.map(({ t }) => t)).size, 1, `${rounds} rounds, ${delay} ms`);
  }
});

test("a briefly opened page is listed as closed, but not one from a pop-up window", async () => {
  await one.sync();
  const listed = async () => (({ closed, shared }) => [...Object.values(closed), ...Object.values(shared)])(await one.state())
    .filter((entry) => entry.closed).map(({ url }) => decodeURIComponent(url).split("/").at(-1)).sort();
  const flash = (name, popup) => one.panel.evaluate(async ([url, isPopup]) => {
    const shown = new Promise((resolve) => {
      chrome.tabs.onUpdated.addListener(function heard(id, changed) {
        if (changed.url !== url) return;
        chrome.tabs.onUpdated.removeListener(heard);
        setTimeout(resolve, 100, id);
      });
    });
    if (isPopup) await chrome.windows.create({ url, type: "popup" });
    else await chrome.tabs.create({ url, active: false });
    await chrome.tabs.remove(await shown);
  }, [`${web.origin}/page/${name}`, popup]);
  const before = await listed();
  await flash("login", true);
  await flash("moment");
  await one.sync();
  assert.deepEqual(await listed(), [...before, "moment"].sort());

  assert.equal((await one.ask({ type: "mode", value: "mirrored" })).error, undefined);
  await one.sync();
  await flash("instant");
  await one.sync();
  assert.equal((await listed()).filter((name) => name === "instant").length, 1);
});
