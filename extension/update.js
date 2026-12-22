// Installed from a ZIP, the extension is not updated by the browser. It asks
// GitHub once a day for the latest version, without the token or anything else.
const LATEST = "https://api.github.com/repos/Qiu2025/worktabs/releases/latest";
// As in the manifest. The browser may go on running the old background after
// the files were replaced, while telling it the new manifest's version.
export const VERSION = "0.3.0";
const EVERY_MS = 24 * 60 * 60 * 1000;

export const isNewer = (version, than) =>
  /^\d+(\.\d+){2}$/.test(version) &&
  version.localeCompare(than, "en", { numeric: true }) > 0;

export async function checkForUpdate(now = Date.now()) {
  const { account, update } = await chrome.storage.local.get(["account", "update"]);
  if (!account || Math.abs(now - (update?.checked || 0)) < EVERY_MS) return;
  // Written first, so that a failure is not followed by another try at once.
  await chrome.storage.local.set({ update: { ...update, checked: now } });
  const { tag_name: tag } = await fetch(LATEST, {
    credentials: "omit", signal: AbortSignal.timeout(20_000),
  }).then((response) => (response.ok ? response.json() : {})).catch(() => ({}));
  if (!tag) return;
  await chrome.storage.local.set({ update: { checked: now, version: String(tag).replace(/^v/, "") } });
}
