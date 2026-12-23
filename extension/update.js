// The browser doesn't update extensions that were installed from a ZIP file. This
// asks GitHub for the latest version once a day and sends no user data.
const LATEST = "https://api.github.com/repos/Qiu2025/worktabs/releases/latest";
// Must match the manifest. After the files are replaced, the browser may keep
// running the old background while already reporting the new manifest's version.
export const VERSION = "0.10.0";
const EVERY_MS = 24 * 60 * 60 * 1000;

export const isNewer = (version, than) =>
  /^\d+(\.\d+){2}$/.test(version) &&
  version.localeCompare(than, "en", { numeric: true }) > 0;

export async function checkForUpdate(now = Date.now()) {
  const { account, update } = await chrome.storage.local.get(["account", "update"]);
  if (!account || Math.abs(now - (update?.checked || 0)) < EVERY_MS) return;
  // Save the time first, so that a failed check isn't retried right away.
  await chrome.storage.local.set({ update: { ...update, checked: now } });
  const { tag_name: tag } = await fetch(LATEST, {
    credentials: "omit", signal: AbortSignal.timeout(20_000),
  }).then((response) => (response.ok ? response.json() : {})).catch(() => ({}));
  if (!tag) return;
  await chrome.storage.local.set({ update: { checked: now, version: String(tag).replace(/^v/, "") } });
}
