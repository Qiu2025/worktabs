// Data in Chrome sync, and the notes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { decrypt, deriveKey, encrypt, newSalt } from "../extension/crypto.js";
import { cloud, connectBoth, one, two, until, useTwoComputers, web } from "./computers.js";

useTwoComputers(() => connectBoth("separate", "alpha"));

const NOBODY = "00000000-0000-4000-8000-000000000000";

test("files are padded, and other computers discard the padding", async () => {
  const { key, computerId } = await one.account();
  const [, , text] = cloud.items[`pc-${computerId}-0`].split(" ");
  assert.equal(typeof (await decrypt(key, `computer-${computerId}`, text)).pad, "string");
  await two.sync();
  assert.ok(!Object.hasOwn((await two.state()).others[computerId], "pad"));
});

test("notes are shared: adding, ticking, editing and deleting", async () => {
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
  await two.panel.check("[aria-label='buy milk'][type=checkbox]");
  await two.panel.fill("textarea[aria-label='call home']", "call mum");
  await two.panel.press("textarea[aria-label='call home']", "Enter");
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
  assert.equal(await two.panel.inputValue(".note textarea"), "call mum");
});

test("data lost from Chrome sync is written again and closes nothing", async () => {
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

test("exceeding the Chrome sync limit is reported, and syncing resumes once there is room", async () => {
  const names = Array.from({ length: 20 }, (_, i) => `other-${i + 10}`);
  await one.panel.evaluate(async (list) => {
    const { sync } = chrome.storage;
    for (const name of list) {
      const left = sync.QUOTA_BYTES - await sync.getBytesInUse(null) - name.length - 2;
      if (left > 0) await sync.set({ [name]: "x".repeat(Math.min(left, 8_000)) });
    }
  }, names);
  // More than a file can shrink by having shorter padding.
  await one.open(`much?${Array.from({ length: 30 }, () => crypto.randomUUID())}`);
  await one.open("eta");
  await one.ask({ type: "sync" });
  assert.equal((await one.state()).error, "large");
  // Data arrives right after a write. The next write waits, and the data is still
  // too large.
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

test("a file with many parts arrives complete and leaves no old parts behind", async () => {
  const id = await one.computerId();
  const parts = () => Object.keys(cloud.items).filter((name) => name.startsWith(`pc-${id}-`)).length;
  // Random text, because anything else would shrink when compressed.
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

test("a page with a very long address or a password in it does no harm", async () => {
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

test("a removed computer disconnects itself, keeps its tabs and stays removed", async () => {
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

test("data left over from an earlier setup is cleaned up", async () => {
  const id = NOBODY;
  Object.assign(cloud.items, { "pc-constructor-0": "a 1 AAAA", [`pc-${id}-0`]: "a 1 AAAA" });
  await one.sync();
  const { error, unreadable } = await one.state();
  assert.deepEqual([error, unreadable], [null, []]);
  assert.ok(!Object.hasOwn(cloud.items, `pc-${id}-0`));
  assert.ok(Object.hasOwn(cloud.items, `pc-${await two.computerId()}-0`));
});

test("a computer with a newer version is shown, kept and can be removed", async () => {
  const id = NOBODY;
  const key = await one.panel.evaluate(async () => (await chrome.storage.local.get("account")).account.key);
  cloud.items[`pc-${id}-0`] = `a 1 ${await encrypt(key, `computer-${id}`, { format: 99 })}`;
  await one.sync();
  await one.sync();
  assert.equal((await one.state()).error, "newer");
  assert.deepEqual((await one.state()).unreadable, [id]);
  await one.popup();
  await one.panel.waitForSelector("#update:visible");
  await one.panel.click(".computer.bad"); // opens the settings, where it can be removed
  const bin = one.panel.locator("#computerList li", { hasText: "Unknown computer" }).locator("button");
  await bin.click();
  await one.panel.waitForSelector("#computerList .armed");
  await one.panel.waitForTimeout(600); // avoids a double-click
  await bin.click();
  await until(async () => (await one.state()).error === null, "the error was not cleared");
});

// The computer removed above never existed, so its removal notice stays. A lost
// computer has to read its notice even if all others have disconnected.
const LEFT = [`removed-${NOBODY}`];

test("disconnecting deletes the computer's data from Chrome sync, and the last one deletes all of it", async () => {
  assert.equal((await two.ask({ type: "disconnect" })).error, undefined);
  await one.sync();
  assert.deepEqual((await one.state()).others, {});
  assert.equal((await one.ask({ type: "disconnect" })).error, undefined);
  assert.deepEqual(Object.keys(cloud.items), LEFT);
});

test("a forgotten passphrase can be reset without losing tabs", async () => {
  for (const computer of [one, two]) assert.equal(await computer.connect(), "");
  const tabs = await two.tabs();
  await two.ask({ type: "disconnect" });
  await two.openSetup();
  await two.panel.waitForSelector("#form:not([hidden])");
  await two.panel.fill("#name", two.name);
  await two.panel.click("#connect");
  await two.panel.click("#usePassphrase");
  await two.panel.click("#reset");
  await two.panel.click("#reset");
  await two.panel.waitForSelector("#secret", { state: "hidden" });
  // The other computer sees the reset first and doesn't restore the old data.
  await two.exchange();
  await one.exchange();
  await one.ask({ type: "sync" });
  assert.equal((await one.state()).error, "passphrase");
  await two.exchange();
  assert.equal(cloud.items.index, "");
  assert.deepEqual(Object.keys(cloud.items).sort(), ["index", ...LEFT]);
  await two.panel.click("#connect");
  await two.panel.waitForSelector("#connected:not([hidden])");
  await two.sync();
  await one.sync();
  assert.equal((await one.state()).error, "passphrase");
  // It asked to join automatically and kept its name.
  assert.equal((await two.answer("approve")).name, one.name);
  await one.exchange();
  await until(async () => (await one.state()).sent, "joining did not continue");
  await one.sync();
  await two.sync();
  assert.equal(Object.keys((await two.state()).others).length, 1);
  assert.deepEqual(await two.tabs(), tabs);
});

test("computers with the same name can be told apart", async () => {
  await two.ask({ type: "disconnect" });
  await one.sync();
  two.name = one.name;
  assert.equal(await two.connect(), "");
  await one.sync();
  assert.equal(Object.values((await one.state()).others)[0].name, "Desktop 2");
});

test("a new version is shown, and the check doesn't identify the user", async () => {
  await until(() => web.askedForVersion.length > 0, "the version was not checked");
  await one.popup();
  await one.panel.waitForSelector("#update:visible");
  await one.sync();
  assert.ok(web.askedForVersion.every((said) => said === undefined));
  assert.ok(web.askedForVersion.length <= 10); // at most once per connection
});

for (const way of ["disconnecting", "resetting"]) {
  test(`a lost computer disconnects itself even after the others were set up again by ${way}`, async () => {
    const tabs = await two.tabs();
    // It stays offline until all of this is done.
    await one.ask({ type: "forget", computerId: await two.computerId() });
    await one.ask({ type: "disconnect" });
    if (way === "resetting") await one.ask({ type: "reset" });
    assert.equal(await one.connect(), "");
    const { index } = cloud.items;
    await two.sync();
    assert.deepEqual(await two.panel.evaluate(() => chrome.storage.local.get()), {});
    await until(async () => (await two.tabs()).length === tabs.length, "tabs were lost");
    assert.equal(cloud.items.index, index);
    await one.sync();
    const { error, others } = await one.state();
    assert.deepEqual([error, others], [null, {}]);
    assert.deepEqual(Object.keys(cloud.items).filter((name) => name.startsWith("removed-")), LEFT);
    assert.equal(await two.connect(), "");
    await one.sync();
    assert.equal(Object.keys((await one.state()).others).length, 1);
  });
}

test("removal notices from another passphrase do no harm and don't pile up", async () => {
  const other = await deriveKey("another passphrase", newSalt());
  const ids = [await one.computerId(), await two.computerId(), ...Array.from({ length: 40 }, () => crypto.randomUUID())];
  for (const id of ids) cloud.items[`removed-${id}`] = await encrypt(other, `removed-${id}`, { removed: true });
  for (const computer of [one, two, one]) {
    await computer.sync();
    const { error, others } = await computer.state();
    assert.deepEqual([error, Object.keys(others).length], [null, 1]);
  }
  const latest = [];
  for (let i = 0; i < 3; i++) {
    latest.push(crypto.randomUUID());
    assert.equal((await one.ask({ type: "forget", computerId: latest[i] })).error, undefined);
  }
  const names = Object.keys(cloud.items).filter((name) => name.startsWith("removed-"));
  assert.equal(names.length, 20);
  for (const id of latest) assert.ok(names.includes(`removed-${id}`));
  for (const name of names) delete cloud.items[name];
  cloud.items[LEFT[0]] = "AAAA";
  for (const computer of [one, two]) await computer.sync();
});
