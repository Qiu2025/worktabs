import { faviconUrl, readWaitingUrl } from "./urls.js";

const page = readWaitingUrl(location.href);
if (page) {
  document.title = page.title || page.url;
  const icon = document.createElement("link");
  icon.rel = "icon";
  icon.href = faviconUrl(page.url);
  document.head.append(icon);

  const load = () => location.replace(page.url);
  const { id } = await chrome.tabs.getCurrent();
  chrome.tabs.onActivated.addListener(({ tabId }) => {
    if (tabId === id) load();
  });
  if ((await chrome.tabs.get(id)).active) load();
}
