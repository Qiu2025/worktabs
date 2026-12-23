// What the user or the browser does during a sync. The event has to wait for the
// sync to finish, but the sync must not undo it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { connectBoth, one, two, until, useTwoComputers, web } from "./computers.js";

useTwoComputers(() => connectBoth("mirrored", "alpha", "beta"));

const count = async (computer, name) => (await computer.tabs()).filter((tab) => tab === name).length;

// Starts `rounds` syncs and calls a Chrome function shortly after.
const during = (computer, name, rounds, delay, what) => computer.panel.evaluate(async ([path, n, ms, then]) => {
  const tab = (await chrome.tabs.query({})).find(({ url }) => url.endsWith(path));
  const all = Array.from({ length: n }, () => chrome.runtime.sendMessage({ type: "sync" }));
  await new Promise((done) => setTimeout(done, ms));
  await (then === "discard" ? chrome.tabs.discard(tab.id) : chrome.windows.remove(tab.windowId));
  await Promise.all(all);
}, [`/page/${name}`, rounds, delay, what]);

test("a window closed during a sync doesn't come back", async () => {
  const windows = [[2, 5], [2, 20], [3, 30]];
  for (const [i] of windows.entries()) await one.openWindow(`w${i}a`, `w${i}b`);
  await one.sync();
  await two.sync();
  for (const [i, [rounds, delay]] of windows.entries()) await during(one, `w${i}a`, rounds, delay, "close");
  await one.panel.waitForTimeout(11_000); // the browser could have been quitting
  await one.sync();
  await two.sync();
  for (const computer of [one, two]) assert.deepEqual((await computer.tabs()).sort(), ["alpha", "beta"]);
});

test("a tab unloaded during a sync isn't duplicated", async () => {
  const delays = [5, 10, 15, 20];
  for (const delay of delays) await one.open(`idle${delay}`);
  await one.sync();
  await one.panel.waitForTimeout(1_000);
  for (const delay of delays) await during(one, `idle${delay}`, 1, delay, "discard");
  await one.sync();
  await two.sync();
  for (const computer of [one, two]) {
    for (const delay of delays) assert.equal(await count(computer, `idle${delay}`), 1, `${delay} ms`);
  }
});

test("a page that redirected here isn't listed as closed when it is closed elsewhere", async () => {
  await one.open("account");
  await one.sync();
  web.redirects.account = "login";
  await two.sync();
  await two.onTab("account", "update", { active: true });
  await until(async () => await count(two, "login"), "the page did not redirect");
  await two.sync();
  await one.onTab("account", "close");
  await one.sync();
  await two.sync();
  await until(async () => !(await count(two, "login")), "the tab is still open");
  await two.sync();
  const { closed, shared } = await two.state();
  const listed = [...Object.values(closed), ...Object.values(shared).filter((entry) => entry.closed)];
  assert.ok(listed.some(({ url }) => url?.endsWith("/account")));
  assert.equal(listed.some(({ url }) => url?.endsWith("/login")), false);
});

test("tabs that arrive while disconnecting become regular tabs too", async () => {
  for (let i = 0; i < 16; i++) await one.open(`slow${i}`);
  await one.sync();
  await two.sync();
  await one.open("late");
  await one.panel.waitForTimeout(3_500);
  await one.sync();
  const disconnected = two.panel.evaluate(() => chrome.runtime.sendMessage({ type: "disconnect" }));
  await two.panel.waitForTimeout(800);
  await two.exchange();
  await disconnected;
  assert.equal(await two.account(), undefined);
  const waiting = await two.panel.evaluate(async () => (await chrome.tabs.query({}))
    .filter((tab) => (tab.pendingUrl || tab.url).includes("waiting.html")).map(({ title }) => title));
  assert.deepEqual(waiting, []);
  assert.equal(await count(two, "late"), 1);
});
