// Connecting and both ways of syncing.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { cloud, one, shots, two, until, useTwoComputers, web } from "./computers.js";

useTwoComputers();

test("each computer connects", async () => {
  await one.open("alpha");
  await one.open("both");
  await two.open("both");
  await two.open("beta");
  assert.equal(await one.connect(), "");
  assert.equal(await two.connect(), "");
});

test("separate tabs: the other computer's are listed, and nothing opens by itself", async () => {
  await one.sync();
  const [other] = Object.values((await one.state()).others);
  assert.equal(other.name, "Laptop");
  assert.deepEqual(other.tabs.map((tab) => tab.title).sort(), ["Page beta", "Page both"]);
  assert.deepEqual(await one.tabs(), ["alpha", "both"]);
  await one.shot("separate");
  await one.shot("separate-dark", "dark");
});

test("the tab used last on the other computer comes first", async () => {
  const first = async () => {
    // As if the last upload was a while ago; this alone is sent only now and then.
    const { sent } = await two.state();
    await two.patch("local", "state", { sent: { ...sent, at: 0 } });
    await two.sync();
    await one.sync();
    await one.popup();
    await one.panel.waitForSelector("#list .tab:not(.all)");
    return one.panel.textContent("#list .tab:not(.all)");
  };
  for (const name of ["both", "beta", "both"]) {
    await two.onTab(name, "update", { active: true });
    // A round that was already running may undo the change to `sent`.
    await until(async () => await first() === `Page ${name}`, `${name} is not first`);
  }
});

test("Chrome sync holds no address, title or name that can be read", () => {
  const names = Object.keys(cloud.items);
  assert.equal(names.filter((name) => /^pc-[0-9a-f-]{36}-0$/.test(name)).length, 2);
  assert.ok(names.every((name) => ["index", "door"].includes(name) || name.startsWith("pc-")));
  assert.doesNotMatch(JSON.stringify(cloud.items), /page|alpha|127\.0|Desktop|Laptop|correct horse/i);
});

test("nothing is written while nothing changes", async () => {
  await one.sync();
  await two.sync();
  const { writes } = cloud;
  await one.sync();
  await two.sync();
  assert.equal(cloud.writes, writes);
});

test("same tabs: both end up with all of them, not loaded until looked at", async () => {
  web.visits.length = 0;
  await one.popup();
  await one.panel.click("#mirrored");
  if (shots) {
    await one.panel.waitForTimeout(500);
    await one.panel.screenshot({ path: join(shots, "explain.png") });
  }
  await one.panel.click("#mirrorYes");
  await until(async () => (await one.state()).mode.value === "same", "mode did not change");
  await one.sync();
  await two.sync();
  await one.sync();
  assert.deepEqual(await one.tabs(), ["alpha", "beta", "both"]);
  assert.deepEqual(await two.tabs(), ["alpha", "beta", "both"]);
  assert.deepEqual(web.visits, []);

  await two.onTab("alpha", "update", { active: true });
  await until(() => web.visits.includes("alpha"), "the waiting tab did not load");
});

test("same tabs: closing, opening and moving on follow", async () => {
  await one.onTab("both", "close");
  await one.open("gamma");
  await one.onTab("alpha", "update", { url: `${web.origin}/page/alpha-next` });
  await one.sync();
  await two.sync();
  assert.deepEqual(await two.tabs(), ["alpha-next", "beta", "gamma"]);
  assert.deepEqual(await one.tabs(), ["alpha-next", "beta", "gamma"]);
  await two.shot("same");
});

const order = (computer) => computer.panel.evaluate(async () =>
  (await chrome.tabs.query({})).map((tab) =>
    decodeURIComponent(tab.pendingUrl || tab.url).match(/\/page\/([\w-]+)/)?.[1]).filter(Boolean));

test("same tabs: the order follows, both ways, with an unshared tab in between", async () => {
  assert.deepEqual(await order(two), await order(one));
  await one.onTab("gamma", "move", { index: 0 });
  await one.sync();
  await two.sync();
  assert.equal((await order(one))[0], "gamma");
  assert.deepEqual(await order(two), await order(one));
  await two.onTab("beta", "move", { index: 0 });
  await two.sync();
  await one.sync();
  assert.equal((await order(two))[0], "beta");
  assert.deepEqual(await order(one), await order(two));
  const { writes } = cloud;
  await two.sync();
  await one.sync();
  await two.sync();
  assert.equal(cloud.writes, writes);
  // Also what is moved while a sync is running.
  await two.worker.evaluate(() => {
    const { queryState } = chrome.idle;
    chrome.idle.queryState = async (seconds) => {
      chrome.idle.queryState = queryState;
      const tabs = await chrome.tabs.query({});
      await chrome.tabs.move(tabs.find((tab) => decodeURIComponent(tab.url).includes("/page/gamma")).id, { index: 0 });
      return queryState.call(chrome.idle, seconds);
    };
  });
  await two.sync();
  assert.equal((await order(two))[0], "gamma");
  await one.sync();
  assert.deepEqual(await order(one), await order(two));
});

