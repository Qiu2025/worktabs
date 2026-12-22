import { icon } from "./icons.js";
import { listNotes } from "./notes.js";
import {
  ago, ask, element, errorText, iconButton, isArmed, label, matchVersions, prepare, pressTwice, t,
} from "./ui.js";
import { isNewer } from "./update.js";
import { describeTab, faviconUrl } from "./urls.js";

const CLOSED_SHOWN = 50;
const LOST_MS = 60 * 60 * 1000;
const SEARCH_FROM = 8; // fewer tabs than this are seen at a glance
const $ = (id) => document.getElementById(id);

let account, state, update, joining;
let page = null; // the one being looked at, if it can be synced
let chosen = null; // the computer whose tabs are listed, or "here"
const unfolded = new Set(); // the names of the windows there whose tabs are shown
let explaining = false; // mirroring was pressed, not yet confirmed
let view = "tabs"; // or "notes" or "settings"
const answering = new Set(); // the computers that were just let in or turned away
let wanted = null; // the mode just chosen, until it is stored
let wasSame = null;
let actionError = null;

const fail = (error) => {
  actionError = error;
};

// Returns whether it worked.
async function act(type, values) {
  actionError = null;
  render();
  let worked = true;
  try {
    await ask(type, values);
  } catch (error) {
    worked = false;
    fail(error);
  }
  if (type === "mode") wanted = null;
  await load();
  return worked;
}

function setMode(value) {
  wanted = value;
  act("mode", { value });
}

const forget = (id) => act("forget", { computerId: id });

function binButton(id, text, remove) {
  const sure = isArmed(id);
  const button = iconButton("trash", sure ? t("removeSure") : text,
    (event) => pressTwice(event, id, render, remove));
  button.classList.toggle("armed", sure);
  return button;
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
  button.onauxclick = (event) => {
    if (event.button === 1) onOpen(true);
  };
  return element("li", {}, button);
}

// Draws only what changed: replacing a button that is being pressed would lose
// the click. The key stands for what a handler knows and the page does not show.
const drawn = new Map();
function draw(id, key, nodes) {
  const now = JSON.stringify([key, nodes.map((node) => node.outerHTML ?? node)]);
  if (drawn.get(id) === now) return;
  drawn.set(id, now);
  $(id).replaceChildren(...nodes);
}

