// Using the interface while it is being redrawn, and when something fails.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { connectBoth, one, shots, two, until, useTwoComputers, web } from "./computers.js";

useTwoComputers(async () => {
  await connectBoth("separate", "alpha", "beta");
  await two.open("gamma");
  await two.sync();
  await one.sync();
});

const texts = async () => Object.values((await one.state()).notes).map(({ text }) => text).filter(Boolean);
const look = (name) => shots && one.panel.screenshot({ path: join(shots, `popup-${name}.png`) });

// Presses with the mouse, and lets something change before it is released.
async function pressDuring(selector, change) {
  const box = await one.panel.locator(selector).boundingBox();
  await one.panel.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await one.panel.mouse.down();
  await change();
  await one.panel.waitForTimeout(100);
  await one.panel.mouse.up();
}

test("a press counts even if the popup is redrawn before it ends", async () => {
  await one.popup();
  await pressDuring("#showNotes", () => one.ask({ type: "note", id: "a", text: "first" }));
  await one.panel.waitForSelector("#noteList .note");
  assert.equal(await one.panel.getAttribute("#showNotes", "aria-pressed"), "true");
  await one.ask({ type: "note", id: "b", text: "second" });
  await one.ask({ type: "note", id: "c", text: "third" });
  await until(() => one.panel.locator(".note").count().then((n) => n === 3), "notes are missing");
});

test("one press is enough right after writing in a note", async () => {
  await one.panel.locator(".note input[type=text]").nth(0).fill("rewritten");
  await one.panel.locator(".note").nth(1).locator("button").click();
  await until(async () => (await texts()).length === 2, "the note is still there");
  assert.ok((await texts()).includes("rewritten"));
});

test("ticking with the keyboard keeps the place", async () => {
  await one.panel.locator(".note input[type=checkbox]").nth(0).focus();
  await one.panel.keyboard.press("Space");
  await until(async () => Object.values((await one.state()).notes).some(({ done }) => done), "not ticked");
  await one.panel.waitForTimeout(200);
  assert.equal(await one.panel.evaluate(() => document.activeElement.type), "checkbox");
});

test("the page being looked at goes on the list, and opens from it elsewhere", async () => {
  // The popup is a tab of its own here, so it is told what lies under it.
  await one.panel.addInitScript((url) => {
    const query = chrome.tabs?.query.bind(chrome.tabs);
    if (query) chrome.tabs.query = async (filter) => query(filter.active ? { url } : filter);
  }, `${web.origin}/page/alpha`);
  await one.popup();
  await one.panel.click("#showNotes");
  await look("add-page");
  await one.panel.click("#addPage button");
  await one.panel.waitForSelector(".note .page");
  await until(() => one.panel.locator("#addPage button").count().then((n) => !n), "still offered");
  await look("page");
  await one.sync();
  await two.sync();
  await two.popup();
  await two.panel.click("#showNotes");
  await two.panel.click(".note .page");
  await until(async () => (await two.tabs()).includes("alpha"), "the page did not open");
});

test("a double-click does not remove a computer, and a failed removal can be repeated", async () => {
  await one.popup();
  await one.panel.locator("#heading button").last().dblclick();
  await one.panel.waitForSelector("#heading .bad");
  await look("sure");
  const { worker } = one;
  await worker.evaluate(() => {
    const { get, set } = chrome.storage.sync;
    globalThis.mend = () => Object.assign(chrome.storage.sync, { get, set });
    const fail = async () => { throw new Error("broken"); };
    Object.assign(chrome.storage.sync, { get: fail, set: fail });
  });
  await one.panel.waitForTimeout(600); // a new click, not a third one
  await one.panel.click("#heading .bad");
  await one.panel.waitForSelector("#problem:not([hidden])");
  await one.panel.waitForSelector("#heading .bad");
  assert.equal(Object.keys((await one.state()).others).length, 1);
});

test("everything fits into a popup, however much there is", async () => {
  const [[id, other]] = Object.entries((await one.state()).others);
  const tabs = Array.from({ length: 30 }, (_, i) => ({ url: `https://example.com/${i}`, title: `Page ${i}` }));
  const others = Object.fromEntries(Array.from({ length: 6 }, (_, i) =>
    [i ? `${id}${i}` : id, { ...other, name: `Computer ${i}`, tabs }]));
  await one.patch("local", "state", { others });
  await one.popup();
  await one.panel.waitForSelector("#problem:not([hidden])");
  for (const merging of [false, true]) {
    if (merging) await one.panel.click("#link");
    await look(`many-${merging}`);
    const { height, hidden } = await one.panel.evaluate(() => ({
      height: document.body.getBoundingClientRect().height,
      hidden: [...document.querySelectorAll("#others button")].filter((button) =>
        button.getBoundingClientRect().bottom > document.querySelector("#others").getBoundingClientRect().bottom + 8).length,
    }));
    assert.ok(height <= 600, `${height}px high`);
    assert.equal(hidden, 0);
  }
  assert.equal(await one.panel.isVisible("#list"), false);
  await one.panel.click("#mergeNo");
  await one.worker.evaluate(() => globalThis.mend());
  await until(async () => {
    await one.sync();
    return !await one.panel.isVisible("#problem");
  }, "the old problem is still shown");
});

test("the chain stays as chosen, and the way back is one press", async () => {
  await one.popup();
  await one.panel.click("#link");
  await one.panel.click("#mergeYes");
  const seen = new Set();
  await until(async () => {
    seen.add(await one.panel.getAttribute("#link", "aria-checked"));
    return (await one.state()).mode.value === "same";
  }, "mode did not change");
  assert.deepEqual([...seen], ["true"]);
  assert.equal(await one.panel.locator("#others [aria-pressed=true]").count(), 0);
  await one.panel.click("#others button");
  assert.equal(await one.panel.locator("#others [aria-pressed=true]").count(), 1);
  await one.panel.click("#others button");
  assert.equal(await one.panel.locator("#others [aria-pressed=true]").count(), 0);
});

test("the settings fit a narrow window, and another passphrase does not keep anyone", async () => {
  await one.panel.evaluate(() =>
    chrome.storage.sync.set({ index: JSON.stringify({ salt: "AAAA", proof: "AAAA" }) }));
  await one.ask({ type: "sync" });
  const page = await one.context.newPage();
  await page.goto(`chrome-extension://${one.id}/setup.html`);
  await page.waitForSelector("#form:not([hidden])");
  if (shots) await page.setViewportSize({ width: 320, height: 640 });
  await page.evaluate(() => { document.body.style.width = "320px"; });
  if (shots) await page.screenshot({ path: join(shots, "popup-narrow.png") });
  assert.ok(await page.evaluate(() =>
    [...document.querySelectorAll("main *")].every((node) => node.getBoundingClientRect().right <= 320)));
  await page.click("#disconnect");
  await page.click("#disconnect");
  await until(async () => !await one.panel.evaluate(async () =>
    (await chrome.storage.local.get("account")).account), "still connected");
});
