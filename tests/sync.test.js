// Connecting and both ways of syncing.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { TOKEN } from "./github.js";
import { github, one, PASSPHRASE, shots, two, until, useTwoComputers } from "./computers.js";

useTwoComputers();

test("each computer connects, but not with a wrong token or passphrase", async () => {
  await one.open("alpha");
  await one.open("both");
  await two.open("both");
  await two.open("beta");
  assert.match(await one.connect(PASSPHRASE, "expired"), /rejected the token/);
  assert.equal(github.gists.size, 0);
  assert.equal(await one.connect(), "");
  assert.match(await two.connect("not the same phrase"), /Not the passphrase/);
  assert.equal(await two.connect(), "");
  assert.equal(github.gists.size, 1);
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
    await one.panel.waitForSelector("#list .tab");
    return one.panel.textContent("#list .tab");
  };
  for (const name of ["both", "beta", "both"]) {
    await two.onTab(name, "update", { active: true });
    assert.equal(await first(), `Page ${name}`);
  }
});

test("GitHub holds a secret gist without any address, title or name in it", () => {
  const [gist] = github.gists.values();
  assert.equal(gist.public, false);
  assert.equal(Object.keys(gist.files).length, 3);
  assert.doesNotMatch(JSON.stringify(gist), /page|alpha|127\.0|Desktop|Laptop|correct horse/i);
});

test("a token that stops working is not tried again and again", async () => {
  github.token = "another";
  await one.ask({ type: "sync" });
  assert.equal((await one.state()).error, "token");
  const { refused } = github;
  await one.ask({ type: "sync" });
  await one.ask({ type: "sync" });
  assert.equal(github.refused, refused);
  github.token = TOKEN;
  assert.equal(await one.connect(), "");
  assert.equal((await one.state()).error, null);
});

test("nothing is written while nothing changes", async () => {
  await one.sync();
  await two.sync();
  const { writes } = github;
  await one.sync();
  await two.sync();
  assert.equal(github.writes, writes);
});

test("same tabs: both end up with all of them, not loaded until looked at", async () => {
  github.visits.length = 0;
  await one.popup();
  await one.panel.click("#link");
  if (shots) {
    await one.panel.waitForTimeout(500);
    await one.panel.screenshot({ path: join(shots, "merge.png") });
  }
  await one.panel.click("#mergeYes");
  await until(async () => (await one.state()).mode.value === "same", "mode did not change");
  await one.sync();
  await two.sync();
  await one.sync();
  assert.deepEqual(await one.tabs(), ["alpha", "beta", "both"]);
  assert.deepEqual(await two.tabs(), ["alpha", "beta", "both"]);
  assert.deepEqual(github.visits, []);

  await two.onTab("alpha", "update", { active: true });
  await until(() => github.visits.includes("alpha"), "the waiting tab did not load");
});

test("same tabs: closing, opening and moving on follow", async () => {
  await one.onTab("both", "close");
  await one.open("gamma");
  await one.onTab("alpha", "update", { url: `${github.origin}/page/alpha-next` });
  await one.sync();
  await two.sync();
  assert.deepEqual(await two.tabs(), ["alpha-next", "beta", "gamma"]);
  assert.deepEqual(await one.tabs(), ["alpha-next", "beta", "gamma"]);
  await two.shot("same");
});

test("same tabs: the order follows, both ways, with an unshared tab in between", async () => {
  const order = (computer) => computer.panel.evaluate(async () =>
    (await chrome.tabs.query({})).map((tab) =>
      decodeURIComponent(tab.pendingUrl || tab.url).match(/\/page\/([\w-]+)/)?.[1]).filter(Boolean));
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
  const { writes } = github;
  await two.sync();
  await one.sync();
  await two.sync();
  assert.equal(github.writes, writes);
});

test("same tabs: a change arrives without anyone asking", async () => {
  await one.open("delta");
  await until(async () => (await one.state()).sent?.digest.includes("delta"), "not sent by itself");
}, { timeout: 40_000 });

test("same tabs: what happens offline is kept, shown, and catches up", async () => {
  await two.sync();
  github.down = true;
  await two.onTab("beta", "close");
  await one.open("epsilon");
  await one.sync();
  await two.sync();
  assert.equal((await one.state()).error, "server");
  assert.deepEqual(await one.tabs(), ["alpha-next", "beta", "delta", "epsilon", "gamma"]);
  assert.equal(await one.panel.evaluate(() => chrome.action.getBadgeText({})), "!");
  await one.shot("problem");

  github.down = false;
  await one.sync();
  await two.sync();
  await one.sync();
  assert.deepEqual(await one.tabs(), ["alpha-next", "delta", "epsilon", "gamma"]);
  assert.deepEqual(await two.tabs(), ["alpha-next", "delta", "epsilon", "gamma"]);
  assert.equal(await one.panel.evaluate(() => chrome.action.getBadgeText({})), "");
});

test("same tabs: a damaged file is reported and closes nothing", async () => {
  const [gist] = github.gists.values();
  const [{ computerId }] = await two.panel.evaluate(async () =>
    [(await chrome.storage.local.get("account")).account]);
  const name = `computer-${computerId}.txt`;
  const good = gist.files[name];
  gist.files[name] = { content: "AAAA" };
  await one.sync();
  assert.equal((await one.state()).error, "unreadable");
  assert.deepEqual(await one.tabs(), ["alpha-next", "delta", "epsilon", "gamma"]);
  gist.files[name] = good;
  await one.sync();
  assert.equal((await one.state()).error, null);
});

test("same tabs: a closed tab can be brought back", async () => {
  await one.popup();
  await one.panel.click(".tab:has-text('beta')");
  await until(async () => (await one.tabs()).includes("beta"), "did not reopen");
  await one.sync();
  await two.sync();
  assert.ok((await two.tabs()).includes("beta"));
});
