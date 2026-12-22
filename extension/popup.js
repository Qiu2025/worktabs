import { icon } from "./icons.js";
import { listNotes } from "./notes.js";
import { ago, ask, element, errorText, iconButton, label, prepare, t } from "./ui.js";
import { isNewer } from "./update.js";
import { describeTab, faviconUrl } from "./urls.js";

const CLOSED_SHOWN = 50;
const SEARCH_FROM = 8; // fewer tabs than this are seen at a glance
const $ = (id) => document.getElementById(id);

let account, state, update;
let chosen = null; // the computer whose tabs are listed
let removing = null; // the computer whose bin was pressed once
let merging = false; // the chain was pressed, not yet confirmed
let notesShown = false;
let busy = false;
let actionError = null;

async function act(type, values) {
  busy = true;
  actionError = null;
  render();
  try {
    await ask(type, values);
  } catch (error) {
    actionError = error.message;
  }
  busy = false;
  await load();
}

// Goes to the tab if it is open here already.
async function open(url, background) {
  const here = (await chrome.tabs.query({})).find((tab) => describeTab(tab).url === url);
  if (!here) return chrome.tabs.create({ url, active: !background });
  await chrome.tabs.update(here.id, { active: true });
  await chrome.windows.update(here.windowId, { focused: true });
  window.close();
}

function row({ url, title }, note, onOpen) {
  const button = element("button", { type: "button", className: "tab", title: url },
    element("img", { src: faviconUrl(url), alt: "" }),
    element("span", { textContent: title || url }));
  if (note) button.append(element("small", { textContent: note }));
  button.onclick = (event) => onOpen(event.ctrlKey || event.metaKey);
  button.onauxclick = (event) => event.button === 1 && onOpen(true);
  return element("li", {}, button);
}

// Draws only what changed: replacing a button that is being pressed would lose
// the click. The key stands for what a handler knows and the page does not show.
const drawn = new Map();
function draw(id, key, nodes) {
  const now = JSON.stringify([key, nodes.map((node) => node.outerHTML)]);
  if (drawn.get(id) === now) return;
  drawn.set(id, now);
  $(id).replaceChildren(...nodes);
}

const others = () =>
  Object.entries(state.others).sort(([, a], [, b]) => b.sentAt - a.sentAt);

// How many tabs there will be once every computer's are put together.
function mergedCount() {
  const most = new Map();
  for (const tabs of [state.tabs, ...others().map(([, other]) => other.tabs)]) {
    const count = new Map();
    for (const { url } of tabs) count.set(url, (count.get(url) || 0) + 1);
    for (const [url, n] of count) most.set(url, Math.max(n, most.get(url) || 0));
  }
  return [...most.values()].reduce((sum, n) => sum + n, 0);
}

function renderComputers(same) {
  const linked = same || merging;
  $("computers").classList.toggle("linked", linked);
  $("link").setAttribute("aria-checked", linked);
  $("link").replaceChildren(icon(linked ? "link" : "unlink"));
  $("here").firstChild.textContent = state.tabs.length;
  const { scrollLeft } = $("others");
  const screens = [...others().map(([id, other]) => {
    const button = element("button", {
      type: "button", className: "computer", title: other.name,
      onclick: () => {
        chosen = id;
        notesShown = false;
        removing = null;
        $("search").value = "";
        render();
      },
    }, element("span", { className: "screen", textContent: other.tabs.length }),
    element("span", { className: "name", textContent: other.name }));
    button.setAttribute("aria-pressed", id === chosen);
    return button;
  }), ...state.unreadable.map((id) => {
    const sure = removing === id;
    const button = element("button", {
      type: "button", className: "computer bad missing",
      onclick: () => {
        if (sure) act("forget", { computerId: id });
        removing = sure ? null : id;
        render();
      },
    }, element("span", { className: "screen" }, icon(sure ? "check" : "alert")),
    element("span", { className: "name", textContent: "?" }));
    label(button, t(sure ? "removeSure" : "remove"));
    return button;
  })];
  if (!others().length && !state.unreadable.length) {
    const screen = element("span", { className: "screen" }, icon("plus"));
    screens.push(element("button", {
      type: "button", className: "computer missing", title: t("addComputer"),
      onclick: () => chrome.runtime.openOptionsPage(),
    }, screen, element("span", { className: "name", textContent: t("addComputer") })));
  }
  draw("others", [...others().map(([id]) => id), ...state.unreadable, removing], screens);
  $("others").scrollLeft = scrollLeft;
  $("merge").hidden = !merging;
  $("mergeYes").replaceChildren(icon("link"), t("merge", mergedCount()));
}