test("same tabs: an order that cannot be taken over yet is not undone", async () => {
  // Chrome refuses to move any tab while the user drags one.
  const drag = (computer, on) => computer.worker.evaluate((value) => {
    globalThis.realMove ??= chrome.tabs.move;
    chrome.tabs.move = value ? () => Promise.reject(new Error("Tabs cannot be edited right now")) : globalThis.realMove;
  }, on);
  const before = await order(two);
  await drag(two, true);
  await one.onTab(before.at(-1), "move", { index: 0 });
  await one.sync();
  const wanted = await order(one);
  assert.notDeepEqual(wanted, before);
  for (const computer of [two, two, one]) await computer.sync();
  assert.deepEqual(await order(two), before);
  assert.deepEqual(await order(one), wanted);
  await drag(two, false);
  await two.sync();
  await one.sync();
  assert.deepEqual(await order(two), wanted);
  assert.deepEqual(await order(one), wanted);
});

test("same tabs: a change arrives without anyone asking", async () => {
  await one.open("delta");
  await until(async () => (await one.state()).sent?.digest.includes("delta"), "not sent by itself");
}, { timeout: 40_000 });

test("same tabs: what happens offline is kept, shown, and catches up", async () => {
  await two.sync();
  cloud.down = true;
  await two.onTab("beta", "close");
  await one.open("epsilon");
  await one.sync();
  await two.sync();
  assert.deepEqual(await one.tabs(), ["alpha-next", "beta", "delta", "epsilon", "gamma"]);
  await one.context.setOffline(true);
  await one.popup();
  await one.panel.waitForSelector("#problem:has-text('Offline')");
  await one.shot("offline");
  await one.context.setOffline(false);
  await one.panel.waitForSelector("#problem", { state: "hidden" });

  cloud.down = false;
  await one.sync();
  await two.sync();
  await one.sync();
  assert.deepEqual(await one.tabs(), ["alpha-next", "delta", "epsilon", "gamma"]);
  assert.deepEqual(await two.tabs(), ["alpha-next", "delta", "epsilon", "gamma"]);
});

test("same tabs: a damaged file is reported and closes nothing", async () => {
  const name = `pc-${await two.computerId()}-0`;
  const good = cloud.items[name];
  cloud.items[name] = "damaged 1 AAAA";
  await one.sync();
  assert.equal((await one.state()).error, "unreadable");
  assert.equal(await one.badge(), "!");
  assert.deepEqual(await one.tabs(), ["alpha-next", "delta", "epsilon", "gamma"]);
  await one.shot("problem");
  cloud.items[name] = good;
  await one.sync();
  assert.equal((await one.state()).error, null);
  assert.equal(await one.badge(), "");
});

test("same tabs: a file of which only a part has arrived changes nothing", async () => {
  const name = `pc-${await two.computerId()}-0`;
  const good = cloud.items[name];
  cloud.items[name] = "half 2 AAAA";
  await one.sync();
  const { error, others, unreadable } = await one.state();
  assert.deepEqual([error, unreadable, Object.keys(others).length], [null, [], 1]);
  assert.deepEqual(await one.tabs(), ["alpha-next", "delta", "epsilon", "gamma"]);
  cloud.items[name] = good;
});

test("same tabs: a closed tab can be brought back", async () => {
  await one.popup();
  await one.panel.click("#showClosed");
  await one.panel.click("#closed .tab:has-text('beta')");
  await until(async () => (await one.tabs()).includes("beta"), "did not reopen");
  await one.sync();
  await two.sync();
  assert.ok((await two.tabs()).includes("beta"));
});

test("disconnecting loads the waiting tabs a few at a time", async () => {
  const names = Array.from({ length: 9 }, (_, i) => `slow-${i}`);
  await Promise.all(names.map((name) => one.open(name)));
  await one.sync();
  await two.sync();
  const tabs = await two.tabs();
  assert.ok(names.every((name) => tabs.includes(name)));
  web.most = 0;
  assert.equal((await two.ask({ type: "disconnect" })).error, undefined);
  assert.ok(web.most > 0 && web.most <= 4, `${web.most} at once`);
  assert.deepEqual(await two.tabs(), tabs);
  assert.equal(await two.panel.evaluate(async () =>
    (await chrome.tabs.query({})).filter((tab) => tab.url.includes("waiting.html")).length), 0);
});
