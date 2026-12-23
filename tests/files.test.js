// Files sent from one computer to the other through Google Drive, which is
// imitated here, and so is the user who allows access to it.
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

// The permissions are real ones, but there is no Google account in a test browser.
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

test("files are off until access to Google Drive is allowed", async () => {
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

test("a file goes to the other computer, whole and unreadable on the way", async () => {
  await choose(one, ["small.txt", small], ["big.bin", big], ["empty.txt", Buffer.alloc(0)]);
  await until(async () => (await files(one)).length === 3, "they were not sent");
  await until(async () => !(await jobs(one)).length, "something is left to do");
  await one.panel.waitForSelector(".file:has-text('9.5 MB')");
  await look("sent");
  assert.equal(web.drive.files.size, 3);
  for (const { bytes } of web.drive.files.values()) assert.equal(bytes.includes(small.subarray(0, 16)), false);
  await one.sync();
  await two.sync();
  await two.popup();
  await two.panel.click("#showNotes");
  // It never used this before, and is asked the first time.
  await two.panel.click(".file .tab:has-text('small.txt')");
  await saved(two, "small.txt", small);
  assert.equal((await two.worker.evaluate(() => asked))[0], true);
  await two.panel.click(".file .tab:has-text('big.bin')");
  await two.panel.click(".file .tab:has-text('empty.txt')");
  await saved(two, "big.bin", big);
  await saved(two, "empty.txt", Buffer.alloc(0));
  await two.panel.waitForSelector(".file:has-text('Saved')");
});

test("sending survives a broken connection, an old token and a closed popup", async () => {
  await one.worker.evaluate(() => tokens.push("token-2"));
  web.drive.token = "token-2";
  web.drive.cut = 2;
  await choose(one, ["cut.bin", big]);
  await until(async () => (await jobs(one)).length, "it did not start");
  await one.openSetup();
  await until(async () => (await files(one)).some(({ text }) => text === "cut.bin"), "it was not sent");
  await one.popup();
  await one.panel.click("#showNotes");
  await one.panel.click(".file .tab:has-text('cut.bin')");
  await saved(one, "cut.bin", big);
});

test("what goes wrong is said, and can be tried again or left", async () => {
  web.drive.failures.push([403, "storageQuotaExceeded"]);
  await choose(one, ["full.txt", small]);
  await one.panel.waitForSelector("#transfers .file p:has-text('Your Google Drive is full.')");
  await look("full");
  await one.panel.click("#transfers .file .tab");
  await until(async () => (await files(one)).some(({ text }) => text === "full.txt"), "it was not sent again");
  // Changed or cut off by whoever stores it.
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
  await until(async () => !(await jobs(one)).some(({ name }) => name === "never.txt"), "it was not cancelled");
  web.drive.failures.length = 0;
  assert.equal((await files(one)).some(({ text }) => text === "never.txt"), false);
});

test("a file that was removed goes from Google Drive as well, and so does an old one", async () => {
  const tend = (computer) => computer.worker.evaluate(() => chrome.alarms.onAlarm.dispatch({ name: "sync" }));
  const [removedOne] = (await files(one)).filter(({ text }) => text === "small.txt");
  const [oldOne] = (await files(one)).filter(({ text }) => text === "big.bin");
  await one.panel.hover(".file:has-text('small.txt')");
  await one.panel.click(".file:has-text('small.txt') .bare");
  await until(async () => (await one.worker.evaluate(async () => Object.keys((await chrome.storage.local.get("trash")).trash || {}))).length, "forgotten");
  await tend(one);
  await one.panel.waitForTimeout(500);
  assert.ok(web.drive.files.has(removedOne.file.id), "it can still be brought back");
  await one.worker.evaluate(async (id) => chrome.storage.local.set({ trash: { [id]: Date.now() - 600_000 }, swept: 0 }), removedOne.file.id);
  web.drive.files.get(oldOne.file.id).createdTime = new Date(Date.now() - 8 * 86_400_000).toISOString();
  await tend(one);
  await until(() => !web.drive.files.has(removedOne.file.id) && !web.drive.files.has(oldOne.file.id), "still there");
  await until(async () => !(await files(one)).some(({ text }) => text === "big.bin"), "its note is still there");
  assert.ok(web.drive.files.size >= 2);
});
