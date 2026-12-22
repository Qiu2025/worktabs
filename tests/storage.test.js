// What is kept on GitHub, and the list.
import assert from "node:assert/strict";
import { test } from "node:test";
import { connectBoth, github, one, PASSPHRASE, two, until, useTwoComputers } from "./computers.js";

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
  await one.panel.waitForFunction(() => document.querySelectorAll(".note").length === 1);
  await one.sync();
  await two.sync();
  await two.panel.waitForFunction(() => document.querySelectorAll(".note").length === 1);
  assert.equal(await two.panel.inputValue(".note input[type=text]"), "call mum");
});

test("the past goes: data moves to a new gist, and everyone follows", async () => {
  const [old] = github.gists.values();
  old.created_at = "2020-01-01T00:00:00.000Z";
  await one.open("eta");
  await one.sync();
  assert.equal(github.gists.size, 1);
  const [fresh] = github.gists.values();
  assert.notEqual(fresh.id, old.id);
  assert.deepEqual(Object.keys(fresh.files), Object.keys(old.files));
  await two.open("theta");
  await two.sync();
  await one.sync();
  assert.equal((await one.state()).error, null);
  const [other] = Object.values((await one.state()).others);
  assert.ok(other.tabs.some((tab) => tab.url.endsWith("/theta")));
});

test("a page with an endless address or a password in it does no harm", async () => {
  await one.panel.evaluate(async (origin) => {
    await chrome.tabs.create({ url: `${origin}/page/long?${"x".repeat(9_000)}`, active: false });
    await chrome.tabs.create({
      url: `${origin}/page/login`.replace("//", "//someone:secret@"), active: false,
    });
    await new Promise((done) => setTimeout(done, 1_000));
  }, github.origin);
  await one.sync();
  await two.sync();
  const text = JSON.stringify((await two.state()).others);
  assert.ok(text.includes("/page/login"));
  assert.doesNotMatch(text, /secret|xxxxx/);
});

test("a removed computer disconnects itself, keeps its tabs and stays away", async () => {
  const tabs = await two.tabs();
  const [id] = Object.keys((await one.state()).others);
  const [old] = github.gists.values();
  assert.equal((await one.ask({ type: "forget", computerId: id })).error, undefined);
  assert.deepEqual((await one.state()).others, {});
  assert.notEqual([...github.gists.keys()][0], old.id);
  await two.ask({ type: "sync" });
  assert.deepEqual(await two.panel.evaluate(() => chrome.storage.local.get()), {});
  await until(async () => (await two.tabs()).length === tabs.length, "tabs were lost");
  await one.sync();
  assert.deepEqual((await one.state()).others, {});
  assert.equal(await two.connect(), "");
  await one.sync();
  assert.equal(Object.keys((await one.state()).others).length, 1);
});

test("a foreign file is shown and can be removed", async () => {
  const [gist] = github.gists.values();
  gist.files["computer-constructor.txt"] = { content: "AAAA" };
  const id = "00000000-0000-4000-8000-000000000000";
  gist.files[`computer-${id}.txt`] = { content: "AAAA" };
  await one.sync();
  assert.deepEqual((await one.state()).unreadable, [id]);
  await one.popup();
  await one.panel.click(".computer.bad");
  await one.panel.click(".computer.bad");
  await until(async () => (await one.state()).error === null, "still unreadable");
});

test("disconnecting takes the data off GitHub, the last computer all of it", async () => {
  assert.deepEqual(await two.ask({ type: "disconnect" }), { value: false });
  await one.sync();
  assert.deepEqual((await one.state()).others, {});
  assert.deepEqual(await one.ask({ type: "disconnect" }), { value: false });
  assert.equal(github.gists.size, 0);
});

test("the settings copy a code for another computer", async () => {
  await one.context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await one.panel.goto(`chrome-extension://${one.id}/setup.html`);
  // The last test left nobody connected.
  await one.connect();
  await one.panel.reload();
  await one.panel.bringToFront();
  await one.panel.click("#invite");
  await one.panel.waitForFunction(() => document.querySelector("#invite").textContent.startsWith("Copied"));
  const code = await one.panel.evaluate(() => navigator.clipboard.readText());
  assert.match(code, /^worktabs-/);
  assert.match(await two.connect(PASSPHRASE, code.slice(0, -5)), /incomplete/);
});

test("a new version is shown, and asked for without the token", async () => {
  await until(() => github.askedForVersion.length > 0, "nobody asked for the version");
  await one.popup();
  await one.panel.waitForSelector("#update:visible");
  await one.sync();
  assert.ok(github.askedForVersion.every((token) => token === undefined));
  assert.ok(github.askedForVersion.length <= 4); // at most once for each time it connected
});
