// Using the interface while it redraws or when something fails.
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

// Presses the mouse button and changes something before releasing it.
async function pressDuring(selector, change) {
  const box = await one.panel.locator(selector).boundingBox();
  await one.panel.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await one.panel.mouse.down();
  await change();
  await one.panel.waitForTimeout(100);
  await one.panel.mouse.up();
}

test("a click counts even if the popup redraws before it ends", async () => {
  await one.popup();
  await pressDuring("#showNotes", () => one.ask({ type: "note", id: "a", text: "first" }));
  await one.panel.waitForSelector("#noteList .note");
  assert.equal(await one.panel.getAttribute("#showNotes", "aria-pressed"), "true");
  await one.ask({ type: "note", id: "b", text: "second" });
  await one.ask({ type: "note", id: "c", text: "third" });
  await until(() => one.panel.locator(".note").count().then((n) => n === 3), "notes are missing");
});

test("a note can be edited and left with the keyboard", async () => {
  const field = one.panel.locator(".note textarea").nth(0);
  await field.focus();
  await one.panel.keyboard.press("End");
  await one.panel.keyboard.type(" oned");
  await one.panel.keyboard.press("Backspace");
  await one.panel.keyboard.press("Tab");
  await until(async () => (await texts()).includes("third one"), "the note was not edited");
  assert.equal(await one.panel.evaluate(() => document.activeElement.closest(".note button")?.title), "Delete");
  await one.panel.keyboard.press("Shift+Tab");
  assert.equal(await field.evaluate((node) => node === document.activeElement), true);
});

test("a note is deleted on the second click, however quick, even during a sync", async () => {
  // The first click counts right after editing another note.
  const names = async () => one.panel.locator(".note textarea").evaluateAll((all) => all.map(({ value }) => value));
  await one.panel.locator(".note textarea").nth(0).fill("rewritten");
  const box = await one.panel.locator(".note").nth(0).locator("button").last().boundingBox();
  const press = (clickCount) => one.panel.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { clickCount });
  assert.equal((await names()).length, 3);
  await press(1);
  await one.panel.waitForSelector(".note .armed");
  assert.equal((await names()).length, 3);
  await look("note-armed");
  // Any other action cancels the deletion.
  await one.panel.click("#newNote");
  await until(async () => !(await one.panel.locator(".note .armed").count()), "the delete button is still armed");
  // Something else locks the stored state, like a slow sync would.
  await one.worker.evaluate(() => {
    const { set } = chrome.storage.local;
    chrome.storage.local.set = async (...values) => {
      await new Promise((resolve) => setTimeout(resolve, 700));
      return set.apply(chrome.storage.local, values);
    };
    setTimeout(() => { chrome.storage.local.set = set; }, 1_500);
  });
  await press(4); // the next note moves into its place
  await until(async () => !(await one.panel.locator(".note .armed").count()), "a click was not counted");
  assert.equal((await names()).length, 1);
  assert.equal((await texts()).length, 3, "the popup waited for the stored state");
  await until(async () => (await texts()).length === 1, "the notes were not deleted");
  // With the keyboard, the focus moves to the next note.
  for (const id of ["d", "e"]) await one.ask({ type: "note", id, text: id });
  await until(async () => (await names()).length === 3, "the notes are not shown");
  await one.panel.locator(".note").nth(2).locator("button").focus();
  await one.panel.keyboard.press("Enter");
  await one.panel.waitForSelector(".note .armed");
  await one.panel.keyboard.press("Enter");
  await until(async () => (await texts()).length === 2, "the note is still there");
  assert.equal(await one.panel.evaluate(() => document.activeElement.closest(".note button")?.title), "Delete");
});

test("ticking a note with the keyboard keeps the focus", async () => {
  await one.panel.locator(".note input[type=checkbox]").nth(0).focus();
  await one.panel.keyboard.press("Space");
  await until(async () => Object.values((await one.state()).notes).some(({ done }) => done), "the note was not ticked");
  await one.panel.waitForTimeout(200);
  assert.equal(await one.panel.evaluate(() => document.activeElement.type), "checkbox");
});

