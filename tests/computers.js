// Uses two browser profiles as two computers. The extension is the same as the
// released one, except for the addresses of GitHub and Google Drive.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { Cloud } from "./cloud.js";
import { startServer } from "./web.js";

const work = mkdtempSync(join(tmpdir(), "worktabs-"));
export const extension = join(work, "extension");
export const shots = process.env.SCREENSHOTS; // a folder for screenshots of the interface

export let web, cloud, one, two;

export class Computer {
  constructor(name) {
    this.name = name;
    this.profile = join(work, name);
  }
  async start({ restore = false } = {}) {
    this.context = await chromium.launchPersistentContext(this.profile, {
      channel: "chromium",
      locale: "en-US",
      // Chromium crashes if Playwright resizes a tab while the browser unloads it.
      viewport: shots ? undefined : null,
      args: [
        `--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
        ...(restore ? ["--restore-last-session"] : []),
      ],
    });
    this.worker = this.context.serviceWorkers()[0] ||
      await this.context.waitForEvent("serviceworker");
    this.id = new URL(this.worker.url()).host;
    // On the first start, the setup page opens in place of a blank tab.
    if (!this.started) {
      await until(() => this.context.pages().some((page) => page.url().endsWith("/setup.html")),
        "the setup page did not open");
    }
    this.started = true;
    // Users who install from a ZIP file have developer mode on. Without it,
    // reloading the extension disables it.
    const settings = await this.context.newPage();
    await settings.goto("chrome://extensions");
    await settings.evaluate(() =>
      chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
    await settings.close();
    // An extension page for running commands. It isn't synced.
    this.panel = await this.context.newPage();
    await this.panel.goto(`chrome-extension://${this.id}/setup.html`);
  }
  async popup() {
    await this.panel.goto(`chrome-extension://${this.id}/popup.html`);
    await this.panel.waitForSelector("#nav:not([hidden])"); // it renders once its data has loaded
  }
  stop() {
    return this.context.close();
  }
  openSetup() {
    return this.panel.goto(`chrome-extension://${this.id}/setup.html`);
  }
  // Connects through the setup page. A connected computer approves the request,
  // unless a passphrase is given. Returns the error shown.
  async connect(passphrase) {
    await this.exchange();
    const page = await this.context.newPage();
    await page.goto(`chrome-extension://${this.id}/setup.html`);
    await page.waitForSelector(":is(#form, #waiting):not([hidden])");
    const submit = async () => {
      if (await page.isVisible("#secret")) await page.fill("#passphrase", passphrase);
      await page.click("#connect");
      await page.waitForSelector("#connect:not(:disabled)", { state: "attached" });
    };
    if (await page.isVisible("#form")) {
      await page.fill("#name", this.name);
      await submit();
    }
    if (await page.isVisible("#waiting")) {
      if (passphrase) {
        await page.click("#usePassphrase");
        await submit();
      } else {
        await this.exchange();
        await (this === one ? two : one).answer("approve");
        await this.exchange();
        await page.waitForSelector("#success:not([hidden])");
        await until(async () => (await this.state()).sent, "nothing was sent");
      }
    }
    const error = await page.textContent("#problem");
    if (shots) await page.screenshot({ path: join(shots, `setup-${this.name}.png`) });
    await page.close();
    await this.exchange();
    return error;
  }
  // Approves or declines the only pending request.
  async answer(type) {
    await this.sync();
    const { joinRequests } = await this.state();
    assert.equal(joinRequests.length, 1);
    assert.equal((await this.ask({ type, id: joinRequests[0].id })).error, undefined);
    return joinRequests[0];
  }
  // Test browsers have no Chrome sync, so this copies the data instead.
  async exchange() {
    if (cloud.down) return;
    const local = await this.panel.evaluate(() => chrome.storage.sync.get(null));
    const { base, set, remove } = cloud.exchange(local, this.base);
    this.base = base;
    if (!remove.length && !Object.keys(set).length) return;
    await this.panel.evaluate(async ([items, names]) => {
      await chrome.storage.sync.remove(names);
      await chrome.storage.sync.set(items);
    }, [set, remove]);
  }
  async ask(message) {
    const answer = await this.panel.evaluate((m) => chrome.runtime.sendMessage(m), message);
    await this.exchange();
    return answer;
  }
  async sync() {
    await this.exchange();
    assert.equal((await this.ask({ type: "sync" })).error, undefined);
  }
  // Changes stored data, for example to simulate a clock that was set back.
  patch(area, key, values) {
    return this.panel.evaluate(async ([a, k, v]) => {
      const stored = (await chrome.storage[a].get(k))[k];
      await chrome.storage[a].set({ [k]: { ...stored, ...v } });
    }, [area, key, values]);
  }
  state() {
    return this.panel.evaluate(async () => (await chrome.storage.local.get("state")).state);
  }
  account() {
    return this.panel.evaluate(async () => (await chrome.storage.local.get("account")).account);
  }
  async computerId() {
    return (await this.account()).computerId;
  }
  badge() {
    return this.panel.evaluate(() => chrome.action.getBadgeText({}));
  }
  // The names of the test pages open here, whether loaded or waiting.
  tabs() {
    return this.panel.evaluate(async () => (await chrome.tabs.query({}))
      .map((tab) => decodeURIComponent(tab.pendingUrl || tab.url).match(/\/page\/([\w-]+)/)?.[1])
      .filter(Boolean).sort());
  }
  // The same, grouped by window.
  windows() {
    return this.panel.evaluate(async () => (await chrome.windows.getAll({ populate: true }))
      .map(({ tabs }) => tabs.map((tab) =>
        decodeURIComponent(tab.pendingUrl || tab.url).match(/\/page\/([\w-]+)/)?.[1]).filter(Boolean).sort().join(" "))
      .filter(Boolean).sort());
  }
  openWindow(...names) {
    return this.panel.evaluate(async (urls) => {
      const window = await chrome.windows.create({ url: urls, focused: false });
      while ((await chrome.tabs.query({ windowId: window.id })).some((tab) => tab.status !== "complete")) {
        await new Promise((done) => setTimeout(done, 50));
      }
    }, names.map((name) => `${web.origin}/page/${name}`));
  }
  // Opens the page through the browser rather than from a script on a page, as a
  // user would.
  open(name) {
    return this.panel.evaluate(async (url) => {
      const tab = await chrome.tabs.create({ url, active: false });
      while ((await chrome.tabs.get(tab.id)).status !== "complete") {
        await new Promise((done) => setTimeout(done, 50));
      }
    }, `${web.origin}/page/${name}`);
  }
  onTab(name, action, values = {}) {
    return this.panel.evaluate(async ([part, act, v]) => {
      const tab = (await chrome.tabs.query({}))
        .find((t) => decodeURIComponent(t.pendingUrl || t.url).includes(part));
      if (act === "close") return chrome.tabs.remove(tab.id);
      if (act === "move") return void await chrome.tabs.move(tab.id, v);
      // Users only enter an address in the active tab.
      for (const step of v.url ? [{ active: true }, v] : [v]) {
        await chrome.tabs.update(tab.id, step);
        do await new Promise((done) => setTimeout(done, 100));
        while ((await chrome.tabs.get(tab.id)).status !== "complete");
      }
    }, [`/page/${name}`, action, values]);
  }
  async shot(name, scheme = "light") {
    if (!shots) return;
    await this.panel.emulateMedia({ colorScheme: scheme });
    await this.panel.setViewportSize({ width: 360, height: 420 });
    await this.popup();
    await this.panel.waitForTimeout(700);
    await this.panel.screenshot({ path: join(shots, `${name}.png`) });
  }
}

export async function until(check, message) {
  const end = Date.now() + 20_000;
  while (!(await check())) {
    assert.ok(Date.now() < end, message);
    await new Promise((done) => setTimeout(done, 200));
  }
}

// Starts two computers before the tests in a file and stops them afterwards.
export function useTwoComputers(prepare) {
  before(async () => {
    web = await startServer();
    cloud = new Cloud();
    cpSync(fileURLToPath(new URL("../extension", import.meta.url)), extension, { recursive: true });
    for (const [file, host] of [["manifest.json", "https://api.github.com"], ["update.js", "https://api.github.com"],
      ["manifest.json", "https://www.googleapis.com;"], ["drive.js", "https://www.googleapis.com"]]) {
      const path = join(extension, file);
      const text = readFileSync(path, "utf8");
      assert.ok(text.includes(host));
      writeFileSync(path, text.replaceAll(host, web.origin + (host.endsWith(";") ? ";" : "")));
    }
    one = new Computer("Desktop");
    two = new Computer("Laptop");
    await Promise.all([one.start(), two.start()]);
    await prepare?.();
  });

  after(async () => {
    await Promise.allSettled([one?.stop(), two?.stop()]);
    web?.stop();
    rmSync(work, { recursive: true, force: true });
  });
}

// Connects both computers, with the named pages open on the first.
export async function connectBoth(mode, ...names) {
  for (const name of names) await one.open(name);
  assert.equal(await one.connect(), "");
  assert.equal(await two.connect(), "");
  await one.sync();
  if (mode === "mirrored") {
    assert.equal((await one.ask({ type: "mode", value: "mirrored" })).error, undefined);
    await two.sync();
    await one.sync();
    assert.deepEqual(await two.tabs(), [...names].sort());
  }
}
