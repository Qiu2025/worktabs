// Quitting, closing windows, switching modes and updating.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { connectBoth, extension, one, two, until, useTwoComputers, web } from "./computers.js";

useTwoComputers(() => connectBoth("mirrored", "alpha", "beta", "gamma"));

for (const restore of [false, true]) {
  test(`mirrored: quitting closes nothing elsewhere (restored by the browser: ${restore})`, async () => {
    await two.panel.evaluate(async (url) => {
      await chrome.windows.create({ url, focused: false });
      await new Promise((done) => setTimeout(done, 1_000));
    }, `${web.origin}/page/window-${restore}`);
    await two.sync();
    await one.sync();
    const tabs = await one.tabs();
    assert.ok(tabs.includes(`window-${restore}`));
    await two.stop();
    await two.start({ restore });
    await until(async () => (await two.tabs()).length >= tabs.length, "tabs did not come back");
    await two.panel.waitForTimeout(6_000);
    await two.sync();
    await one.sync();
    assert.deepEqual(await two.tabs(), tabs);
    assert.deepEqual(await one.tabs(), tabs);
  });
}

test("mirrored: closing a window closes its tabs elsewhere, but only after a delay", async () => {
  await one.panel.evaluate(async (url) => {
    const window = await chrome.windows.create({ url: [url, url.replace("zeta", "eta")], focused: false });
    await new Promise((done) => setTimeout(done, 1_000));
    globalThis.extraWindow = window.id;
  }, `${web.origin}/page/zeta`);
  await one.sync();
  await two.sync();
  assert.ok((await two.tabs()).includes("zeta"));
  await one.panel.evaluate(() => chrome.windows.remove(globalThis.extraWindow));
  await one.sync();
  await two.sync();
  assert.ok((await two.tabs()).includes("zeta"));
  assert.ok(!(await one.tabs()).includes("zeta"));
  await one.panel.waitForTimeout(11_000);
  await one.sync();
  await two.sync();
  assert.ok(!(await two.tabs()).includes("zeta"));
});

test("mirrored: tabs closed with their window are restored together on every computer", async () => {
  const before = await two.tabs();
  await one.popup();
  await one.panel.click("#showClosed");
  await one.panel.locator(".windowRow .bare").first().click();
  await until(async () => (await one.tabs()).includes("zeta"), "the tab was not restored");
  await one.sync();
  await two.sync();
  assert.deepEqual(await one.tabs(), [...before, "eta", "zeta"].sort());
  assert.deepEqual(await two.tabs(), [...before, "eta", "zeta"].sort());
});

test("switching back to separate tabs closes nothing and stops mirroring", async () => {
  await one.onTab("zeta", "close");
  await one.sync();
  await two.sync();
  const tabs = await two.tabs();
  await one.popup();
  await one.panel.click("#separate");
  await until(async () => (await one.state()).mode.value === "separate", "mode did not change");
  await until(async () => {
    await one.sync();
    await two.sync();
    return (await two.state()).mode.value === "separate";
  }, "the other computer did not switch");
  assert.deepEqual(await two.tabs(), tabs);
  await one.onTab("gamma", "close");
  await one.sync();
  await two.sync();
  assert.deepEqual(await two.tabs(), tabs);
});

test("tabs closed in mirrored mode can still be restored after leaving it", async () => {
  await one.popup();
  await one.panel.click("#showClosed");
  await one.panel.click("#closed .tab:has-text('zeta')");
  await until(async () => (await one.tabs()).includes("zeta"), "the tab did not open");
  await until(async () => !Object.values((await one.state()).closed)
    .some(({ url }) => url.endsWith("/zeta")), "the tab is still listed as closed");
});

test("waiting tabs survive an update of the extension", async () => {
  const tabs = await two.tabs();
  assert.ok((await two.state()).waiting.length > 0);
  await two.worker.evaluate(() => chrome.runtime.reload()).catch(() => {});
  await until(() => two.context.serviceWorkers().some((worker) => worker !== two.worker),
    "the extension did not come back");
  two.panel = await two.context.newPage();
  await two.panel.goto(`chrome-extension://${two.id}/popup.html`);
  await until(async () => (await two.tabs()).length >= tabs.length, "waiting tabs were lost");
  assert.deepEqual(await two.tabs(), tabs);
});

test("a new version runs once its files are replaced and the browser is restarted", async () => {
  const tabs = await two.tabs();
  await two.stop();
  const file = join(extension, "update.js");
  writeFileSync(file, readFileSync(file, "utf8").replace(/VERSION = ".*"/, 'VERSION = "99.0.0"'));
  await two.start({ restore: true }); // opens the settings page, which checks the version
  await until(async () => {
    try {
      two.panel = await two.context.newPage();
      await two.panel.goto(`chrome-extension://${two.id}/waiting.html`);
      return (await two.ask({ type: "version" })).value === "99.0.0";
    } catch {
      return false; // it is still restarting
    }
  }, "the old version is still running");
  await until(async () => (await two.tabs()).length >= tabs.length, "tabs were lost");
  assert.deepEqual(await two.tabs(), tabs);
});
