// What happens around a browser start: crashes, restored tabs, sign-outs and mode
// changes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cloud, connectBoth, one, two, until, useTwoComputers, web } from "./computers.js";

useTwoComputers(() => connectBoth("mirrored", "alpha", "beta", "work"));

const settle = async () => {
  await two.panel.waitForTimeout(6_000);
  for (const computer of [two, one, two]) await computer.sync();
};

test("tabs that Worktabs reopened aren't duplicated when the browser restores them", async () => {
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

test("a restored page that redirects to a sign-in page doesn't share it", async () => {
  await two.onTab("work", "update", { active: true });
  await two.panel.waitForTimeout(1_000);
  await two.sync();
  web.redirects.work = "login";
  await two.stop();
  await two.start({ restore: true });
  await settle();
  assert.deepEqual(await one.tabs(), ["alpha", "beta", "work"]);
  assert.deepEqual(await two.tabs(), ["alpha", "beta", "login"]);
});

test("tabs opened offline survive a switch to separate tabs made in the meantime", async () => {
  cloud.down = true;
  await two.open("offline");
  await two.ask({ type: "sync" });
  await two.stop();
  cloud.down = false;
  await one.ask({ type: "mode", value: "separate" });
  await two.start();
  await settle();
  assert.equal((await two.state()).mode.value, "separate");
  assert.ok((await two.tabs()).includes("offline"));
});
