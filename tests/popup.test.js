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

test("a note is rewritten with the keyboard, which can also leave it", async () => {
  const field = one.panel.locator(".note input[type=text]").nth(0);
  await field.focus();
  await one.panel.keyboard.press("End");
  await one.panel.keyboard.type(" oned");
  await one.panel.keyboard.press("Backspace");
  await one.panel.keyboard.press("Tab");
  await until(async () => (await texts()).includes("third one"), "not rewritten");
  assert.equal(await one.panel.evaluate(() => document.activeElement.closest(".note button")?.title), "Delete");
  await one.panel.keyboard.press("Shift+Tab");
  assert.equal(await field.evaluate((node) => node === document.activeElement), true);
});

test("a note is removed by a second press, and anything else takes back the first", async () => {
  const armed = one.panel.locator(".note .armed");
  const bin = one.panel.locator(".note").nth(1).locator("button");
  const isArmed = async (yes) => {
    await one.panel.waitForTimeout(200);
    assert.equal(await armed.count(), yes ? 1 : 0);
    assert.equal((await texts()).length, 3);
  };
  // The first press counts right after writing in another note.
  await one.panel.locator(".note input[type=text]").nth(0).fill("rewritten");
  await bin.click();
  await isArmed(true);
  assert.ok((await texts()).includes("rewritten"));
  await look("note-sure");
  await one.panel.keyboard.press("Escape");
  await isArmed(false);
  for (const elsewhere of [
    () => one.panel.keyboard.press("Tab"),
    () => one.panel.mouse.click(5, 5),
    () => one.panel.locator(".note input[type=checkbox]").nth(2).focus(),
  ]) {
    await one.panel.waitForTimeout(600); // or it would be a double-click
    await bin.click();
    await isArmed(true);
    await elsewhere();
    await isArmed(false);
  }
  await one.panel.waitForTimeout(600);
  await bin.dblclick();
  await isArmed(true);
  await one.panel.keyboard.press("Enter");
  await until(async () => (await texts()).length === 2, "the note is still there");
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
  const { width } = await one.panel.locator("#others").boundingBox();
  assert.ok(width < 100, "one computer takes the room of two");
  await one.panel.locator("#heading button").last().dblclick();
  await one.panel.waitForSelector("#heading .armed");
  await look("sure");
  const { worker } = one;
  await worker.evaluate(() => {
    const { get, set } = chrome.storage.sync;
    globalThis.mend = () => Object.assign(chrome.storage.sync, { get, set });
    const fail = async () => { throw new Error("broken"); };
    Object.assign(chrome.storage.sync, { get: fail, set: fail });
  });
  await one.panel.waitForTimeout(600); // a new click, not a third one
  await one.panel.click("#heading .armed");
  await one.panel.waitForSelector("#problem:not([hidden])");
  await one.panel.waitForSelector("#heading .armed");
  assert.equal(Object.keys((await one.state()).others).length, 1);
});

test("a search finds what is open here, elsewhere or closed, each page once", async () => {
  const [[id, other]] = Object.entries((await one.state()).others);
  const page = (name) => ({ url: `https://example.com/${name}`, title: name });
  const tabs = [{ url: `${web.origin}/page/alpha`, title: "alpha" }, ...["Alps", "b", "c", "d", "e", "f"].map(page)];
  await one.patch("local", "state", {
    others: { [id]: { ...other, tabs }, second: { ...other, name: "Second", sentAt: 1, tabs: [page("g")] } },
    closed: { x: { ...page("Alpaca"), closed: true, t: Date.now() - 3 * 3_600_000 } },
  });
  await one.popup();
  await one.panel.fill("#search", "alp");
  const rows = await one.panel.locator("#list .tab").evaluateAll((nodes) => nodes.map((node) =>
    [node.title.split("/").at(-1), node.querySelector("small")?.textContent]));
  assert.deepEqual(rows, [["alpha", undefined], ["Alps", "Laptop"], ["Alpaca", "3h ago"]]);
});

test("notes belong to no computer, and pressing one always shows that one", async () => {
  const pressed = () => one.panel.locator("#computers [aria-pressed=true]").evaluateAll((nodes) =>
    nodes.map((node) => node.lastChild.textContent));
  const second = one.panel.locator("#others button", { hasText: "Second" });
  await one.panel.fill("#search", "");
  await second.click();
  assert.deepEqual(await pressed(), ["Second"]);
  await second.click();
  assert.deepEqual(await pressed(), ["Second"]);
  await one.panel.click("#showNotes");
  assert.deepEqual(await pressed(), []);
  await second.click();
  assert.deepEqual(await pressed(), ["Second"]);
  assert.equal(await one.panel.isVisible("#notes"), false);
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

test("the computer is renamed with the keyboard, which can also leave the field", async () => {
  const page = await one.context.newPage();
  await page.goto(`chrome-extension://${one.id}/setup.html`);
  await page.click("#rename"); // selects the old name
  await page.keyboard.type("Offices");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Tab");
  assert.notEqual(await page.evaluate(() => document.activeElement.id), "rename");
  await until(() => page.evaluate(async () =>
    (await chrome.storage.local.get("account")).account.name === "Office"), "not renamed");
  await page.click("#rename");
  await page.keyboard.type("Study");
  await page.keyboard.press("Enter");
  await until(() => page.evaluate(async () =>
    (await chrome.storage.local.get("account")).account.name === "Study"), "not renamed");
  await page.close();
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
  assert.equal(await page.locator("#disconnect.armed").count(), 1);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".armed").count(), 0);
  await page.click("#disconnect");
  await page.click("#disconnect");
  await until(async () => !await one.panel.evaluate(async () =>
    (await chrome.storage.local.get("account")).account), "still connected");
});
