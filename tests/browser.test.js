// Two browser profiles stand in for two computers. The only difference from the
// extension that ships is the address of GitHub.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { startServer, TOKEN } from "./github.js";

const PASSPHRASE = "correct horse battery";
const work = mkdtempSync(join(tmpdir(), "worktabs-"));
const extension = join(work, "extension");
const shots = process.env.SCREENSHOTS; // a folder, to look at the interface
let github, one, two;

class Computer {
  constructor(name) {
    this.name = name;
    this.profile = join(work, name);
  }
  async start({ restore = false } = {}) {
    this.context = await chromium.launchPersistentContext(this.profile, {
      channel: "chromium",
      locale: "en-US",
      args: [
        `--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
        ...(restore ? ["--restore-last-session"] : []),
      ],
    });
    this.worker = this.context.serviceWorkers()[0] ||
      await this.context.waitForEvent("serviceworker");
    this.id = new URL(this.worker.url()).host;
    // The setup page opens by itself the first time, in place of a blank tab.
    if (!this.started) {
      await until(() => this.context.pages().some((page) => page.url().endsWith("/setup.html")),
        "the setup page did not open");
    }
    this.started = true;
    // As for anyone who installs from a ZIP; without it a reload disables it.
    const settings = await this.context.newPage();
    await settings.goto("chrome://extensions");
    await settings.evaluate(() =>
      chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
    await settings.close();
    // An extension page to work from. It is not synced.
    this.panel = await this.context.newPage();
    await this.panel.goto(`chrome-extension://${this.id}/setup.html`);
  }
  popup() {
    return this.panel.goto(`chrome-extension://${this.id}/popup.html`);
  }
  stop() {
    return this.context.close();
  }
  async connect(passphrase = PASSPHRASE, token = TOKEN) {
    const page = await this.context.newPage();
    await page.goto(`chrome-extension://${this.id}/setup.html`);
    await page.fill("#token", token);
    await page.fill("#passphrase", passphrase);
    await page.fill("#name", this.name);
    await page.click("#connect");
    await page.waitForFunction(() =>
      !document.querySelector("#connected").hidden || document.querySelector("#problem").textContent,
    null, { timeout: 30_000 });
    const error = await page.textContent("#problem");
    if (shots) await page.screenshot({ path: join(shots, `setup-${this.name}.png`) });
    await page.close();
    return error;
  }
  ask(message) {
    return this.panel.evaluate((m) => chrome.runtime.sendMessage(m), message);
  }
  async sync() {
    assert.equal((await this.ask({ type: "sync" })).error, undefined);
  }
  state() {
    return this.panel.evaluate(async () => (await chrome.storage.local.get("state")).state);
  }
  // The names of the pages open here, whether loaded or waiting.
  tabs() {
    return this.panel.evaluate(async () => (await chrome.tabs.query({}))
      .map((tab) => decodeURIComponent(tab.pendingUrl || tab.url).match(/\/page\/([\w-]+)/)?.[1])
      .filter(Boolean).sort());
  }
  // As a person would: the browser, not a script on a page, does it.
  open(name) {
    return this.panel.evaluate(async (url) => {
      const tab = await chrome.tabs.create({ url, active: false });
      while ((await chrome.tabs.get(tab.id)).status !== "complete") {
        await new Promise((done) => setTimeout(done, 50));
      }
    }, `${github.origin}/page/${name}`);
  }
  onTab(name, action, values = {}) {
    return this.panel.evaluate(async ([part, act, v]) => {
      const tab = (await chrome.tabs.query({}))
        .find((t) => decodeURIComponent(t.pendingUrl || t.url).includes(part));
      if (act === "close") return chrome.tabs.remove(tab.id);
      await chrome.tabs.update(tab.id, v);
      do await new Promise((done) => setTimeout(done, 100));
      while ((await chrome.tabs.get(tab.id)).status !== "complete");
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

async function until(check, message) {
  const end = Date.now() + 20_000;
  while (!(await check())) {
    assert.ok(Date.now() < end, message);
    await new Promise((done) => setTimeout(done, 200));
  }
}

before(async () => {
  github = await startServer();
  cpSync(fileURLToPath(new URL("../extension", import.meta.url)), extension, { recursive: true });
  for (const file of ["gist.js", "manifest.json"]) {
    const path = join(extension, file);
    const text = readFileSync(path, "utf8");
    assert.ok(text.includes("https://api.github.com"));
    writeFileSync(path, text.replaceAll("https://api.github.com", github.origin));
  }
  one = new Computer("Desktop");
  two = new Computer("Laptop");
  await Promise.all([one.start(), two.start()]);
});

after(async () => {
  await Promise.allSettled([one?.stop(), two?.stop()]);
  github?.stop();
  rmSync(work, { recursive: true, force: true });
});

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

test("GitHub holds a secret gist without any address, title or name in it", () => {
  const [gist] = github.gists.values();
  assert.equal(gist.public, false);
  assert.equal(Object.keys(gist.files).length, 3);
  assert.doesNotMatch(JSON.stringify(gist), /page|alpha|127\.0|Desktop|Laptop|correct horse/i);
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

for (const restore of [false, true]) {
  test(`same tabs: quitting closes nothing elsewhere (restored by the browser: ${restore})`, async () => {
    await two.panel.evaluate(async (url) => {
      await chrome.windows.create({ url, focused: false });
      await new Promise((done) => setTimeout(done, 1_000));
    }, `${github.origin}/page/window-${restore}`);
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

test("same tabs: closing a window closes its tabs elsewhere, but not at once", async () => {
  await one.panel.evaluate(async (url) => {
    const window = await chrome.windows.create({ url, focused: false });
    await new Promise((done) => setTimeout(done, 1_000));
    globalThis.extraWindow = window.id;
  }, `${github.origin}/page/zeta`);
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

test("going back to separate tabs closes nothing, and tabs stop following", async () => {
  const tabs = await two.tabs();
  await one.popup();
  await one.panel.click("#link");
  await until(async () => (await one.state()).mode.value === "separate", "mode did not change");
  await until(async () => {
    await two.sync();
    return (await two.state()).mode.value === "separate";
  }, "the other computer did not switch");
  assert.deepEqual(await two.tabs(), tabs);
  await one.onTab("gamma", "close");
  await one.sync();
  await two.sync();
  assert.deepEqual(await two.tabs(), tabs);
});

test("tabs that were still waiting survive an update of the extension", async () => {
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