function computerHeading(id) {
  const other = state.others[id];
  const sure = removing === id;
  const bin = iconButton(sure ? "check" : "trash", t(sure ? "removeSure" : "remove"), () => {
    if (sure) act("forget", { computerId: id });
    removing = sure ? null : id;
    render();
  });
  bin.classList.toggle("bad", sure);
  const parts = [icon("clock"), element("span", { textContent: ago(other.sentAt) })];
  if (other.tabs.length && state.mode.value === "separate") {
    parts.push(iconButton("openAll", t("openAll"), () => act("openAll", { computerId: id })));
  }
  return [...parts, bin];
}

// Tabs closed together, with their window, can come back together.
function closedRows(closed, reopen) {
  return closed.flatMap(([id, entry], i) => {
    const single = reopen([id, entry]);
    const ids = closed.filter(([, other]) => other.t === entry.t).map(([other]) => other);
    if (ids.length === 1) return [single];
    single.className = "together";
    if (closed[i - 1]?.[1].t === entry.t) return [single];
    const all = element("button", {
      type: "button", className: "tab all", onclick: () => act("reopen", { ids }),
    }, icon("openAll"), element("span", { textContent: ids.length }));
    label(all, t("openAll"));
    return [element("li", {}, all), single];
  });
}

function renderList(same) {
  const closed = Object.entries(state.shared)
    .filter(([, entry]) => entry.closed && entry.url).sort(([, a], [, b]) => b.t - a.t);
  const query = $("search").value.trim().toLowerCase();
  const matches = ({ url, title }) => `${title}\n${url}`.toLowerCase().includes(query);
  const reopen = ([id, entry]) => row(entry, ago(entry.t), () => act("reopen", { ids: [id] }));
  const show = (tab, note) => row(tab, note, (background) => open(tab.url, background));

  let heading = [];
  let rows = [];
  if (query) {
    rows = same
      ? [...state.tabs.filter(matches).map((tab) => show(tab)),
        ...closed.filter(([, entry]) => matches(entry)).map(reopen)]
      : others().flatMap(([, other]) => other.tabs.filter(matches).map((tab) => show(tab, other.name)));
  } else if (chosen) {
    heading = computerHeading(chosen);
    // What was looked at there last comes first.
    rows = state.others[chosen].tabs.toSorted((a, b) => (b.used || 0) - (a.used || 0))
      .map((tab) => show(tab));
  } else if (closed.length) {
    heading = [icon("clock"), element("span", { textContent: t("recentlyClosed") })];
    rows = closedRows(closed.slice(0, CLOSED_SHOWN), reopen);
  }

  const total = same ? state.tabs.length + closed.length
    : others().reduce((sum, [, other]) => sum + other.tabs.length, 0);
  $("find").hidden = total < SEARCH_FROM && !query;
  $("heading").hidden = !heading.length;
  draw("heading", [chosen, removing], heading);
  const { scrollTop } = $("list");
  draw("list", closed.map(([id]) => id), rows);
  $("list").scrollTop = scrollTop;
}

const editNote = (id, values) => ask("note", { id, ...values }).catch((error) => {
  actionError = error.message;
  render();
});

function noteRow([id, { text, done }]) {
  const box = element("input", {
    type: "checkbox", checked: done, onchange: () => editNote(id, { done: box.checked }),
  });
  box.setAttribute("aria-label", text);
  const field = element("input", {
    type: "text", value: text, title: text, maxLength: 2000,
    onchange: () => editNote(id, { text: field.value }),
    onkeydown: (event) => event.key === "Enter" && field.blur(),
  });
  field.setAttribute("aria-label", text);
  const bin = iconButton("trash", t("removeNote"), () => editNote(id, { text: "" }));
  return element("li", { className: done ? "note done" : "note" }, box, field, bin);
}

