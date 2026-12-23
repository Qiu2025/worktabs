import { element, prepare, t } from "./ui.js";

// What an answer names in braces is a link to it, called as it is there.
const VIEWS = {
  separate: "tabs", mirrored: "tabs", closed: "closed", notes: "notes", settings: "settings", filesFeature: "settings",
};
const PAGES = { syncSettings: "chrome://settings/syncSetup", projectPage: document.getElementById("project").href };

async function open(name) {
  if (PAGES[name]) return chrome.tabs.create({ url: PAGES[name] });
  await chrome.storage.session.set({ show: VIEWS[name] });
  try {
    await chrome.action.openPopup();
  } catch { // an older Chrome
    await chrome.tabs.create({ url: "popup.html" });
  }
}

prepare();
for (const answer of document.querySelectorAll("details p")) {
  answer.replaceChildren(...answer.textContent.split(/\{(\w+)\}/).map((part, i) =>
    (i % 2 ? element("button", { type: "button", textContent: t(part), onclick: () => open(part) }) : part)));
}
