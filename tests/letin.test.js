// Letting another computer in, and the setup page around it.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { deriveKey, makeProof, newPair, newSalt } from "../extension/crypto.js";
import { findDoor, makeAsk, openDoor } from "../extension/door.js";
import { isGenerated } from "../extension/passphrase.js";
import { cloud, one, shots, two, until, useTwoComputers } from "./computers.js";

useTwoComputers();

const letters = () => Object.keys(cloud.items).filter((name) => /^(ask|let)-/.test(name));
const joining = (computer) => computer.panel.evaluate(async () => (await chrome.storage.local.get("joining")).joining);
const others = async (computer) => Object.values((await computer.state()).others).map(({ name }) => name);
const seen = (id) => two.panel.waitForSelector(`#${id}:not([hidden])`);

// The page shows that it waits a moment before the request is written.
async function requested() {
  await seen("waiting");
  await until(() => two.panel.evaluate(async () => {
    const { joining } = await chrome.storage.local.get("joining");
    return `ask-${joining.id}` in await chrome.storage.sync.get(null);
  }), "the request was not written");
  await two.exchange();
}

async function shoot(computer, name) {
  if (!shots) return;
  for (const colorScheme of ["dark", "light"]) {
    await computer.panel.emulateMedia({ colorScheme });
    await computer.panel.screenshot({ path: join(shots, `setup-${name}-${colorScheme}.png`) });
  }
}

// On the second computer, up to the code.
async function askIn() {
  await two.exchange();
  await two.openSetup();
  await seen("form");
  await two.panel.fill("#name", "Laptop");
  await two.panel.click("#connect");
  await requested();
}

async function bothAlone() {
  for (const computer of [two, one, two]) {
    await computer.exchange();
    await computer.ask({ type: "disconnect" });
  }
  assert.deepEqual(cloud.items, {});
}

// What is there never tells the storage anything, whoever is waiting for what.
async function assertSecret() {
  const { key, passphrase } = await one.account();
  const text = JSON.stringify(cloud.items);
  assert.ok(isGenerated(passphrase));
  for (const secret of [key, passphrase, "Desktop", "Laptop"]) assert.ok(!text.includes(secret), secret);
}

test("the first computer needs nothing but a name", async () => {
  await one.openSetup();
  await one.panel.waitForSelector("#form:not([hidden])");
  assert.equal(await one.panel.inputValue("#name"), "");
  assert.equal(await one.panel.isVisible("#passphrase"), false);
  await shoot(one, "first");
  await one.panel.fill("#name", "  ");
  await one.panel.press("#name", "Enter");
  assert.equal(await one.panel.isVisible("#name:invalid"), true);
  assert.equal(await one.account(), undefined);
  await one.panel.fill("#name", " Desktop ");
  await one.panel.press("#name", "Enter");
  await one.panel.waitForSelector("#connected:not([hidden])");
  assert.equal((await one.account()).name, "Desktop");
  await shoot(one, "connected");
  // For a while after the browser started nothing is synced, nor answered.
  await until(async () => (await one.state()).sent, "nothing was sent");
  await one.exchange();
  await assertSecret();
});

test("as long as there is no other computer, the popup offers to add one", async () => {
  await one.popup();
  await one.panel.waitForSelector("#alone:not([hidden])");
  assert.equal(await one.panel.isVisible("#computers"), false);
  await one.panel.click("#addFirst"); // goes to the page that is still open from the start
  await until(() => one.panel.evaluate(async () =>
    (await chrome.tabs.query({ active: true })).some(({ url }) => url.endsWith("/setup.html"))), "no page to add one");
  await one.panel.bringToFront();
  // Nothing but the field: no empty space where notes would be.
  await one.panel.click("#showNotes");
  const { bottom, height } = await one.panel.evaluate(() => ({
    bottom: document.querySelector("#add").getBoundingClientRect().bottom,
    height: document.body.getBoundingClientRect().height,
  }));
  assert.ok(height - bottom < 20, `${height - bottom}px are empty`);
  await one.openSetup();
});

