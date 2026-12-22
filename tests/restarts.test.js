// What a browser does around a start: crash, restore, sign out, switch modes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { connectBoth, github, one, two, until, useTwoComputers } from "./computers.js";

useTwoComputers(() => connectBoth("same", "alpha", "beta", "work"));

const settle = async () => {
  await two.panel.waitForTimeout(6_000);
  for (const computer of [two, one, two]) await computer.sync();
};

test("tabs the browser restores after Worktabs reopened them do not double", async () => {
  const tabs = await two.tabs();
  const waiting = await two.panel.evaluate(async () =>
    (await chrome.tabs.query({})).map((tab) => tab.url).filter((url) => url.includes("waiting.html#")));
  assert.equal(waiting.length, 3);
  await two.stop();
  await two.start();
  await until(async () => (await two.tabs()).length === 3, "tabs did not come back");
  await two.panel.evaluate(async (urls) => {
    for (const url of urls) await chrome.tabs.create({ url, active: false });
  }, waiting);
  await settle();
  assert.deepEqual(await two.tabs(), tabs);
  assert.deepEqual(await one.tabs(), tabs);
});

test("a restored page that leads to a sign-in page does not spread it", async () => {
  await two.onTab("work", "update", { active: true });
  await two.panel.waitForTimeout(1_000);
  await two.sync();
  github.redirects.work = "login";
  await two.stop();
  await two.start({ restore: true });
  await settle();
  assert.deepEqual(await one.tabs(), ["alpha", "beta", "work"]);
  assert.deepEqual(await two.tabs(), ["alpha", "beta", "login"]);
});

test("tabs opened offline survive a switch to separate tabs made meanwhile", async () => {
  github.down = true;
  await two.open("offline");
  await two.ask({ type: "sync" });
  await two.stop();
  github.down = false;
  await one.ask({ type: "mode", value: "separate" });
  await two.start();
  await settle();
  assert.equal((await two.state()).mode.value, "separate");
  assert.ok((await two.tabs()).includes("offline"));
});
