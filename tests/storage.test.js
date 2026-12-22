// What is kept in Chrome sync, and the list.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { encrypt } from "../extension/crypto.js";
import { cloud, connectBoth, one, shots, two, until, useTwoComputers, web } from "./computers.js";

useTwoComputers(() => connectBoth("separate", "alpha"));

test("the list is shared: adding, ticking, rewriting and deleting", async () => {
  await one.popup();
  await one.panel.click("#showNotes");
  for (const text of ["buy milk", "call home"]) {
    await one.panel.fill("#newNote", text);
    await one.panel.press("#newNote", "Enter");
  }
  await one.panel.waitForFunction(() => document.querySelectorAll(".note").length === 2);
  await one.sync();
  await two.sync();
  await two.popup();
  await two.panel.click("#showNotes");
  assert.equal(await two.panel.textContent("#showNotes"), "2");
  await two.panel.check("[aria-label='buy milk'][type=checkbox]");
  await two.panel.fill("[aria-label='call home'][type=text]", "call mum");
  await two.panel.press("[aria-label='call home'][type=text]", "Enter");
  await two.panel.waitForSelector(".note.done");
  await two.panel.waitForSelector("[aria-label='call mum']");
  await two.sync();
  await one.sync();
  await one.panel.waitForSelector(".note.done [aria-label='buy milk']");
  await one.panel.hover(".note.done");
  await one.panel.click(".note.done button");
  await one.panel.click(".note.done .armed");
  await one.panel.waitForFunction(() => document.querySelectorAll(".note").length === 1);
  await one.sync();
  await two.sync();
  await two.panel.waitForFunction(() => document.querySelectorAll(".note").length === 1);
  assert.equal(await two.panel.inputValue(".note input[type=text]"), "call mum");
});

test("what Chrome sync loses is written again, and closes nothing", async () => {
  const tabs = [await one.tabs(), await two.tabs()];
  cloud.items = {};
  for (const computer of [one, two, one, two]) await computer.sync();
  assert.deepEqual([await one.tabs(), await two.tabs()], tabs);
  for (const computer of [one, two]) {
    const { error, others } = await computer.state();
    assert.equal(error, null);
    assert.equal(Object.keys(others).length, 1);
  }
});

test("too much for Chrome sync is said, and goes by itself when there is room", async () => {
  const names = Array.from({ length: 20 }, (_, i) => `other-${i + 10}`);
  await one.panel.evaluate(async (list) => {
    const { sync } = chrome.storage;
    for (const name of list) {
      const left = sync.QUOTA_BYTES - await sync.getBytesInUse(null) - name.length - 2;
      if (left > 0) await sync.set({ [name]: "x".repeat(Math.min(left, 8_000)) });
    }
  }, names);
  await one.open("eta");
  await one.ask({ type: "sync" });
  assert.equal((await one.state()).error, "large");
  // Something arrives right after a write. The next one waits, still with too much.
  await one.patch("local", "state", { sent: { ...(await one.state()).sent, at: Date.now() } });
  await one.panel.evaluate(async (name) => {
    const { [name]: text } = await chrome.storage.sync.get(name);
    await chrome.storage.sync.set({ [name]: text.replaceAll("x", "y") });
  }, names[0]);
  await one.panel.waitForTimeout(3_000);
  assert.equal((await one.state()).error, "large");
  assert.equal(await one.badge(), "!");
  await one.panel.evaluate((list) => chrome.storage.sync.remove(list), names);
  await one.sync();
  assert.equal((await one.state()).error, null);
  await two.sync();
  const [other] = Object.values((await two.state()).others);
  assert.ok(other.tabs.some((tab) => tab.url.endsWith("/eta")));
});

