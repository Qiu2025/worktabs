// Sending files from one computer to the other through a mock of Google Drive. The
// user granting access is simulated too.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { connectBoth, one, shots, two, until, useTwoComputers, web } from "./computers.js";

const folder = mkdtempSync(join(tmpdir(), "worktabs-files-"));
after(() => rmSync(folder, { recursive: true, force: true }));

useTwoComputers(async () => {
  await connectBoth("separate", "alpha");
  for (const computer of [one, two]) await allow(computer);
});

// The permissions are real, but test browsers have no Google Account.
async function allow(computer) {
  const session = await computer.context.newCDPSession(computer.panel);
  await session.send("Runtime.evaluate", {
    expression: 'chrome.permissions.request({ permissions: ["identity", "offscreen"] })', awaitPromise: true, userGesture: true,
  });
  computer.downloads = join(folder, computer.name);
  await session.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: computer.downloads });
  await computer.worker.evaluate(() => {
    globalThis.tokens = ["token-1"];
    globalThis.asked = [];
    chrome.identity.getAuthToken = async ({ interactive }) => {
      asked.push(interactive);
      return { token: tokens[0] };
    };
    chrome.identity.removeCachedAuthToken = async ({ token }) => {
      if (tokens[0] === token) tokens.shift();
    };
  });
}

const look = (name) => shots && one.panel.screenshot({ path: join(shots, `files-${name}.png`) });
const jobs = (computer) => computer.worker.evaluate(async () => (await chrome.storage.session.get("jobs")).jobs || []);
const files = async (computer) => Object.values((await computer.state()).notes).filter(({ file }) => file);
const saved = (computer, name, bytes) => until(() => {
  try {
    return readFileSync(join(computer.downloads, name)).equals(bytes);
  } catch {
    return false;
  }
}, `${name} did not arrive whole`);

async function choose(computer, ...list) {
  const paths = list.map(([name, bytes]) => {
    writeFileSync(join(folder, name), bytes);
    return join(folder, name);
  });
  await computer.panel.setInputFiles("#chosen", paths);
}

const small = randomBytes(300);
const big = randomBytes(9_500_000);

test("files are off until access to Google Drive is granted", async () => {
  await one.popup();
  await one.panel.click("#showNotes");
  assert.equal(await one.panel.isVisible("#attach"), false);
  await one.panel.click("#settings");
  await one.panel.click("#features [name=files]");
  await one.panel.waitForSelector("#features [name=files]:checked");
  await look("settings");
  await one.panel.click("#showNotes");
  assert.ok(await one.panel.isVisible("#attach"));
});

test("a file reaches the other computer intact and is encrypted in transit", async () => {
  await choose(one, ["small.txt", small], ["big.bin", big], ["empty.txt", Buffer.alloc(0)]);
  await until(async () => (await files(one)).length === 3, "the files were not sent");
  await until(async () => !(await jobs(one)).length, "some jobs did not finish");
  await one.panel.waitForSelector(".file:has-text('9.5 MB')");
  await look("sent");
  assert.equal(web.drive.files.size, 3);
  for (const { bytes } of web.drive.files.values()) assert.equal(bytes.includes(small.subarray(0, 16)), false);
  await one.sync();
  await two.sync();
  await two.popup();
  await two.panel.click("#showNotes");
  // The other computer hasn't used Google Drive yet, so it asks for access first.
  await two.panel.click(".file .tab:has-text('small.txt')");
  await saved(two, "small.txt", small);
  assert.equal((await two.worker.evaluate(() => asked))[0], true);
  await two.panel.click(".file .tab:has-text('big.bin')");
  await two.panel.click(".file .tab:has-text('empty.txt')");
  await saved(two, "big.bin", big);
  await saved(two, "empty.txt", Buffer.alloc(0));
  await two.panel.waitForSelector(".file:has-text('Saved')");
});

test("uploads survive a broken connection, an expired token and a closed popup", async () => {
  await one.worker.evaluate(() => tokens.push("token-2"));
  web.drive.token = "token-2";
  web.drive.cut = 2;
  await choose(one, ["cut.bin", big]);
  await until(async () => (await jobs(one)).length, "the upload did not start");
  await one.openSetup();
  await until(async () => (await files(one)).some(({ text }) => text === "cut.bin"), "the file was not sent");
  await one.popup();
  await one.panel.click("#showNotes");
  await one.panel.click(".file .tab:has-text('cut.bin')");
  await saved(one, "cut.bin", big);
});

const tend = (computer) => computer.worker.evaluate(() => chrome.alarms.onAlarm.dispatch({ name: "sync" }));