test("a note that is an address opens it, including notes from older versions", async () => {
  await one.ask({ type: "note", id: "old", text: "Alpha", url: `${web.origin}/page/alpha` });
  await one.popup();
  await one.panel.click("#showNotes");
  await one.panel.fill("#newNote", `${web.origin}/page/linked`);
  await one.panel.keyboard.press("Enter");
  await until(() => one.panel.locator(".note .page").count().then((n) => n === 2), "the page buttons are missing");
  await look("page");
  await one.sync();
  await two.sync();
  await two.popup();
  await two.panel.click("#showNotes");
  await two.panel.locator(".note .page").first().click();
  await until(async () => (await two.tabs()).includes("linked"), "the page did not open");
  await two.onTab("linked", "close");
});

test("a feature that is turned off is hidden until it is turned on again", async () => {
  await one.popup();
  const seen = () => one.panel.locator("#nav > button:visible").count();
  assert.equal(await seen(), 5);
  await one.panel.click("#settings");
  await look("settings");
  for (const name of ["closed", "notes"]) await one.panel.click(`#features [name=${name}]`);
  assert.equal(await seen(), 3);
  await one.popup();
  assert.equal(await seen(), 3);
  await one.panel.click("#settings");
  for (const name of ["closed", "notes"]) await one.panel.click(`#features [name=${name}]`);
  assert.equal(await seen(), 5);
});

test("a double-click doesn't remove a computer, and a failed removal can be retried", async () => {
  await one.popup();
  const { width } = await one.panel.locator("#others").boundingBox();
  assert.ok(width < 100, "a single computer takes too much space");
  await one.panel.click("#settings");
  await one.panel.locator("#computerList button").dblclick();
  await one.panel.waitForSelector("#computerList .armed");
  assert.equal(await one.panel.textContent("#computerList small"), "Click again to remove");
  await look("sure");
  const { worker } = one;
  await worker.evaluate(() => {
    const { get, set } = chrome.storage.sync;
    globalThis.mend = () => Object.assign(chrome.storage.sync, { get, set });
    const fail = async () => { throw new Error("broken"); };
    Object.assign(chrome.storage.sync, { get: fail, set: fail });
  });
  await one.panel.waitForTimeout(600); // a new click, not a third one
  await one.panel.click("#computerList .armed");
  await one.panel.waitForSelector("#problem:not([hidden])");
  await one.panel.waitForSelector("#computerList .armed");
  assert.equal(Object.keys((await one.state()).others).length, 1);
});

test("search finds each open page here or elsewhere and each closed page once", async () => {
  const [[id, other]] = Object.entries((await one.state()).others);
  const page = (name) => ({ url: `https://example.com/${name}`, title: name });
  const tabs = [{ url: `${web.origin}/page/alpha`, title: "alpha" }, ...["Alps", "b", "c", "d", "e", "f"].map(page)];
  await one.patch("local", "state", {
    others: { [id]: { ...other, tabs }, second: { ...other, name: "Second", sentAt: 1, tabs: [page("g")] } },
    closed: { x: { ...page("Alpaca"), closed: true, t: Date.now() - 3 * 3_600_000 } },
  });
  await one.popup();
  await one.panel.waitForSelector("#list .tab");
  await one.panel.keyboard.type("alp"); // anywhere on the page
  await one.panel.waitForSelector("#results .tab");
  const rows = await one.panel.locator("#results .tab").evaluateAll((nodes) => nodes.map((node) =>
    [node.title.split("/").at(-1), node.querySelector("small")?.textContent]));
  assert.deepEqual(rows, [["Alps", "Laptop"], ["alpha", undefined], ["Alpaca", "3h ago"]]);
  await one.panel.keyboard.press("ArrowDown");
  assert.equal(await one.panel.evaluate(() => document.activeElement.title), "https://example.com/Alps");
  await one.panel.keyboard.press("ArrowUp");
  assert.equal(await one.panel.evaluate(() => document.activeElement.id), "search");
  await one.panel.keyboard.press("Escape");
  assert.equal(await one.panel.isVisible("#find"), false);
});