test("another one is let in with one press, and connects by itself", async () => {
  await askIn();
  const { id, code } = await joining(two);
  assert.equal((await two.panel.textContent("#code")).replace(/\s/g, ""), code);
  await shoot(two, "waiting");
  await assertSecret();
  await one.sync();
  const { asking } = await one.state();
  assert.deepEqual(asking.map((ask) => [ask.id, ask.name, ask.code]), [[id, "Laptop", code]]);
  assert.equal(await one.badge(), "1");

  await one.popup();
  assert.equal((await one.panel.textContent("#asking strong")).replace(/\s/g, ""), code);
  await shoot(one, "asked");
  await one.panel.click("#asking .primary");
  await one.panel.waitForSelector("#asking .added");
  await until(async () => await one.badge() === "", "the badge stays");
  await one.exchange();
  assert.deepEqual((await one.state()).asking, []);
  await assertSecret();
  await two.exchange(); // nobody asks it to go on
  await seen("success");
  await until(async () => (await two.state()).sent, "it did not go on");
  assert.equal((await two.account()).passphrase, (await one.account()).passphrase);
  assert.equal(await joining(two), undefined);
  await two.sync();
  await one.sync();
  assert.deepEqual([await others(one), await others(two)], [["Laptop"], ["Desktop"]]);
  assert.deepEqual(letters(), []);
  // Both sides are told that it worked.
  await one.panel.waitForSelector("#asking .added.done");
  assert.equal(await one.panel.textContent("#asking"), "“Laptop” is connected");
  await shoot(one, "added");
  await until(async () => !(await one.state()).admitted, "told again and again");
  await shoot(two, "success");
  assert.equal(await two.panel.textContent("#title"), "This computer is connected");
  await two.openSetup();
  await seen("connected");
});

test("the page that opened first is enough to add another one", async () => {
  await two.ask({ type: "disconnect" });
  await one.sync();
  await one.openSetup();
  await one.panel.waitForSelector("#connected:not([hidden])");
  await askIn();
  await one.sync();
  await one.panel.waitForSelector("#asking strong");
  assert.equal(await one.panel.isVisible("#connected"), false);
  await shoot(one, "request");
  await one.panel.click("#asking .primary");
  await one.panel.waitForSelector("#asking .busy");
  await shoot(one, "adding");
  await one.exchange();
  await two.exchange();
  await seen("success");
  await until(async () => (await two.state()).sent, "nothing was sent");
  await two.exchange();
  await one.sync();
  await one.panel.waitForSelector("#success:not([hidden])");
  assert.equal(await one.panel.textContent("#title"), "“Laptop” is connected");
  await shoot(one, "finished");
  const closed = one.panel.waitForEvent("close");
  // The page may be gone before the click has come to its end.
  await Promise.all([closed, one.panel.click("#done").catch(() => {})]);
  one.panel = await one.context.newPage();
  await one.popup();
});

test("one that is turned away says so, and may ask again or stop", async () => {
  await two.ask({ type: "disconnect" });
  await askIn();
  await one.answer("turnAway");
  assert.deepEqual((await one.state()).asking, []);
  await two.exchange();
  await seen("problem");
  assert.match(await two.panel.textContent("#problem"), /declined/);
  await shoot(two, "turned-away");
  assert.equal(await two.account(), undefined);
  await two.sync();
  assert.deepEqual(letters(), []);

  await two.panel.click("#connect");
  await requested();
  assert.equal(await two.panel.isVisible("#problem"), false);
  await one.sync();
  assert.equal((await one.state()).asking.length, 1);
  await two.panel.click("#cancel");
  await seen("form");
  await two.exchange();
  await one.sync();
  assert.deepEqual([letters(), (await one.state()).asking], [[], []]);
});

test("the answer may come after the browser was closed", async () => {
  await askIn();
  const { code } = await joining(two);
  await two.stop();
  assert.equal((await one.answer("letIn")).code, code);
  await two.start();
  await two.exchange();
  await until(async () => (await two.state())?.sent, "it did not go on");
  await two.sync();
  await one.sync();
  assert.deepEqual(await others(one), ["Laptop"]);
});

test("the passphrase does instead, when no other computer is at hand", async () => {
  await two.ask({ type: "disconnect" });
  await askIn();
  await two.panel.click("#usePassphrase");
  await seen("secret");
  await shoot(two, "passphrase");
  await two.panel.fill("#passphrase", "not the same phrase");
  await two.panel.click("#connect");
  await seen("problem");
  assert.match(await two.panel.textContent("#problem"), /Incorrect passphrase/);
  await two.panel.click("#cancel");
  await seen("waiting");
  await two.panel.click("#usePassphrase");
  await two.panel.fill("#passphrase", (await one.account()).passphrase);
  await two.panel.press("#passphrase", "Enter");
  await seen("success");
  await two.sync();
  assert.deepEqual(letters(), []);
});