test("the transfer page isn't kept open when there is nothing left to transfer", async () => {
  const page = () => one.worker.evaluate(async () =>
    (await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length);
  assert.equal(await page(), 1);
  await one.worker.evaluate(() => {
    const { sendMessage } = chrome.runtime;
    globalThis.calls = [];
    chrome.runtime.sendMessage = (message) => {
      calls.push(message.type);
      return sendMessage.call(chrome.runtime, message);
    };
  });
  await tend(one);
  await one.panel.waitForTimeout(500);
  // Each message would restart the time after which the page closes itself.
  assert.deepEqual(await one.worker.evaluate(() => calls), []);
});

test("errors are shown, and the transfer can be retried or cancelled", async () => {
  web.drive.failures.push([403, "storageQuotaExceeded"]);
  await choose(one, ["full.txt", small]);
  await one.panel.waitForSelector("#transfers .file p:has-text('Your Google Drive is full')");
  await look("full");
  await one.panel.click("#transfers .file .tab");
  await until(async () => (await files(one)).some(({ text }) => text === "full.txt"), "the file was not sent again");
  // Modified or truncated by the storage host.
  const [{ file }] = (await files(one)).filter(({ text }) => text === "full.txt");
  web.drive.files.get(file.id).bytes[5] ^= 1;
  await one.panel.click(".file .tab:has-text('full.txt')");
  await one.panel.waitForSelector(".file p:has-text('damaged')");
  assert.equal(readdirSync(one.downloads).includes("full.txt"), false);
  web.drive.files.delete(file.id);
  await one.panel.click(".file .tab:has-text('full.txt')");
  await one.panel.waitForSelector(".file p:has-text('no longer available')");

  web.drive.failures.push(...Array(40).fill([500]));
  await choose(one, ["never.txt", small]);
  await one.panel.hover("#transfers .file");
  await one.panel.click("#transfers .file .bare");
  await until(async () => !(await jobs(one)).some(({ name }) => name === "never.txt"), "the upload was not cancelled");
  web.drive.failures.length = 0;
  assert.equal((await files(one)).some(({ text }) => text === "never.txt"), false);
});

test("transfers continue after the list of jobs couldn't be saved", async () => {
  await one.worker.evaluate(() => {
    const { set } = chrome.storage.session;
    chrome.storage.session.set = async (items) => {
      if (!items.jobs?.some(({ state }) => state === "active")) return set.call(chrome.storage.session, items);
      chrome.storage.session.set = set;
      throw new Error("broken");
    };
  });
  await choose(one, ["first.txt", small]);
  await until(async () => (await jobs(one)).length, "the upload was not queued");
  await one.panel.waitForTimeout(500);
  await choose(one, ["second.txt", small]);
  for (const name of ["first.txt", "second.txt"]) {
    await until(async () => (await files(one)).some(({ text }) => text === name), `${name} was not sent`);
  }
});

test("deleting a file also deletes it from Google Drive right away", async () => {
  const [small] = (await files(one)).filter(({ text }) => text === "small.txt");
  // The button replaces the size instead of having its own space.
  const row = one.panel.locator(".file:has-text('small.txt')");
  const shown = () => row.evaluate((node) =>
    [getComputedStyle(node.querySelector("small")).visibility, getComputedStyle(node.querySelector(".bin")).opacity]);
  await one.panel.hover("#newNote");
  assert.deepEqual(await shown(), ["visible", "0"]);
  const [size, bin] = await Promise.all(["small", ".bin"].map((part) => row.locator(part).boundingBox()));
  assert.ok(size.x + size.width > bin.x + bin.width / 2);
  await row.hover();
  assert.deepEqual(await shown(), ["hidden", "1"]);
  await one.panel.dblclick(".file:has-text('small.txt') .bare");
  await until(() => !web.drive.files.has(small.file.id), "the file was not deleted");
  assert.equal((await files(one)).some(({ text }) => text === "small.txt"), false);
});

test("a file is also deleted if it was removed offline or on a computer without Google Drive", async () => {
  await one.sync();
  await two.sync();
  const [empty] = (await files(two)).filter(({ text }) => text === "empty.txt");
  await two.worker.evaluate(() => chrome.storage.local.remove("swept"));
  const [id] = Object.entries((await two.state()).notes).find(([, { text }]) => text === "empty.txt");
  await two.ask({ type: "note", id, text: "" });
  await two.sync();
  assert.ok(web.drive.files.has(empty.file.id));
  web.drive.failures.push([500]);
  await one.sync();
  await tend(one);
  await until(() => !web.drive.failures.length, "no deletion was attempted");
  assert.ok(web.drive.files.has(empty.file.id));
  await tend(one);
  await until(() => !web.drive.files.has(empty.file.id), "the file was not deleted");
});

test("expired files are deleted along with their notes", async () => {
  const [old] = (await files(one)).filter(({ text }) => text === "big.bin");
  const kept = web.drive.files.size;
  await one.worker.evaluate(() => chrome.storage.local.set({ swept: 0 }));
  web.drive.files.get(old.file.id).createdTime = new Date(Date.now() - 8 * 86_400_000).toISOString();
  await tend(one);
  await until(() => !web.drive.files.has(old.file.id), "the file was not deleted");
  await until(async () => !(await files(one)).some(({ text }) => text === "big.bin"), "the note was not deleted");
  assert.equal(web.drive.files.size, kept - 1);
});
