import { ago, ask, errorText, t, translate } from "./ui.js";
import { faviconUrl } from "./urls.js";

const CLOSED_SHOWN = 30;
const $ = (id) => document.getElementById(id);
let actionError = null;
let busy = false;

function element(tag, properties = {}, ...children) {
  const result = Object.assign(document.createElement(tag), properties);
  result.append(...children);
  return result;
}

function tabRow({ url, title }, open) {
  return element("li", {}, element("button", {
    className: "tab", title: `${title}\n${url}`.trim(), onclick: open,
  }, element("img", { src: faviconUrl(url), alt: "" }), element("span", { textContent: title || url })));
}

function section(title, detail, buttons, rows) {
  return element("section", {},
    element("div", { className: "heading" },
      element("h2", { textContent: title, title }),
      element("span", { className: "dim", textContent: detail }),
      ...buttons),
    element("ul", {}, ...rows));
}

const quiet = (label, onclick) =>
  element("button", { className: "quiet", textContent: label, onclick });

function removeButton(computerId) {
  const button = quiet(t("remove"), () => {
    if (button.dataset.sure) return act("forget", { computerId });
    button.dataset.sure = "yes";
    button.textContent = t("removeSure");
    button.classList.add("bad");
  });
  return button;
}

function computers(state) {
  return Object.entries(state.others)
    .sort(([, a], [, b]) => b.sentAt - a.sentAt)
    .map(([computerId, other]) => section(
      other.name, t("computerDetail", other.tabs.length, ago(other.sentAt)),
      [
        ...(other.tabs.length ? [quiet(t("openAll"), () => act("openAll", { computerId }))] : []),
        removeButton(computerId),
      ],
      other.tabs.map((tab) => tabRow(tab, () => chrome.tabs.create({ url: tab.url })))));
}

function sameTabs(state) {
  const sections = [];
  const others = Object.entries(state.others);
  if (others.length) {
    sections.push(element("section", {}, ...others.map(([computerId, other]) =>
      element("div", { className: "heading" },
        element("h2", { textContent: other.name }),
        element("span", { className: "dim", textContent: ago(other.sentAt) }),
        removeButton(computerId)))));
  }
  const closed = Object.entries(state.shared)
    .filter(([, entry]) => entry.closed)
    .sort(([, a], [, b]) => b.t - a.t)
    .slice(0, CLOSED_SHOWN);
  if (closed.length) {
    sections.push(section(t("recentlyClosed"), "", [],
      closed.map(([id, entry]) => tabRow(entry, () => act("reopen", { id })))));
  }
  return sections;
}

async function render() {
  const { account, state } = await chrome.storage.local.get(["account", "state"]);
  $("welcome").hidden = Boolean(account);
  $("main").hidden = $("footer").hidden = !account;
  if (!account) return;

  const same = state.mode.value === "same";
  if ($("confirm").hidden) {
    document.querySelector(`[name=mode][value=${state.mode.value}]`).checked = true;
    $("explain").textContent = t(same ? "explainSame" : "explainSeparate");
  }
  const problem = actionError || (state.error && errorText(state.error));
  $("problem").hidden = !problem;
  $("problem").textContent = problem || "";
  $("status").textContent = busy ? t("syncing")
    : state.lastSync ? t("synced", ago(state.lastSync)) : t("notSynced");
  $("syncNow").disabled = busy;

  const lists = same ? sameTabs(state) : computers(state);
  if (!Object.keys(state.others).length) {
    lists.unshift(element("p", { className: "empty dim", textContent: t("noComputers") }));
  }
  const { scrollTop } = $("lists");
  $("lists").replaceChildren(...lists);
  $("lists").scrollTop = scrollTop;
}

async function act(type, values) {
  busy = true;
  actionError = null;
  await render();
  try {
    await ask(type, values);
  } catch (error) {
    actionError = error.message;
  }
  busy = false;
  await render();
}

translate();
$("setup").onclick = $("settings").onclick = () => chrome.runtime.openOptionsPage();
$("syncNow").onclick = () => act("sync");
$("modes").onchange = ({ target }) => {
  if (target.value === "same") {
    $("explain").textContent = t("explainSame");
    $("confirm").hidden = false;
    $("confirmYes").focus();
  } else {
    // Going back before confirming changes nothing.
    const pending = !$("confirm").hidden;
    $("confirm").hidden = true;
    if (pending) render();
    else act("mode", { value: "separate" });
  }
};
$("confirmYes").onclick = () => {
  $("confirm").hidden = true;
  act("mode", { value: "same" });
};
$("confirmNo").onclick = () => {
  $("confirm").hidden = true;
  render();
};

await render();
const { account } = await chrome.storage.local.get("account");
if (account) act("sync");
