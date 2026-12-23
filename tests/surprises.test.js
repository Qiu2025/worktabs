// Things that happen to tabs, clocks and profiles without the user meaning to change
// anything on other computers.
import assert from "node:assert/strict";
import { cpSync } from "node:fs";
import { test } from "node:test";
import { cloud, Computer, connectBoth, one, two, until, useTwoComputers, web } from "./computers.js";

useTwoComputers(() => connectBoth("mirrored", "alpha", "beta", "form", "work"));

const both = async (...order) => { for (const computer of order) await computer.sync(); };

test("a page that signs the user out by itself isn't replaced elsewhere", async () => {
  await two.onTab("work", "update", { active: true });
  await two.panel.waitForTimeout(500);
  await two.panel.bringToFront();
  await two.sync();
  await two.sync();
  const page = two.context.pages().find((p) => p.url().includes("/page/work"));
  await page.evaluate((url) => { location.href = url; }, `${web.origin}/page/expired`);
  await two.panel.waitForTimeout(1_000);
  await both(two, one);
  assert.ok((await two.tabs()).includes("expired"));
  assert.deepEqual(await one.tabs(), ["alpha", "beta", "form", "work"]);
});

test("a tab that now shows a browser page stays open when it closes elsewhere", async () => {
  const open = () => two.panel.evaluate(async () =>
    (await chrome.tabs.query({})).some((tab) => tab.url.startsWith("chrome://version")));
  await two.onTab("beta", "update", { url: "chrome://version" });
  await two.sync();
  await one.onTab("beta", "close");
  await both(one, two);
  assert.ok(await open());
});

test("an unsaved form stays open and doesn't block syncing", async () => {
  await two.onTab("form", "update", { active: true });
  await two.panel.waitForTimeout(500);
  await two.sync();
  const page = two.context.pages().find((p) => p.url().includes("/page/form"));
  page.on("dialog", () => {}); // left unanswered
  await page.evaluate(() => addEventListener("beforeunload", (event) => event.preventDefault()));
  await page.mouse.click(20, 20);
  await page.keyboard.press("a");
  await one.onTab("form", "close");
  await one.sync();
  await two.open("newer");
  await both(two, two, two, one);
  assert.ok((await two.tabs()).includes("form"));
  assert.ok((await one.tabs()).includes("newer"));
  assert.ok(!(await one.tabs()).includes("form"));
});

test("syncing continues after the clock was set back", async () => {
  const ahead = Date.now() + 3 * 3_600_000;
  await one.panel.goto(`chrome-extension://${one.id}/waiting.html`);
  const { sent } = await one.state();
  await one.patch("local", "state", { sent: { ...sent, at: ahead } });
  await one.patch("session", "session", { readyAt: ahead });
  await one.open("later");
  await until(async () => (await one.state()).sent.digest.includes("later"), "nothing was sent");
});

test("a failed rename can be retried right away", async () => {
  await one.worker.evaluate(() => {
    const { set } = chrome.storage.local;
    chrome.storage.local.set = async (items) => {
      if (!items.account) return set.call(chrome.storage.local, items);
      chrome.storage.local.set = set;
      throw new Error("broken");
    };
  });
  const [failed, retried] = await one.panel.evaluate(async () => {
    const rename = () => chrome.runtime.sendMessage({ type: "rename", name: "Office" });
    return [await rename(), await rename()];
  });
  assert.equal(failed.error, "internal");
  assert.equal(retried.error, undefined);
  assert.equal((await one.account()).name, "Office");
});

test("waiting tabs survive disabling and enabling the extension", async () => {
  await one.ask({ type: "mode", value: "separate" });
  await both(two, two);
  const waiting = (await two.state()).waiting.length;
  const tabs = await two.tabs();
  assert.ok(waiting > 0);
  const page = await two.context.newPage();
  await page.goto("chrome://extensions");
  const set = (on) => page.evaluate(([id, value]) =>
    new Promise((done) => chrome.management.setEnabled(id, value, done)), [two.id, on]);
  await set(false);
  await set(true);
  two.panel = await two.context.newPage();
  await two.popup();
  await until(async () => (await two.tabs()).length >= tabs.length, "waiting tabs were lost");
  assert.deepEqual(await two.tabs(), tabs);
});

test("a copied browser profile becomes a separate computer", async () => {
  await one.stop();
  const copy = new Computer("Copy");
  cpSync(one.profile, copy.profile, { recursive: true });
  copy.started = true;
  copy.base = one.base;
  await Promise.all([one.start({ restore: true }), copy.start({ restore: true })]);
  try {
    await copy.panel.waitForTimeout(6_000);
    await one.open("original");
    await copy.open("copied");
    for (let i = 0; i < 3; i++) await both(one, copy, two);
    const { writes } = cloud;
    await both(one, copy, one, copy, two);
    assert.equal(cloud.writes, writes);
    assert.equal(Object.keys((await two.state()).others).length, 2);
  } finally {
    await copy.stop();
  }
});