function renderNotes() {
  const notes = listNotes(state.notes);
  const open = notes.filter(([, note]) => !note.done).length;
  $("showNotes").replaceChildren(icon("list"), ...(open ? [String(open)] : []));
  $("showNotes").setAttribute("aria-pressed", notesShown);
  $("notes").hidden = !notesShown;
  $("tabs").hidden = notesShown;
  // Do not pull a line away from under someone who is writing in it.
  if (document.activeElement.matches("#noteList input[type=text]")) return;
  const { scrollTop } = $("noteList");
  $("noteList").replaceChildren(...notes.map(noteRow));
  $("noteList").scrollTop = scrollTop;
}

function render() {
  const same = state.mode.value === "same";
  if (!state.others[chosen]) chosen = null;
  if (!chosen && !same) chosen = others()[0]?.[0] || null;

  // Replacing what has the focus would throw a keyboard user back to the top.
  const focused = document.activeElement;
  const place = ["others", "heading", "list"].map((id) =>
    [id, [...$(id).querySelectorAll("button")].indexOf(focused)]).find(([, i]) => i >= 0);

  renderComputers(same);
  renderList(same);
  renderNotes();
  if (place) $(place[0]).querySelectorAll("button")[place[1]]?.focus();

  $("update").hidden = !isNewer(update?.version, chrome.runtime.getManifest().version);
  const problem = actionError || (state.error && errorText(state.error));
  $("problem").hidden = !problem;
  $("problem").querySelector("span").textContent = problem || "";
  $("reconnect").hidden = !["token", "missing", "passphrase"].includes(state.error);
  $("syncNow").replaceChildren(icon(busy ? "sync" : state.error ? "alert" : "check"),
    state.lastSync ? ago(state.lastSync) : "");
  $("syncNow").classList.toggle("busy", busy);
  $("syncNow").classList.toggle("bad", Boolean(state.error) && !busy);
}

async function load() {
  ({ account, state, update } = await chrome.storage.local.get(["account", "state", "update"]));
  // An older version may have left a state without these.
  state = { unreadable: [], notes: {}, ...state };
  if (account && state.mode) render();
}

await load();
if (!account) {
  // There is nothing to see yet, so go straight to setting up.
  await chrome.runtime.openOptionsPage();
  window.close();
} else {
  prepare();
  $("main").hidden = $("footer").hidden = false;
  render();
  $("settings").onclick = $("reconnect").onclick = () => chrome.runtime.openOptionsPage();
  $("syncNow").onclick = () => !busy && act("sync");
  $("link").onclick = () => {
    notesShown = false;
    if (state.mode.value === "same") {
      act("mode", { value: "separate" });
    } else if (merging || !others().length) {
      merging = false;
      if (!others().length) act("mode", { value: "same" });
    } else {
      merging = true;
    }
    render();
    if (merging) $("mergeYes").focus();
  };
  $("mergeYes").onclick = () => {
    merging = false;
    chosen = null;
    act("mode", { value: "same" });
  };
  $("mergeNo").onclick = () => {
    merging = false;
    render();
    $("link").focus();
  };
  $("showNotes").onclick = () => {
    notesShown = !notesShown;
    render();
    if (notesShown) $("newNote").focus();
  };
  $("noteList").addEventListener("focusout", () => setTimeout(render));
  $("add").onsubmit = (event) => {
    event.preventDefault();
    const text = $("newNote").value;
    $("newNote").value = "";
    if (text.trim()) editNote(crypto.randomUUID(), { text });
  };
  $("search").oninput = render;
  $("search").onkeydown = (event) => {
    if (event.key === "Enter") $("list").querySelector("button")?.click();
    if (event.key === "ArrowDown") $("list").querySelector("button")?.focus();
  };
  $("list").onkeydown = (event) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const buttons = [...$("list").querySelectorAll("button")];
    const next = buttons.indexOf(document.activeElement) + step;
    (next < 0 && !$("find").hidden ? $("search") : buttons[next])?.focus();
  };
  if (!$("find").hidden) $("search").focus();
  chrome.storage.onChanged.addListener(load);
  act("sync");
}