test("closed tabs are listed by day, in the same rows as open tabs", async () => {
  const at = (days) => new Date().setHours(0, 0, 0, 0) - days * 86_400_000 + (days ? 43_200_000 : 0);
  const entry = (name, days, win) =>
    ({ url: `https://example.com/${name}`, title: name, closed: true, t: at(days), win });
  await one.patch("local", "state", { closed: {
    a: entry("a", 0, "1"), b: entry("b", 0, "1"), c: entry("c", 1, "2"), d: entry("d", 1, "3"), e: entry("e", 5, "4"),
  } });
  await one.popup();
  await one.panel.click("#showClosed");
  const days = await one.panel.locator("#closed .day").allTextContents();
  assert.deepEqual(days.slice(0, 2), ["Today", "Yesterday"]);
  assert.equal(days[2], new Date(at(5)).toLocaleDateString("en", { weekday: "long", day: "numeric", month: "long" }));
  assert.equal(days.length, 3);
  assert.equal(await one.panel.locator("#closed small").count(), 0);
  await look("closed-days");
  await one.panel.click("#showTabs");
});

test("clicking a computer always leaves the notes and shows its tabs", async () => {
  const pressed = () => one.panel.locator("#computers [aria-pressed=true]").evaluateAll((nodes) =>
    nodes.map((node) => node.lastChild.textContent));
  const second = one.panel.locator("#others button", { hasText: "Second" });
  await second.click();
  assert.deepEqual(await pressed(), ["Second"]);
  await second.click();
  assert.deepEqual(await pressed(), ["Second"]);
  await one.panel.click("#showNotes");
  assert.equal(await one.panel.isVisible("#computers"), false);
  await one.panel.click("#showTabs");
  assert.deepEqual(await pressed(), ["Second"]);
  assert.equal(await one.panel.isVisible("#notes"), false);
});

test("everything fits in the popup, however much there is", async () => {
  const [[id, other]] = Object.entries((await one.state()).others);
  const tabs = Array.from({ length: 30 }, (_, i) => ({ url: `https://example.com/${i}`, title: `Page ${i}` }));
  const others = Object.fromEntries(Array.from({ length: 6 }, (_, i) =>
    [i ? `${id}${i}` : id, { ...other, name: `Computer ${i}`, tabs }]));
  await one.patch("local", "state", { others });
  await one.popup();
  await one.panel.waitForSelector("#problem:not([hidden])");
  for (const explaining of [false, true]) {
    if (explaining) await one.panel.click("#mirrored");
    await look(`many-${explaining}`);
    const { height, hidden } = await one.panel.evaluate(() => ({
      height: document.body.getBoundingClientRect().height,
      hidden: [...document.querySelectorAll("#others button")].filter((button) =>
        button.getBoundingClientRect().bottom > document.querySelector("#others").getBoundingClientRect().bottom + 8).length,
    }));
    assert.ok(height <= 600, `${height}px high`);
    assert.equal(hidden, 0);
  }
  assert.equal(await one.panel.isVisible("#list"), false);
  await one.panel.click("#mirrorNo");
  await one.worker.evaluate(() => globalThis.mend());
  await until(async () => {
    await one.sync();
    return !await one.panel.isVisible("#problem");
  }, "the old error is still shown");
});

test("mirroring is explained before it starts, and cancelling changes nothing", async () => {
  await one.popup();
  const explained = () => one.panel.isVisible("#explain");
  await one.panel.click("#mirrored");
  assert.ok(await explained());
  await look("explain");
  const all = new Set([...(await one.state()).tabs, ...Object.values((await one.state()).others)
    .flatMap(({ tabs }) => tabs)].map(({ url }) => url));
  assert.ok((await one.panel.textContent("#mirrorNow")).includes(` ${all.size} `));
  assert.equal(await one.panel.getAttribute("#mirrored", "aria-pressed"), "false");
  for (const leave of ["#mirrorNo", "#separate", "#showNotes"]) {
    if (!await explained()) await one.panel.click("#mirrored");
    assert.equal(await one.panel.isVisible("#computers"), false);
    await one.panel.click(leave);
    assert.equal(await explained(), false, leave);
  }
  assert.equal((await one.state()).mode.value, "separate");
});

test("the mode switch keeps the new choice while it is being saved", async () => {
  await one.popup();
  await one.panel.click("#mirrored");
  await one.panel.keyboard.press("Enter"); // on the main button
  const seen = new Set();
  await until(async () => {
    seen.add(await one.panel.getAttribute("#mirrored", "aria-pressed"));
    return (await one.state()).mode.value === "mirrored";
  }, "mode did not change");
  assert.deepEqual([...seen], ["true"]);
  assert.equal(await one.panel.locator("#others [aria-pressed=true]").count(), 0);
  await one.panel.click("#others button");
  assert.equal(await one.panel.locator("#others [aria-pressed=true]").count(), 1);
  await one.panel.click("#others button");
  assert.equal(await one.panel.locator("#others [aria-pressed=true]").count(), 0);
});

