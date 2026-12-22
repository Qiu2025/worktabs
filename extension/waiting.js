import { faviconUrl, readWaitingUrl } from "./urls.js";

const page = readWaitingUrl(location.href);
if (page) {
  document.title = page.title || page.url;
  const icon = document.createElement("link");
  icon.rel = "icon";
  icon.href = faviconUrl(page.url);
  document.head.append(icon);

  // A window opened by syncing shows a tab too, and so does a computer nobody is
  // at. Neither may visit a site.
  const { id } = await chrome.tabs.getCurrent();
  const look = async () => {
    const { active, windowId } = await chrome.tabs.get(id);
    if (active && (await chrome.windows.get(windowId)).focused &&
        await chrome.idle.queryState(60) === "active") location.replace(page.url);
  };
  chrome.tabs.onActivated.addListener(({ tabId }) => tabId === id && look());
  chrome.windows.onFocusChanged.addListener(look);
  chrome.idle.onStateChanged.addListener(look);
  await look();
}
