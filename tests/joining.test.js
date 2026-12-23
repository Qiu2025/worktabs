// Approving new computers, and the setup page.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { deriveKey, makeProof, newPair, newSalt } from "../extension/crypto.js";
import { findJoinKey, makeRequest, openJoinKey } from "../extension/approval.js";
import { isGenerated } from "../extension/passphrase.js";
import { cloud, one, shots, two, until, useTwoComputers } from "./computers.js";

useTwoComputers();

const messages = () => Object.keys(cloud.items).filter((name) => /^(request|reply)-/.test(name));
const joining = (computer) => computer.panel.evaluate(async () => (await chrome.storage.local.get("joining")).joining);
const others = async (computer) => Object.values((await computer.state()).others).map(({ name }) => name);
const seen = (id) => two.panel.waitForSelector(`#${id}:not([hidden])`);

// The page shows that it is waiting slightly before the request is written.
async function requested() {
  await seen("waiting");
  await until(() => two.panel.evaluate(async () => {
    const { joining } = await chrome.storage.local.get("joining");
    return `request-${joining.id}` in await chrome.storage.sync.get(null);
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

// Requests to join on the second computer and waits for the code.
async function requestToJoin() {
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

// The stored items never contain readable data at any stage.
async function assertSecret() {
  const { key, passphrase } = await one.account();
  const text = JSON.stringify(cloud.items);
  assert.ok(isGenerated(passphrase));
  for (const secret of [key, passphrase, "Desktop", "Laptop"]) assert.ok(!text.includes(secret), secret);
}

test("the first computer only needs a name", async () => {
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
  // Right after a browser start, nothing is synced or answered.
  await until(async () => (await one.state()).sent, "nothing was sent");
  await one.exchange();
  await assertSecret();
});

test("the popup offers to add a computer as long as there is only one", async () => {
  await one.popup();
  await one.panel.waitForSelector("#alone:not([hidden])");
  assert.equal(await one.panel.isVisible("#computers"), false);
  await one.panel.click("#addFirst"); // switches to the setup page, which is still open
  await until(() => one.panel.evaluate(async () =>
    (await chrome.tabs.query({ active: true })).some(({ url }) => url.endsWith("/setup.html"))), "the setup page did not open");
  await one.panel.bringToFront();
  // Only the input field, without empty space for notes.
  await one.panel.click("#showNotes");
  const { bottom, height } = await one.panel.evaluate(() => ({
    bottom: document.querySelector("#add").getBoundingClientRect().bottom,
    height: document.body.getBoundingClientRect().height,
  }));
  assert.ok(height - bottom < 20, `${height - bottom}px are empty`);
  await one.openSetup();
});

test("another computer is approved with one click and connects by itself", async () => {
  await requestToJoin();
  const { id, code } = await joining(two);
  assert.equal((await two.panel.textContent("#code")).replace(/\s/g, ""), code);
  await shoot(two, "waiting");
  await assertSecret();
  await one.sync();
  const { joinRequests } = await one.state();
  assert.deepEqual(joinRequests.map((ask) => [ask.id, ask.name, ask.code]), [[id, "Laptop", code]]);
  assert.equal(await one.badge(), "1");

  await one.popup();
  assert.equal((await one.panel.textContent("#joinRequests strong")).replace(/\s/g, ""), code);
  await shoot(one, "asked");
  await one.panel.click("#joinRequests .primary");
  await one.panel.waitForSelector("#joinRequests .added");
  await until(async () => await one.badge() === "", "the badge was not cleared");
  await one.exchange();
  assert.deepEqual((await one.state()).joinRequests, []);
  await assertSecret();
  await two.exchange(); // without any user action
  await seen("success");
  await until(async () => (await two.state()).sent, "joining did not continue");
  assert.equal((await two.account()).passphrase, (await one.account()).passphrase);
  assert.equal(await joining(two), undefined);
  await two.sync();
  await one.sync();
  assert.deepEqual([await others(one), await others(two)], [["Laptop"], ["Desktop"]]);
  assert.deepEqual(messages(), []);
  // Both computers show that it worked.
  await one.panel.waitForSelector("#joinRequests .added.done");
  assert.equal(await one.panel.textContent("#joinRequests"), "“Laptop” is connected");
  await shoot(one, "added");
  await until(async () => !(await one.state()).approved, "the confirmation was not cleared");
  await shoot(two, "success");
  assert.equal(await two.panel.textContent("#title"), "This computer is connected");
  await two.openSetup();
  await seen("connected");
});

test("another computer can be added from the page that opened after installation", async () => {
  await two.ask({ type: "disconnect" });
  await one.sync();
  await one.openSetup();
  await one.panel.waitForSelector("#connected:not([hidden])");
  await requestToJoin();
  await one.sync();
  await one.panel.waitForSelector("#joinRequests strong");
  assert.equal(await one.panel.isVisible("#connected"), false);
  await shoot(one, "request");
  await one.panel.click("#joinRequests .primary");
  await one.panel.waitForSelector("#joinRequests .busy");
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
  // The page may close before the click completes.
  await Promise.all([closed, one.panel.click("#done").catch(() => {})]);
  one.panel = await one.context.newPage();
  await one.popup();
});

test("a declined computer says so, and can ask again or stop", async () => {
  await two.ask({ type: "disconnect" });
  await requestToJoin();
  await one.answer("decline");
  assert.deepEqual((await one.state()).joinRequests, []);
  await two.exchange();
  await seen("problem");
  assert.match(await two.panel.textContent("#problem"), /declined/);
  await shoot(two, "turned-away");
  assert.equal(await two.account(), undefined);
  await two.sync();
  assert.deepEqual(messages(), []);

  await two.panel.click("#connect");
  await requested();
  assert.equal(await two.panel.isVisible("#problem"), false);
  await one.sync();
  assert.equal((await one.state()).joinRequests.length, 1);
  await two.panel.click("#cancel");
  await seen("form");
  await two.exchange();
  await one.sync();
  assert.deepEqual([messages(), (await one.state()).joinRequests], [[], []]);
});

test("the approval may arrive after the browser was closed", async () => {
  await requestToJoin();
  const { code } = await joining(two);
  await two.stop();
  assert.equal((await one.answer("approve")).code, code);
  await two.start();
  await two.exchange();
  await until(async () => (await two.state())?.sent, "joining did not continue");
  await two.sync();
  await one.sync();
  assert.deepEqual(await others(one), ["Laptop"]);
});

test("the passphrase works when no other computer is available", async () => {
  await two.ask({ type: "disconnect" });
  await requestToJoin();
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
  assert.deepEqual(messages(), []);
});

test("invalid requests do no harm and are cleaned up", async () => {
  await two.ask({ type: "disconnect" });
  await requestToJoin();
  const { id } = await joining(two);
  const { joinKey } = cloud.items;
  const strange = ["7", "null", "{}", '{"pub":"AAAA","name":"AAAA"}'].map((text) => [crypto.randomUUID(), text]);
  for (const [other, text] of strange) {
    Object.assign(cloud.items, { [`request-${other}`]: text, [`reply-${other}`]: text });
    delete cloud.items[`reply-${strange[1][0]}`];
  }
  Object.assign(cloud.items, { [`reply-${id}`]: "AAAA", "request-constructor": "{}", "reply-": 7 });
  await one.sync();
  await two.sync();
  assert.equal(cloud.items[`reply-${id}`], undefined);
  await one.sync();
  let { joinRequests, error } = await one.state();
  assert.deepEqual([joinRequests.map((ask) => ask.id), error], [[id], null]);

  // Far more requests than anyone would send.
  const pub = await findJoinKey(joinKey);
  for (let i = 0; i < 7; i++) {
    const asker = { id: crypto.randomUUID(), name: `Computer ${i}`, joinKey: pub, ...await newPair() };
    cloud.items[`request-${asker.id}`] = await makeRequest(asker);
  }
  await one.sync();
  assert.equal((await one.state()).joinRequests.length, 5);

  // A day later they are all removed, but a computer that is still waiting asks
  // again.
  await until(async () => {
    const { firstSeen: known } = await one.state();
    await one.patch("local", "state", { firstSeen: Object.fromEntries(Object.keys(known).map((name) => [name, 1])) });
    await one.sync();
    return messages().length === 2; // a sync that was already running may undo the change
  }, "old requests were not removed");
  assert.deepEqual(messages(), ["request-constructor", "reply-"]);
  for (const name of messages()) delete cloud.items[name];
  await two.sync();

  // The join key is recreated, and the request is sent again for the new one.
  cloud.items.joinKey = '{"pub":"AAAA"}';
  await one.sync();
  assert.ok(await openJoinKey((await one.account()).key, cloud.items.joinKey));
  await two.sync();
  assert.equal((await one.answer("approve")).name, "Laptop");
  await two.exchange();
  await seen("success");
});

test("if two computers are set up separately, one asks to join and loses nothing", async () => {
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
  await one.answer("decline");
  await two.sync();
  await two.sync();
  await seen("form"); // it doesn't keep joinRequests
  assert.deepEqual([await two.panel.inputValue("#name"), messages()], ["Laptop", []]);
  await two.panel.click("#connect");
  await requested();
  await one.answer("approve");
  await two.exchange();
  await seen("success");
  await two.sync();
  await one.sync();
  assert.deepEqual([await others(one), await others(two)], [["Laptop"], ["Desktop"]]);
  assert.equal((await one.state()).notes.n.text, "buy milk");
  assert.deepEqual(await two.tabs(), ["mine"]);
  assert.equal(await two.badge(), "");
});

test("computers with an older version can be joined with their passphrase, which isn't stored", async () => {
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
  // It can now approve other computers.
  assert.equal(await one.connect(), "");
  await one.sync();
  assert.deepEqual(await others(one), ["Laptop"]);
  assert.equal((await one.account()).passphrase, undefined);
});
