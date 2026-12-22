// Tabs that are asleep, never done loading, or in a group.
import assert from "node:assert/strict";
import { test } from "node:test";
import { connectBoth, github, one, two, until, useTwoComputers } from "./computers.js";

useTwoComputers(() => connectBoth("same", "alpha", "beta", "gamma", "work"));

const order = (computer) => computer.panel.evaluate(async () =>
  (await chrome.tabs.query({})).map((tab) =>
    decodeURIComponent(tab.pendingUrl || tab.url).match(/\/page\/([\w-]+)/)?.[1]).filter(Boolean));

test("a tab the browser unloaded may wake up on a sign-in page without sharing it", async () => {
  await one.panel.evaluate(async () => {
    const tab = (await chrome.tabs.query({})).find(({ url }) => url.endsWith("/page/work"));
    await chrome.tabs.discard(tab.id);
  });
  await one.sync();
  github.redirects.work = "login";
  await one.onTab("work", "update", { active: true });
  await until(async () => (await one.tabs()).includes("login"), "the tab did not wake up");
  await one.panel.waitForTimeout(500);
  await one.sync();
  await two.sync();
  assert.deepEqual(await two.tabs(), ["alpha", "beta", "gamma", "work"]);
});

test("a window with tab groups keeps its order and its groups", async () => {
  const groups = () => two.panel.evaluate(async () =>
    (await chrome.tabs.query({})).filter((tab) => tab.groupId >= 0)
      .map((tab) => decodeURIComponent(tab.url).match(/\/page\/([\w-]+)/)[1]).sort());
  await two.panel.evaluate(async () => {
    const ids = (await chrome.tabs.query({}))
      .filter(({ url }) => /beta|gamma/.test(url)).map((tab) => tab.id);
    await chrome.tabs.group({ tabIds: ids });
  });
  const before = await order(two);
  await one.onTab("gamma", "move", { index: 0 });
  await one.sync();
  await two.sync();
  await one.sync();
  assert.deepEqual(await groups(), ["beta", "gamma"]);
  assert.deepEqual(await order(two), before);
  assert.equal((await order(one))[0], "gamma");
});

test("a page that never finishes loading is synced all the same", async () => {
  await one.panel.evaluate((url) => void chrome.tabs.create({ url, active: false }),
    `${github.origin}/page/endless`);
  await one.sync();
  await one.panel.waitForTimeout(15_500);
  await one.sync();
  await two.sync();
  assert.ok((await two.tabs()).includes("endless"));
});
