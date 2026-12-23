// Tabs keep to their windows, however many of those there are.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { cloud, connectBoth, one, shots, two, until, useTwoComputers, web } from "./computers.js";

useTwoComputers(() => connectBoth("separate", "mail"));

const both = async (...order) => { for (const computer of order) await computer.sync(); };
const pinned = (computer, name) => computer.panel.evaluate(async (part) => (await chrome.tabs.query({}))
  .find((tab) => decodeURIComponent(tab.pendingUrl || tab.url).includes(part)).pinned, `/page/${name}`);

test("separate tabs: the other computer's are listed by window, and one window opens as one", async () => {
  await one.openWindow("hotel", "train", "museum");
  await one.openWindow("lecture", "exercise");
  await both(one, two);
  await two.popup();
  await two.panel.waitForSelector(".window");
  assert.deepEqual((await two.panel.locator(".frame").allTextContents()).sort(), ["2", "3"]);
  if (shots) await two.panel.screenshot({ path: join(shots, "windows.png") });
  const row = two.panel.locator(".windowRow", { has: two.panel.locator(".frame", { hasText: "3" }) });
  assert.equal(await two.panel.locator(".window[aria-expanded=false]").count(), 2);
  assert.equal(await two.panel.locator(".tab.all").count(), 0, "everything opens at once");
  // Windows and the single tab next to them begin at the same place.
  const titles = await two.panel.locator("#list .tab span:last-child").evaluateAll((nodes) =>
    nodes.map((node) => Math.round(node.getBoundingClientRect().x)));
  assert.equal(titles.length, 3);
  assert.equal(new Set(titles).size, 1);
  await row.locator(".window").click();
  assert.equal(await two.panel.locator(".together:has-text('hotel')").count(), 1);
  await row.locator(".bare").click();
  await until(async () => (await two.tabs()).length === 3, "it did not open");
  assert.deepEqual(await two.windows(), ["hotel museum train"]);

  // What was added there since goes to the rest of it.
  await one.panel.evaluate(async () => {
    const [tab] = (await chrome.tabs.query({})).filter(({ url }) => url.endsWith("/hotel"));
    await chrome.tabs.create({ windowId: tab.windowId, url: tab.url.replace("hotel", "ferry"), active: false });
  });
  await one.panel.waitForTimeout(500);
  await both(one, two);
  await two.ask({ type: "openAll", computerId: await one.computerId() });
  assert.deepEqual(await two.windows(), ["exercise lecture", "ferry hotel museum train", "mail"]);
});

test("same tabs: windows are the same, and nothing opens twice", async () => {
  await two.onTab("lecture", "close");
  await two.open("own"); // in the window in front
  await one.ask({ type: "mode", value: "same" });
  await both(two, one, two);
  const windows = await one.windows();
  assert.deepEqual(await two.windows(), windows);
  assert.equal((await one.tabs()).length, 8);
  assert.ok(windows.includes("exercise lecture") || windows.includes("exercise lecture own"));
});

test("same tabs: a tab taken to another window follows, and stays pinned", async () => {
  const move = (computer, name, to) => computer.panel.evaluate(async ([from, target]) => {
    const tabs = await chrome.tabs.query({});
    const find = (part) => tabs.find((tab) => decodeURIComponent(tab.pendingUrl || tab.url).includes(`/page/${part}`));
    const { id, pinned } = find(from);
    if (target) await chrome.tabs.move(id, { windowId: find(target).windowId, index: -1 });
    else await chrome.windows.create({ tabId: id, focused: false });
    await chrome.tabs.update(id, { pinned });
  }, [name, to]);
  await one.onTab("train", "update", { pinned: true });
  await both(one, two);
  await move(one, "train", "exercise");
  await both(one, two);
  assert.ok((await one.windows()).some((names) => names.includes("train") && names.includes("exercise")));
  assert.deepEqual(await two.windows(), await one.windows());
  await move(two, "train", null);
  await both(two, one);
  assert.ok((await two.windows()).includes("train"));
  assert.deepEqual(await one.windows(), await two.windows());
  assert.deepEqual([await pinned(one, "train"), await pinned(two, "train")], [true, true]);
  const { writes } = cloud;
  await both(one, two, one, two);
  assert.equal(cloud.writes, writes);
});

test("same tabs: windows that open or empty by syncing visit no site", async () => {
  const names = ["p1", "p2", "p3", "p4"];
  await one.openWindow(...names);
  web.visits.length = 0;
  await both(one, two);
  assert.ok((await two.windows()).includes(names.join(" ")));
  await one.panel.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const to = tabs.find(({ url }) => url.endsWith("/page/mail")).windowId;
    const ids = tabs.filter(({ url }) => /\/p\d$/.test(url)).map(({ id }) => id);
    await chrome.tabs.move(ids, { windowId: to, index: -1 });
  });
  await both(one, two);
  await two.panel.waitForTimeout(1_000);
  assert.deepEqual(await two.windows(), await one.windows());
  assert.deepEqual(web.visits, []);
});

test("same tabs: a page that moves on in a window nobody looks at stays that computer's business", async () => {
  await one.openWindow("office");
  await both(one, two, two);
  await two.panel.evaluate(async (url) => {
    const tab = (await chrome.tabs.query({})).find((t) => decodeURIComponent(t.url).includes("/page/office"));
    await chrome.tabs.update(tab.id, { url });
  }, `${web.origin}/page/office`);
  await two.panel.waitForTimeout(500);
  await both(two, two);
  const page = two.context.pages().find((p) => p.url().includes("/page/office"));
  await page.evaluate((url) => { location.href = url; }, `${web.origin}/page/signed-out`);
  await two.panel.waitForTimeout(500);
  await both(two, one);
  assert.ok((await two.tabs()).includes("signed-out"));
  assert.ok((await one.tabs()).includes("office"));
  await one.onTab("office", "close");
  await both(one, two);
  assert.deepEqual(await two.windows(), await one.windows());
});

for (const restore of [true, false]) {
  test(`same tabs: windows survive a restart (restored by the browser: ${restore})`, async () => {
    const windows = await one.windows();
    await two.stop();
    await two.start({ restore });
    await two.panel.waitForTimeout(6_000);
    await both(two, one, two);
    assert.deepEqual(await two.windows(), windows);
    assert.deepEqual(await one.windows(), windows);
    // Chrome brings pinned tabs back in any case, some before the extension runs.
    await until(() => two.panel.evaluate(async () => {
      const pages = (await chrome.runtime.getContexts({ contextTypes: ["TAB"] })).map(({ tabId }) => tabId);
      return (await chrome.tabs.query({ discarded: false }))
        .every(({ id, url }) => !url.includes("/waiting.html") || pages.includes(id));
    }), "a waiting tab shows an error");
  });
}

test("same tabs: a window closed and brought back is a window again", async () => {
  const windows = await one.windows();
  await one.panel.evaluate(async () => {
    const [tab] = (await chrome.tabs.query({})).filter(({ url }) => decodeURIComponent(url).includes("/page/hotel"));
    await chrome.windows.remove(tab.windowId);
  });
  await one.panel.waitForTimeout(11_000);
  await both(one, two);
  assert.ok(!(await two.tabs()).includes("hotel"));
  await two.popup();
  await two.panel.click("#showClosed");
  await two.panel.locator(".windowRow .bare").first().click();
  await until(async () => (await two.tabs()).includes("hotel"), "nothing came back");
  await both(two, one);
  assert.deepEqual(await two.windows(), windows);
  assert.deepEqual(await one.windows(), windows);
});