// Opens the popup with `values` added to the stored data, as if another part of the
// extension had written them, and records its requests in `asked`.
async function popupWith(values) {
  const page = await one.context.newPage();
  await page.addInitScript((extra) => {
    if (!globalThis.chrome?.storage) return;
    globalThis.extra = extra;
    globalThis.asked = [];
    const get = chrome.storage.local.get.bind(chrome.storage.local);
    chrome.storage.local.get = async (keys) => {
      const stored = await get(keys);
      for (const [key, value] of Object.entries(globalThis.extra)) {
        stored[key] = typeof value === "object" ? { ...stored[key], ...value } : value;
      }
      return stored;
    };
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = async (message) => {
      if (!["approve", "decline"].includes(message.type)) return send(message);
      asked.push(message);
      if (globalThis.broken) return { error: "internal" };
      extra.state.joinRequests = extra.state.joinRequests.filter(({ id }) => id !== message.id);
      return { value: null };
    };
  }, values);
  if (shots) await page.setViewportSize({ width: 340, height: 600 });
  await page.goto(`chrome-extension://${one.id}/popup.html`);
  await page.waitForSelector("#main:not([hidden])");
  return page;
}

test("a computer that wants to connect is shown in every view and can be approved or declined", async () => {
  const page = await popupWith({ state: { joinRequests: [
    { id: "x", name: "<b>New</b>", code: "482913" }, { id: "y", name: "Other", code: "000042" },
  ] } });
  const codes = () => page.locator("#joinRequests strong").allTextContents();
  assert.deepEqual(await codes(), ["482 913", "000 042"]);
  assert.match(await page.locator("#joinRequests p").first().textContent(), /<b>New<\/b>/);
  if (shots) await page.screenshot({ path: join(shots, "popup-joinRequests.png") });
  for (const view of ["#showNotes", "#settings"]) {
    await page.click(view);
    assert.ok(await page.isVisible("#joinRequests strong"));
  }
  await page.evaluate(() => { globalThis.broken = true; });
  await page.locator("#joinRequests .primary").first().click();
  await page.waitForSelector("#problem.bad:not([hidden])");
  assert.equal((await codes()).length, 2);
  await page.evaluate(() => { globalThis.broken = false; });
  await page.locator("#joinRequests .primary").first().click();
  await until(async () => (await codes()).join() === "000 042", "the request is still shown");
  await page.locator("#joinRequests .secondary").click();
  await until(async () => !(await codes()).length, "the request is still shown");
  assert.deepEqual(await page.evaluate(() => globalThis.asked), [
    { type: "approve", id: "x" }, { type: "approve", id: "x" }, { type: "decline", id: "y" }]);
  await page.close();
});

test("a computer waiting for approval shows its code, not an error", async () => {
  const page = await popupWith({ state: { error: "passphrase" }, joining: { name: "Study", code: "031007" } });
  assert.equal(await page.textContent("#joinRequests strong"), "031 007");
  assert.equal(await page.isVisible("#problem"), false);
  if (shots) await page.screenshot({ path: join(shots, "popup-waiting.png") });
  await page.close();
});

test("the passphrase is hidden by default, can be copied and may be missing", async () => {
  const without = await popupWith({ account: { passphrase: null } });
  await without.click("#settings");
  assert.equal(await without.isVisible("#passphrase"), false);
  await without.close();

  const page = await popupWith({ account: { passphrase: "secret words here" } });
  const type = () => page.getAttribute("#passphrase", "type");
  await page.click("#settings");
  assert.equal(await type(), "password");
  await page.click("#show");
  assert.equal(await type(), "text");
  if (shots) await page.screenshot({ path: join(shots, "popup-settings.png") });
  await page.click("#showTabs");
  await page.click("#settings");
  assert.equal(await type(), "password");
  await page.click("#copy");
  await page.waitForSelector("#copy .check");
  await page.click("#showNotes");
  await page.keyboard.press("ControlOrMeta+V");
  assert.equal(await page.inputValue("#newNote"), "secret words here");
  await page.close();
});