test("a file in many parts arrives whole, and leaves no old parts behind", async () => {
  const id = await one.computerId();
  const parts = () => Object.keys(cloud.items).filter((name) => name.startsWith(`pc-${id}-`)).length;
  // Random text, as nothing else keeps its size when compressed.
  const ids = Array.from({ length: 120 }, (_, i) => `long${i}`);
  await one.panel.evaluate(async (names) => {
    for (const name of names) {
      const text = `${name} ${Array.from({ length: 5 }, () => crypto.randomUUID())}`;
      await chrome.runtime.sendMessage({ type: "note", id: name, text });
    }
  }, ids);
  await one.sync();
  assert.ok(parts() > 1, `${parts()} parts`);
  await two.sync();
  assert.deepEqual((await two.state()).notes, (await one.state()).notes);
  await one.panel.evaluate(async (names) => {
    for (const name of names) await chrome.runtime.sendMessage({ type: "note", id: name, text: "" });
  }, ids);
  await one.sync();
  assert.equal(parts(), 1);
  await two.sync();
});

test("a page with an endless address or a password in it does no harm", async () => {
  await one.panel.evaluate(async (origin) => {
    await chrome.tabs.create({ url: `${origin}/page/long?${"x".repeat(9_000)}`, active: false });
    await chrome.tabs.create({
      url: `${origin}/page/login`.replace("//", "//someone:secret@"), active: false,
    });
    await new Promise((done) => setTimeout(done, 1_000));
  }, web.origin);
  await one.sync();
  await two.sync();
  const text = JSON.stringify((await two.state()).others);
  assert.ok(text.includes("/page/login"));
  assert.doesNotMatch(text, /secret|xxxxx/);
});

test("a removed computer disconnects itself, keeps its tabs and stays away", async () => {
  const tabs = await two.tabs();
  const [id] = Object.keys((await one.state()).others);
  assert.equal((await one.ask({ type: "forget", computerId: id })).error, undefined);
  assert.deepEqual((await one.state()).others, {});
  await two.sync();
  assert.deepEqual(await two.panel.evaluate(() => chrome.storage.local.get()), {});
  await until(async () => (await two.tabs()).length === tabs.length, "tabs were lost");
  await one.sync();
  assert.deepEqual((await one.state()).others, {});
  assert.equal(await two.connect(), "");
  await one.sync();
  assert.equal(Object.keys((await one.state()).others).length, 1);
});

test("what is left from an earlier setup goes by itself", async () => {
  const id = "00000000-0000-4000-8000-000000000000";
  Object.assign(cloud.items, { "pc-constructor-0": "a 1 AAAA", [`pc-${id}-0`]: "a 1 AAAA" });
  await one.sync();
  const { error, unreadable } = await one.state();
  assert.deepEqual([error, unreadable], [null, []]);
  assert.ok(!Object.hasOwn(cloud.items, `pc-${id}-0`));
  assert.ok(Object.hasOwn(cloud.items, `pc-${await two.computerId()}-0`));
});

test("a computer with a newer Worktabs is shown, kept, and can be removed", async () => {
  const id = "00000000-0000-4000-8000-000000000000";
  const key = await one.panel.evaluate(async () => (await chrome.storage.local.get("account")).account.key);
  cloud.items[`pc-${id}-0`] = `a 1 ${await encrypt(key, `computer-${id}`, { format: 99 })}`;
  await one.sync();
  await one.sync();
  assert.equal((await one.state()).error, "newer");
  assert.deepEqual((await one.state()).unreadable, [id]);
  await one.popup();
  assert.ok(await one.panel.isVisible("#update"));
  await one.panel.click(".computer.bad");
  await one.panel.click(".computer.bad");
  await until(async () => (await one.state()).error === null, "still unreadable");
});

test("disconnecting takes the data out of Chrome sync, the last computer all of it", async () => {
  assert.equal((await two.ask({ type: "disconnect" })).error, undefined);
  await one.sync();
  assert.deepEqual((await one.state()).others, {});
  assert.equal((await one.ask({ type: "disconnect" })).error, undefined);
  assert.deepEqual(cloud.items, {});
});

