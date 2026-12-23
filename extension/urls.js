// Tabs opened by syncing start as a lightweight "waiting" page, which loads the real
// address once the user views it. This way, a hundred tabs can open at once, and no
// site is visited unless the user wants to.
const WAITING_PAGE = chrome.runtime.getURL("waiting.html");

// A page can make its address as long as it likes, and one long address must not
// block syncing.
const MAX_LENGTH = 8_000;

export function isSyncable(url) {
  return typeof url === "string" && url.length <= MAX_LENGTH &&
    /^https?:\/\//i.test(url) && URL.canParse(url);
}

// Google sometimes shows a CAPTCHA page when it detects unusual traffic. Use the
// address of the page behind it, which other computers may be able to open directly.
function skipCaptcha(address) {
  const { hostname, pathname, searchParams } = new URL(address);
  const isCaptcha = /(^|\.)google\.([a-z]{2,3}|com?\.[a-z]{2})$/.test(hostname) && pathname.startsWith("/sorry/");
  const page = isCaptcha && searchParams.get("continue");
  return isSyncable(page) ? page : address;
}

// User names and passwords in addresses never leave this computer.
function withoutLogin(address) {
  const url = new URL(address);
  if (!url.username && !url.password) return address;
  url.username = url.password = "";
  return url.href;
}

export function waitingUrl({ url, title }) {
  return `${WAITING_PAGE}#${new URLSearchParams({ url, title: title || "" })}`;
}

export function readWaitingUrl(address) {
  if (!address?.startsWith(`${WAITING_PAGE}#`)) return null;
  const params = new URLSearchParams(address.slice(WAITING_PAGE.length + 1));
  const url = params.get("url");
  return isSyncable(url) ? { url, title: params.get("title") || "" } : null;
}

export function faviconUrl(url) {
  return chrome.runtime.getURL(`/_favicon/?${new URLSearchParams({ pageUrl: url, size: "32" })}`);
}

// The details of a browser tab that syncing needs. `url` is null for pages that
// aren't synced, such as browser pages and local files.
export function describeTab(tab) {
  const address = tab.pendingUrl || tab.url || "";
  const waiting = readWaitingUrl(address);
  return {
    id: tab.id,
    windowId: tab.windowId,
    index: tab.index,
    url: waiting ? waiting.url : isSyncable(address) ? withoutLogin(skipCaptcha(address)) : null,
    title: ((waiting ? waiting.title : tab.title) || "").slice(0, 100),
    pinned: Boolean(tab.pinned),
    active: Boolean(tab.active),
    used: waiting ? 0 : Math.round(tab.lastAccessed || 0),
    loading: tab.status === "loading",
    committed: !tab.pendingUrl,
    waiting: Boolean(waiting),
    unloaded: Boolean(tab.discarded) || tab.status === "unloaded",
    grouped: tab.groupId >= 0,
  };
}