test("the help answers every question and works with the keyboard", async () => {
  await one.popup();
  const [page] = await Promise.all([
    one.context.waitForEvent("page"), one.panel.click("#nav a[href='help.html']")]);
  await page.waitForFunction(() => document.querySelector("summary")?.textContent);
  const texts = await page.locator("summary, details p").allTextContents();
  assert.equal(texts.length % 2, 0);
  assert.ok(texts.every((text) => text.length > 10));
  const second = page.locator("details").nth(1);
  await second.locator("summary").focus();
  await page.keyboard.press("Enter");
  assert.ok(await second.locator("p").isVisible());
  assert.ok(texts.every((text) => !/[{}]/.test(text)));
  // Links in the answers open that place in the popup, or in a tab if that fails.
  const go = (name) => page.locator("details p").getByRole("button", { name, exact: true, includeHidden: true }).first()
    .evaluate((link) => { link.closest("details").open = true; link.click(); });
  const popups = () => page.evaluate(async () =>
    (await chrome.runtime.getContexts({ contextTypes: ["POPUP"] })).length);
  await page.bringToFront();
  await go("Closed");
  await until(popups, "the popup did not open");
  await until(async () => !(await page.evaluate(() => chrome.storage.session.get("show"))).show, "the popup ignored the requested view");
  await page.evaluate(() => { chrome.action.openPopup = () => Promise.reject(new Error("too old")); });
  for (const [name, id] of [["Closed", "closed"], ["Settings", "options"], ["Mirrored", "tabs"]]) {
    const [opened] = await Promise.all([one.context.waitForEvent("page"), go(name)]);
    await opened.waitForSelector(`#${id}:not([hidden])`);
    await opened.close();
  }
  if (shots) {
    await page.locator("details").evaluateAll((all) => all.forEach((one) => { one.open = true; }));
    await page.screenshot({ path: join(shots, "help.png"), fullPage: true });
  }
  await page.close();
});

test("the computer can be renamed with the keyboard", async () => {
  const page = one.panel;
  await one.popup();
  await page.click("#settings");
  const named = (name) => until(() => page.evaluate(async () =>
    (await chrome.storage.local.get("account")).account.name).then((now) => now === name), "the computer was not renamed");
  await page.click("#rename"); // selects the old name
  await page.keyboard.type("Offices");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Tab");
  assert.notEqual(await page.evaluate(() => document.activeElement.id), "rename");
  await named("Office");
  await page.click("#rename");
  await page.keyboard.type("Study");
  await page.keyboard.press("Enter");
  await named("Study");
  // The name can't be empty.
  await page.click("#rename");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Enter");
  await until(async () => await page.inputValue("#rename") === "Study", "the old name was not restored");
  await named("Study");
});

test("the settings fit a narrow window, and an unconnected computer can still disconnect", async () => {
  await one.panel.evaluate(() =>
    chrome.storage.sync.set({ index: JSON.stringify({ salt: "AAAA", proof: "AAAA" }) }));
  await one.ask({ type: "sync" });
  const page = await one.context.newPage();
  await page.goto(`chrome-extension://${one.id}/setup.html`);
  await page.waitForSelector("#waiting:not([hidden])");
  if (shots) await page.setViewportSize({ width: 320, height: 640 });
  await page.evaluate(() => { document.body.style.width = "320px"; });
  const fits = () => page.evaluate(() =>
    [...document.querySelectorAll("main *")].every((node) => node.getBoundingClientRect().right <= 320));
  assert.ok(await fits());
  await page.click("#usePassphrase");
  await page.waitForSelector("#form:not([hidden])");
  if (shots) await page.screenshot({ path: join(shots, "popup-narrow.png") });
  assert.ok(await fits());
  await page.close();

  await one.popup();
  await one.panel.click("#settings");
  await one.panel.click("#disconnect");
  assert.equal(await one.panel.locator("#disconnect.armed").count(), 1);
  await one.panel.keyboard.press("Escape");
  assert.equal(await one.panel.locator(".armed").count(), 0);
  // The page closes itself when it is done, so check from another one.
  const popup = one.panel;
  one.panel = await one.context.newPage();
  await one.panel.goto(`chrome-extension://${one.id}/setup.html`);
  await popup.bringToFront();
  await popup.click("#disconnect");
  await popup.click("#disconnect");
  await until(async () => !await one.panel.evaluate(async () =>
    (await chrome.storage.local.get("account")).account), "the computer is still connected");
});