test("two computers set up apart from each other: one is asked for the passphrase", async () => {
  await two.exchange();
  cloud.down = true;
  assert.equal(await one.connect(), "");
  assert.equal(await two.connect("not the same phrase"), "");
  cloud.down = false;
  await one.exchange();
  await two.sync();
  assert.equal((await two.state()).error, "passphrase");
  assert.equal(await two.connect(), "");
  await two.sync();
  await one.sync();
  assert.equal(Object.keys((await one.state()).others).length, 1);
});

test("two computers set up apart with the same passphrase find together", async () => {
  await two.ask({ type: "disconnect" });
  await one.sync();
  await one.ask({ type: "disconnect" });
  await two.exchange();
  assert.deepEqual(cloud.items, {});
  cloud.down = true;
  assert.equal(await one.connect(), "");
  assert.equal(await two.connect(), "");
  cloud.down = false;
  await one.exchange();
  await until(async () => {
    await two.sync();
    await one.sync();
    return Object.keys((await one.state()).others).length === 1;
  }, "they do not see each other");
  assert.equal((await two.state()).error, null);
  await two.sync();
  // No longer needed, so no longer kept.
  assert.deepEqual(await two.panel.evaluate(() => chrome.storage.session.get("passphrase")), {});
});

test("a forgotten passphrase is no dead end, and costs no tabs", async () => {
  const tabs = await two.tabs();
  await two.ask({ type: "disconnect" });
  await two.panel.goto(`chrome-extension://${two.id}/setup.html`);
  await two.panel.waitForSelector("#form.joining");
  if (shots) await two.panel.screenshot({ path: join(shots, "setup-joining.png") });
  await two.panel.click("#startOver");
  await two.panel.click("#startOver");
  await two.panel.waitForSelector("#form:not(.joining)");
  // The other computer hears of it first, and does not bring the old data back.
  await two.exchange();
  await one.exchange();
  await one.ask({ type: "sync" });
  assert.equal((await one.state()).error, "passphrase");
  await two.exchange();
  assert.deepEqual(cloud.items, { index: "" });
  if (shots) await two.panel.screenshot({ path: join(shots, "setup-new.png") });
  assert.equal(await two.connect("a new and longer phrase"), "");
  await one.sync();
  assert.equal((await one.state()).error, "passphrase");
  assert.equal(await one.connect("a new and longer phrase"), "");
  await two.sync();
  assert.equal(Object.keys((await two.state()).others).length, 1);
  assert.deepEqual(await two.tabs(), tabs);
});

test("the settings show how to add a computer until there is one, then on request", async () => {
  await one.panel.goto(`chrome-extension://${one.id}/setup.html`);
  await one.panel.waitForSelector("#connected:not([hidden])");
  assert.equal(await one.panel.isVisible("#more li"), false);
  assert.equal(await one.panel.isVisible("#more summary"), true);
  await two.ask({ type: "disconnect" });
  await one.sync();
  await one.panel.waitForSelector("#more li");
  if (shots) await one.panel.screenshot({ path: join(shots, "setup-alone.png") });
  assert.equal(await two.connect("a new and longer phrase"), "");
  await one.sync();
  await one.panel.waitForSelector("#more li", { state: "hidden" });
});

test("computers with the same name can be told apart", async () => {
  await two.ask({ type: "disconnect" });
  await one.sync();
  two.name = one.name;
  assert.equal(await two.connect("a new and longer phrase"), "");
  await one.sync();
  assert.equal(Object.values((await one.state()).others)[0].name, "Desktop 2");
});

test("a new version is shown, and asked for without saying who asks", async () => {
  await until(() => web.askedForVersion.length > 0, "nobody asked for the version");
  await one.popup();
  await one.panel.waitForSelector("#update:visible");
  await one.sync();
  assert.ok(web.askedForVersion.every((said) => said === undefined));
  assert.ok(web.askedForVersion.length <= 10); // at most once for each time it connected
});
