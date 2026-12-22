// A tab opened by syncing starts as a light "waiting" page that loads the real
// address only when it is looked at, so a hundred tabs can open at once and no
// site is visited unasked.
const WAITING_PAGE = chrome.runtime.getURL("waiting.html");

// Any page can give itself an endless address; one must not stop all syncing.
const LONGEST = 8_000;

export function isSyncable(url) {
  return typeof url === "string" && url.length <= LONGEST &&
    /^https?:\/\//i.test(url) && URL.canParse(url);
}

// When a network looks busy, Google shows a check in place of the page. What the
// tab is about is still that page, and other computers may see it at once.
function behindCheck(address) {
  const { hostname, pathname, searchParams } = new URL(address);
  const isCheck = /(^|\.)google\.([a-z]{2,3}|com?\.[a-z]{2})$/.test(hostname) && pathname.startsWith("/sorry/");
  const page = isCheck && searchParams.get("continue");
  return isSyncable(page) ? page : address;
}

// A name and password in the address stay on this computer.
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

// What syncing needs to know about a browser tab. `url` is null for a page that
// is not synced, such as a browser page or a local file.
export function describeTab(tab) {
  const address = tab.pendingUrl || tab.url || "";
  const waiting = readWaitingUrl(address);
  return {
    id: tab.id,
    windowId: tab.windowId,
    index: tab.index,
    url: waiting ? waiting.url : isSyncable(address) ? withoutLogin(behindCheck(address)) : null,
    title: ((waiting ? waiting.title : tab.title) || "").slice(0, 100),
    pinned: Boolean(tab.pinned),
    active: Boolean(tab.active),
    used: waiting ? 0 : Math.round(tab.lastAccessed || 0),
    loading: tab.status === "loading",
    committed: !tab.pendingUrl,
    waiting: Boolean(waiting),
    asleep: Boolean(tab.discarded) || tab.status === "unloaded",
    grouped: tab.groupId >= 0,
  };
}