// Even a changed button must not be replaced between press and release.
let pressed = false;
let late = false;
addEventListener("pointerdown", () => { pressed = true; }, true);
for (const type of ["pointerup", "pointercancel", "blur"]) {
  addEventListener(type, (event) => {
    if (type === "blur" && event.target !== window) return;
    pressed = false;
    if (late) setTimeout(render);
  }, true);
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

// What was closed is still there after leaving the tabs that are shared.
const closedTabs = () => Object.entries({ ...state.closed, ...state.shared })
  .filter(([, entry]) => entry.closed && entry.url)
  .sort(([, a], [, b]) => b.t - a.t || (b.used || 0) - (a.used || 0));

// Whether windows are missing since the browser started, so they come first.
const justLost = () => Date.now() - state.lost < LOST_MS &&
  Object.values(state.closed).some((entry) => entry.t === state.lost);

function choose(id) {
  // With separate tabs there is always one to look at.
  chosen = wasSame && view === "tabs" && chosen === id ? null : id;
  view = "tabs";
  explaining = false;
  unfolded.clear();
  $("search").value = "";
  render();
}

function answer(type, id) {
  answering.add(id);
  act(type, { id }).finally(() => {
    answering.delete(id);
    render();
  });
}

const codeBox = (text, code, note, ...actions) => element("section", {},
  element("p", { textContent: text }),
  element("strong", { textContent: `${code.slice(0, 3)} ${code.slice(3)}` }),
  ...(note ? [element("small", { textContent: note })] : []),
  element("div", { className: "actions" }, ...actions));

// Another computer that wants to join this one, or this one waiting for that.
function renderAsking(waiting) {
  const asking = state.asking || [];
  const boxes = asking.map(({ id, name, code }) => {
    const button = (type, className, textContent) => element("button", {
      type: "button", className, textContent,
      disabled: answering.has(id), onclick: () => answer(type, id),
    });
    return codeBox(t("wantsIn", name), code, t("compareCode"),
      button("turnAway", "bare", t("refuse")), button("letIn", "primary", t("accept")));
  });
  if (waiting) {
    boxes.push(codeBox(t("waitingToBeLetIn"), joining.code, "", element("button", {
      type: "button", className: "bare", textContent: t("usePassphrase"),
      onclick: () => chrome.runtime.openOptionsPage(),
    })));
  }
  draw("asking", asking.map(({ id }) => id), boxes);
}

function renderMode(same) {
  // One computer has nothing to mirror.
  $("mode").hidden = !same && !others().length;
  $("separate").setAttribute("aria-pressed", !same);
  $("mirrored").setAttribute("aria-pressed", same);
  $("mirrored").setAttribute("aria-expanded", explaining);
  $("explain").hidden = !explaining;
  $("browse").hidden = explaining;
  $("mirrorNow").textContent = t("mirrorNow", mergedCount());
}

function renderComputers(same) {
  $("computers").classList.toggle("linked", same);
  draw("link", null, [icon(same ? "link" : "unlink")]);
  $("here").firstChild.textContent = state.tabs.length;
  $("here").disabled = same || !others().length || !closedTabs().length;
  const shown = view === "tabs" && !explaining ? chosen : null; // the rest belongs to no computer
  $("here").setAttribute("aria-pressed", shown === "here");
  const { scrollTop } = $("others");
  const readable = others().map(([id, other]) => {
    const button = element("button", {
      type: "button", className: "computer", title: other.name,
      onclick: () => choose(id),
    }, element("span", { className: "screen", textContent: other.tabs.length }),
    element("span", { className: "name", textContent: other.name }));
    button.setAttribute("aria-pressed", id === shown);
    return button;
  });
  const unreadable = state.unreadable.map((id) => {
    const sure = isArmed(id);
    const button = element("button", {
      type: "button", className: `computer bad missing${sure ? " armed" : ""}`,
      onclick: (event) => pressTwice(event, id, render, () => forget(id)),
    }, element("span", { className: "screen" }, icon(sure ? "trash" : "alert")),
    element("span", { className: "name", textContent: "?" }));
    label(button, t(sure ? "removeSure" : "remove"));
    return button;
  });
  const screens = [...unreadable, ...readable];
  $("others").classList.toggle("many", screens.length > 2);
  if (!screens.length) {
    const screen = element("span", { className: "screen" }, icon("plus"));
    screens.push(element("button", {
      type: "button", className: "computer missing", title: t("addComputer"),
      onclick: () => chrome.runtime.openOptionsPage(),
    }, screen, element("span", { className: "name", textContent: t("addComputer") })));
  }
  draw("others", [...others().map(([id]) => id), ...state.unreadable], screens);
  $("others").scrollTop = scrollTop;
}

function computerHeading(id) {
  const other = state.others[id];
  const parts = [icon("clock"), element("span", { textContent: ago(other.sentAt) })];
  // Several windows are opened one by one.
  if (new Set(other.tabs.map((tab) => tab.win)).size === 1 && state.mode.value === "separate") {
    parts.push(iconButton("openAll", t("openAll"), () => act("openAll", { computerId: id })));
  }
  return [...parts, binButton(id, t("remove"), () => forget(id))];
}

// A window as one line, with its tabs below once it is unfolded.
function windowRows(key, inside, note, show, onOpenAll) {
  const open = unfolded.has(key);
  const text = inside[0].title || inside[0].url;
  const button = element("button", {
    type: "button", className: "tab window", title: text,
    onclick: () => {
      if (!unfolded.delete(key)) unfolded.add(key);
      render();
    },
  }, element("span", { className: "frame", textContent: inside.length }),
  element("span", { textContent: text }));
  if (note) button.append(element("small", { textContent: note }));
  button.setAttribute("aria-expanded", open);
  const heading = element("li", { className: "windowRow" }, button);
  if (onOpenAll) heading.append(iconButton("openAll", t("openAll"), onOpenAll));
  const rows = open ? inside.map(show) : [];
  for (const row of rows) row.className = "together";
  return [heading, ...rows];
}

// Tabs closed together, with their window, can come back together, and so can
// all windows that went at once, as in a shutdown.
function closedRows(closed, reopen) {
  const windows = [...Map.groupBy(closed, ([, { t, win }]) => `${t} ${win}`)].slice(0, CLOSED_SHOWN);
  const ids = (items) => items.map(([id]) => id);
  return windows.flatMap(([key, items], i) => {
    const [, { t: at }] = items[0];
    const rows = items.length === 1 ? [reopen(items[0])] : windowRows(key,
      items.map(([id, entry]) => ({ ...entry, id })), ago(at), (entry) => reopen([entry.id, entry]),
      () => act("reopen", { ids: ids(items) }));
    const atOnce = closed.filter(([, entry]) => entry.t === at);
    if (atOnce.length === items.length || windows[i - 1]?.[1][0][1].t === at) return rows;
    const all = element("button", {
      type: "button", className: "tab all", onclick: () => act("reopen", { ids: ids(atOnce) }),
    }, icon("openAll"), element("span", { textContent: t("reopenAll", atOnce.length) }));
    return [element("li", {}, all), ...rows];
  });
}

// The tabs of another computer, what was looked at last first. They are easier
// to find by window, unless there is only one.
function computerRows(id, same, show) {
  const tabs = state.others[id].tabs.toSorted((a, b) => (b.used || 0) - (a.used || 0));
  const windows = [...Map.groupBy(tabs, (tab) => tab.win)];
  if (windows.length < 2) return tabs.map((tab) => show(tab));
  return windows.flatMap(([win, inside]) => (inside.length === 1 ? [show(inside[0])]
    : windowRows(win, inside, "", (tab) => show(tab),
      !same && (() => act("openAll", { computerId: id, win })))));
}

function renderList(same) {
  const closed = closedTabs();
  const query = $("search").value.trim().toLowerCase();
  const matches = ({ url, title }) => `${title}\n${url}`.toLowerCase().includes(query);
  const reopen = ([id, entry]) => row(entry, ago(entry.t), () => act("reopen", { ids: [id] }));
  const show = (tab, note) => row(tab, note, (background) => open(tab.url, background));

  let heading = [];
  let rows = [];
  if (query) {
    const here = new Set(state.tabs.map(({ url }) => url));
    const elsewhere = same ? [] : others().flatMap(([, { name, tabs }]) =>
      tabs.filter((tab) => matches(tab) && !here.has(tab.url)).map((tab) => show(tab, name)));
    rows = [...state.tabs.filter(matches).map((tab) => show(tab)), ...elsewhere,
      ...closed.filter(([, entry]) => matches(entry)).map(reopen)];
  } else if (chosen && chosen !== "here") {
    heading = computerHeading(chosen);
    rows = computerRows(chosen, same, show);
  } else if (closed.length) {
    heading = [icon("clock"), element("span", { textContent: t("recentlyClosed") })];
    rows = closedRows(closed, reopen);
  }

  const total = (same ? [] : others()).reduce((sum, [, other]) => sum + other.tabs.length,
    state.tabs.length + closed.length);
  $("find").hidden = total < SEARCH_FROM && !query;
  $("heading").hidden = !heading.length;
  draw("heading", chosen, heading);
  const { scrollTop } = $("list");
  draw("list", [closed.map(([id]) => id), chosen], rows);
  $("list").scrollTop = scrollTop;
}

const editNote = (id, values) => ask("note", { id, ...values }).catch((error) => {
  fail(error);
  drawn.delete("noteList"); // shows what is stored, not what was tried
  render();
  return false;
});

function pageButton({ url }, text, onclick) {
  const button = element("button", { type: "button", className: "bare page", onclick },
    element("img", { src: faviconUrl(url), alt: "" }));
  label(button, text);
  return button;
}

function noteRow([id, { text, url, done }]) {
  const box = element("input", {
    type: "checkbox", checked: done, onchange: () => editNote(id, { done: box.checked }),
  });
  box.setAttribute("aria-label", text);
  const field = element("input", {
    type: "text", value: text, title: text, maxLength: 2000,
    onchange: () => editNote(id, { text: field.value }),
    onkeydown: (event) => {
      if (event.key === "Enter") field.blur();
    },
  });
  field.setAttribute("aria-label", text);
  const bin = binButton(id, t("removeNote"), () => editNote(id, { text: "" }));
  const parts = [box, field, bin];
  if (url) parts.splice(1, 0, pageButton({ url }, text, () => open(url)));
  return element("li", { className: done ? "note done" : "note" }, ...parts);
}

function renderNotes() {
  const notes = listNotes(state.notes);
  const open = notes.filter(([, note]) => !note.done).length;
  draw("showNotes", null, [icon("list"), ...(open ? [String(open)] : [])]);
  const known = !page || notes.some(([, note]) => note.url === page.url && !note.done);
  // One that was ticked is wanted again.
  const [ticked] = notes.find(([, note]) => note.url === page?.url) || [];
  draw("addPage", [page, ticked], known ? [] : [pageButton(page, t("addPage"), () =>
    (ticked ? editNote(ticked, { done: false })
      : editNote(crypto.randomUUID(), { text: page.title || page.url, url: page.url })))]);
  // Do not pull a line away from under someone who is writing in it.
  if (document.activeElement.matches("#noteList input[type=text]")) return;
  const { scrollTop } = $("noteList");
  draw("noteList", notes, notes.map(noteRow));
  $("noteList").scrollTop = scrollTop;
}

function renderSettings() {
  if (document.activeElement !== $("rename")) $("rename").value = account.name;
  $("spare").hidden = !account.passphrase;
  if (account.passphrase) $("passphrase").value = account.passphrase;
  const sure = isArmed("disconnect");
  $("disconnect").classList.toggle("armed", sure);
  draw("disconnect", null, [icon($("disconnect").disabled ? "sync" : "unlink"),
    element("span", { textContent: t(sure ? "disconnectSure" : "disconnect") })]);
}

function reveal(visible) {
  $("passphrase").type = visible ? "text" : "password";
  $("show").setAttribute("aria-pressed", visible);
  label($("show"), t(visible ? "hide" : "show"));
}

function show(next) {
  view = next;
  explaining = false;
  reveal(false);
  render();
}

// Shows for a moment that it worked.
function confirm(node, before) {
  node.replaceChildren(icon("check"));
  setTimeout(() => node.replaceChildren(icon(before)), 1_500);
}

async function disconnect() {
  $("disconnect").disabled = true;
  $("disconnect").classList.add("busy");
  const worked = await act("disconnect");
  $("disconnect").disabled = false;
  $("disconnect").classList.remove("busy");
  if (worked) startSetup();
  else render();
  return worked;
}

function render() {
  late = pressed;
  if (pressed) return;
  const same = (wanted || state.mode.value) === "same";
  if (same !== wasSame) chosen = null;
  wasSame = same;
  if (chosen === "here" ? !closedTabs().length : !state.others[chosen]) chosen = null;
  if (!chosen && !same) chosen = justLost() ? "here" : others()[0]?.[0] || null;
  if (same || !others().length) explaining = false;
  const waiting = state.error === "passphrase" && joining?.code;

  // Replacing what has the focus would throw a keyboard user back to the top.
  const focused = document.activeElement;
  const place = ["asking", "others", "heading", "list", "noteList"].map((id) =>
    [id, [...$(id).querySelectorAll("button, input")].indexOf(focused)]).find(([, i]) => i >= 0);

  for (const [id, name] of [["tabs", "tabs"], ["notes", "notes"], ["options", "settings"]]) {
    $(id).hidden = view !== name;
  }
  $("showNotes").setAttribute("aria-pressed", view === "notes");
  $("settings").setAttribute("aria-pressed", view === "settings");
  renderAsking(waiting);
  renderMode(same);
  renderComputers(same);
  renderList(same);
  renderNotes();
  renderSettings();
  if (place) $(place[0]).querySelectorAll("button, input")[place[1]]?.focus();

  $("update").hidden = state.error !== "newer" &&
    !isNewer(update?.version, chrome.runtime.getManifest().version);
  const problem = actionError?.message || (state.error && !waiting && errorText(state.error)) ||
    (!navigator.onLine && t("offline"));
  $("problem").hidden = !problem;
  $("problem").querySelector("span").textContent = problem || "";
  $("problem").classList.toggle("bad", Boolean(actionError || state.error));
  $("reconnect").hidden = waiting || state.error !== "passphrase";
}

async function load() {
  const stored = await chrome.storage.local.get(["account", "state", "update", "joining"]);
  if (!stored.account) return; // not set up, or just disconnected
  ({ account, update, joining } = stored);
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  page = tab && describeTab(tab).url ? describeTab(tab) : null;
  // An older version may have left a state without these.
  state = { unreadable: [], notes: {}, closed: {}, ...stored.state };
  if (state.mode) render();
}

async function startSetup() {
  await chrome.runtime.openOptionsPage();
  window.close();
}

await matchVersions();
await load();
if (!account) {
  // There is nothing to see yet, so go straight to setting up.
  await startSetup();
} else {
  prepare();
  $("separate").title = t("separateNote");
  $("mirrored").title = t("mirroredNote");
  reveal(false);
  $("main").hidden = $("footer").hidden = false;
  render();
  $("addComputer").onclick = $("reconnect").onclick = () => chrome.runtime.openOptionsPage();
  for (const type of ["online", "offline"]) addEventListener(type, render);
  $("separate").onclick = () => {
    if (wanted) return;
    if (state.mode.value === "same") setMode("separate");
    show("tabs");
  };
  $("mirrored").onclick = () => {
    if (wanted) return;
    view = "tabs";
    explaining = state.mode.value !== "same";
    render();
    if (explaining) $("mirrorYes").focus();
  };
  $("here").onclick = () => choose("here");
  $("mirrorYes").onclick = () => {
    explaining = false;
    setMode("same");
    $("mirrored").focus();
  };
  $("mirrorNo").onclick = () => {
    show("tabs");
    $("mirrored").focus();
  };
  $("showNotes").onclick = () => {
    show(view === "notes" ? "tabs" : "notes");
    if (view === "notes") $("newNote").focus();
  };
  $("settings").onclick = () => show(view === "settings" ? "tabs" : "settings");
  $("rename").onfocus = () => $("rename").select();
  $("rename").onblur = () => setTimeout(render); // back to the name if it was left empty
  $("rename").onkeydown = (event) => {
    if (event.key === "Enter") $("rename").blur();
  };
  $("rename").onchange = async () => {
    const name = $("rename").value.trim();
    if (name && await act("rename", { name })) confirm($("rename").nextElementSibling, "edit");
  };
  $("show").onclick = () => reveal($("passphrase").type === "password");
  $("passphrase").onfocus = () => $("passphrase").select();
  $("copy").onclick = async () => {
    await navigator.clipboard.writeText(account.passphrase);
    confirm($("copy"), "copy");
  };
  $("disconnect").onclick = (event) => pressTwice(event, "disconnect", render, disconnect);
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
    const buttons = [...$("list").querySelectorAll(".tab")];
    const next = buttons.indexOf(document.activeElement) + step;
    (next < 0 && !$("find").hidden ? $("search") : buttons[next])?.focus();
  };
  if (!$("find").hidden) $("search").focus();
  chrome.storage.onChanged.addListener(load);
  act("sync");
}