test("nothing anyone leaves there does harm, and it does not stay", async () => {
  await two.ask({ type: "disconnect" });
  await askIn();
  const { id } = await joining(two);
  const { door } = cloud.items;
  const strange = ["7", "null", "{}", '{"pub":"AAAA","name":"AAAA"}'].map((text) => [crypto.randomUUID(), text]);
  for (const [other, text] of strange) {
    Object.assign(cloud.items, { [`ask-${other}`]: text, [`let-${other}`]: text });
    delete cloud.items[`let-${strange[1][0]}`];
  }
  Object.assign(cloud.items, { [`let-${id}`]: "AAAA", "ask-constructor": "{}", "let-": 7 });
  await one.sync();
  await two.sync();
  assert.equal(cloud.items[`let-${id}`], undefined);
  await one.sync();
  let { asking, error } = await one.state();
  assert.deepEqual([asking.map((ask) => ask.id), error], [[id], null]);

  // More than anyone could want.
  const pub = await findDoor(door);
  for (let i = 0; i < 7; i++) {
    const asker = { id: crypto.randomUUID(), name: `Computer ${i}`, door: pub, ...await newPair() };
    cloud.items[`ask-${asker.id}`] = await makeAsk(asker);
  }
  await one.sync();
  assert.equal((await one.state()).asking.length, 5);

  // A day later all of it goes, but who is still waiting asks on.
  await until(async () => {
    const { letters: known } = await one.state();
    await one.patch("local", "state", { letters: Object.fromEntries(Object.keys(known).map((name) => [name, 1])) });
    await one.sync();
    return letters().length === 2; // a round that was already running may undo the change
  }, "it is still there");
  assert.deepEqual(letters(), ["ask-constructor", "let-"]);
  for (const name of letters()) delete cloud.items[name];
  await two.sync();

  // The door is put back, and asked at anew.
  cloud.items.door = '{"pub":"AAAA"}';
  await one.sync();
  assert.ok(await openDoor((await one.account()).key, cloud.items.door));
  await two.sync();
  assert.equal((await one.answer("letIn")).name, "Laptop");
  await two.exchange();
  await seen("success");
});

test("two computers set up apart from each other: one asks by itself, and loses nothing", async () => {
  await bothAlone();
  await two.open("mine");
  cloud.down = true;
  for (const computer of [one, two]) assert.equal(await computer.connect(), "");
  await two.ask({ type: "note", id: "n", text: "buy milk" });
  await two.openSetup();
  await seen("connected");
  cloud.down = false;
  await one.exchange();
  await two.sync();
  await seen("waiting");
  assert.equal(await two.panel.isVisible("#cancel"), false);
  assert.equal(await two.badge(), "!");
  await two.exchange();
  await one.answer("turnAway");
  await two.sync();
  await two.sync();
  await seen("form"); // it does not insist
  assert.deepEqual([await two.panel.inputValue("#name"), letters()], ["Laptop", []]);
  await two.panel.click("#connect");
  await requested();
  await one.answer("letIn");
  await two.exchange();
  await seen("success");
  await two.sync();
  await one.sync();
  assert.deepEqual([await others(one), await others(two)], [["Laptop"], ["Desktop"]]);
  assert.equal((await one.state()).notes.n.text, "buy milk");
  assert.deepEqual(await two.tabs(), ["mine"]);
  assert.equal(await two.badge(), "");
});

test("those with an older version are joined with their passphrase, which is not kept", async () => {
  await bothAlone();
  const salt = newSalt();
  const chosen = "passwordpassword";
  const index = JSON.stringify({ salt, proof: await makeProof(await deriveKey(chosen, salt)) });
  cloud.items.index = index;
  await two.exchange();
  await two.openSetup();
  await seen("secret");
  assert.equal(await two.connect(chosen), "");
  const stored = () => two.panel.evaluate(async () => JSON.stringify(
    [await chrome.storage.local.get(), await chrome.storage.session.get(), await chrome.storage.sync.get()]));
  assert.ok(!(await stored()).includes(chosen));
  assert.equal(cloud.items.index, index);
  // From then on it can let others in.
  assert.equal(await one.connect(), "");
  await one.sync();
  assert.deepEqual(await others(one), ["Laptop"]);
  assert.equal((await one.account()).passphrase, undefined);
});
