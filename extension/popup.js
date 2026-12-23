import { MAX_BYTES } from "./drive.js";
import { icon } from "./icons.js";
import { editNote, listNotes } from "./notes.js";
import { putFile } from "./outbox.js";
import { addedBox, addedComputer, requestBoxes, waitingBox } from "./pairing.js";
import {
  ago, ask, dayOf, draw, element, errorText, iconButton, isArmed, label, matchVersions, prepare, pressTwice, redraw, sizeOf, t,
} from "./ui.js";
import { isNewer } from "./update.js";
import { describeTab, faviconUrl, isSyncable } from "./urls.js";

const CLOSED_SHOWN = 50;
const OLD_MS = 24 * 60 * 60 * 1000; // when to show the age of a computer's tabs
const VIEWS = [["tabs", "tabs"], ["closed", "closed"], ["notes", "notes"], ["find", "search"], ["options", "settings"]];
const BUTTONS = [["showTabs", "tabs"], ["showClosed", "closed"], ["showNotes", "notes"], ["showSearch", "search"], ["settings", "settings"]];
const $ = (id) => document.getElementById(id);

// Features that can be turned off in the settings, for this computer only.
const FEATURES = { closed: true, notes: true, files: false };

let account, state, update, joining, features;
let chosen = null; // the computer whose tabs are listed
const expanded = new Set(); // names of its windows that are expanded
let explaining = false; // Mirrored was clicked but not confirmed yet
// Can also be "closed", "notes", "search" or "settings". The help page may request a
// view.
let { show: view = "tabs" } = await chrome.storage.session.get("show");
chrome.storage.session.remove("show");
let pendingMode = null; // the mode just chosen, until it is stored
let wasMirrored = null;
let actionError = null;
let jobs = []; // file uploads and downloads; see transfers.js

const fail = (error) => {
  actionError = error;
};

// Returns whether it succeeded.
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
  if (type === "mode") pendingMode = null;
  await load();
  return worked;
}

function setMode(value) {
  pendingMode = value;
  act("mode", { value });
}

const forget = (id) => act("forget", { computerId: id });

function deleteButton(id, text, remove, quick) {
  const sure = isArmed(id);
  const button = iconButton("trash", sure ? t("removeConfirm") : text,
    (event) => pressTwice(event, id, render, remove, quick));
  button.classList.add("bin");
  button.classList.toggle("armed", sure);
  return button;
}

// Switches to the tab if the page is already open.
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

// Don't replace a button between press and release, even if it changed, or the click
// would be lost.
let pressed = false;
let renderPending = false;
addEventListener("pointerdown", () => { pressed = true; }, true);
for (const type of ["pointerup", "pointercancel", "blur"]) {
  addEventListener(type, (event) => {
    if (type === "blur" && event.target !== window) return;
    pressed = false;
    if (renderPending) setTimeout(render);
  }, true);
}

const others = () =>
  Object.entries(state.others).sort(([, a], [, b]) => b.sentAt - a.sentAt);

// How many tabs there will be after combining those of all computers.
function mergedCount() {
  const most = new Map();
  for (const tabs of [state.tabs, ...others().map(([, other]) => other.tabs)]) {
    const count = new Map();
    for (const { url } of tabs) count.set(url, (count.get(url) || 0) + 1);
    for (const [url, n] of count) most.set(url, Math.max(n, most.get(url) || 0));
  }
  return [...most.values()].reduce((sum, n) => sum + n, 0);
}

// Includes tabs that were closed in Mirrored mode, even after leaving it.
const closedTabs = () => Object.entries({ ...state.closed, ...state.shared })
  .filter(([, entry]) => entry.closed && entry.url)
  .sort(([, a], [, b]) => b.t - a.t || (b.used || 0) - (a.used || 0));

// Tabs that were open when the browser was last closed and weren't restored.
const lostTabs = () => (features.closed && state.lostAt
  ? Object.entries(state.closed).filter(([, entry]) => entry.t === state.lostAt) : []);

function selectComputer(id) {
  // In Separate mode, one computer is always selected.
  chosen = wasMirrored && view === "tabs" && chosen === id ? null : id;
  view = "tabs";
  explaining = false;
  expanded.clear();
  render();
}

// Shows computers that want to connect, or the code if this one is waiting for
// approval.
function renderRequests(waiting) {
  const added = addedComputer(state);
  const boxes = requestBoxes(state, act, render);
  if (added) boxes.push(addedBox(added));
  if (waiting) boxes.push(waitingBox(joining.code, () => chrome.runtime.openOptionsPage()));
  draw("joinRequests", (state.joinRequests || []).map(({ id }) => id), boxes);
}

function renderMode(mirrored) {
  // With only one computer, there is nothing to mirror.
  $("mode").hidden = !mirrored && !others().length;
  $("separate").setAttribute("aria-pressed", !mirrored);
  $("mirrored").setAttribute("aria-pressed", mirrored);
  $("mirrored").setAttribute("aria-expanded", explaining);
  $("explain").hidden = !explaining;
  $("browse").hidden = explaining;
  $("mirrorNow").textContent = t("mirrorNow", mergedCount());
}

function renderComputers(mirrored) {
  $("computers").classList.toggle("linked", mirrored);
  draw("link", null, mirrored ? [icon("link")] : []);
  $("here").firstChild.textContent = state.tabs.length;
  const shown = view === "tabs" && !explaining ? chosen : null;
  const { scrollTop } = $("others");
  const readable = others().map(([id, other]) => {
    const button = element("button", {
      type: "button", className: "computer", title: other.name,
      onclick: () => selectComputer(id),
    }, element("span", { className: "screen", textContent: other.tabs.length }),
    element("span", { className: "name", textContent: other.name }));
    button.setAttribute("aria-pressed", id === shown);
    return button;
  });
  // The settings show what to do about these.
  const unreadable = state.unreadable.map(() => element("button", {
    type: "button", className: "computer bad missing", title: t("unknown"), onclick: () => show("settings"),
  }, element("span", { className: "screen" }, icon("alert")),
  element("span", { className: "name", textContent: t("unknown") })));
  const screens = [...unreadable, ...readable];
  $("computers").classList.toggle("many", screens.length > 1);
  $("computers").hidden = !screens.length;
  $("alone").hidden = screens.length > 0 || $("joinRequests").childElementCount > 0;
  draw("others", [...others().map(([id]) => id), ...state.unreadable], screens);
  $("others").scrollTop = scrollTop;
}

// A window as a single row, with its tabs listed below when expanded.
function windowRows(key, inside, show, onOpenAll) {
  const open = expanded.has(key);
  const text = inside[0].title || inside[0].url;
  const button = element("button", {
    type: "button", className: "tab window", title: text,
    onclick: () => {
      if (!expanded.delete(key)) expanded.add(key);
      render();
    },
  }, element("span", { className: "frame", textContent: inside.length }),
  element("span", { textContent: text }));
  button.setAttribute("aria-expanded", open);
  const heading = element("li", { className: "windowRow" }, button);
  if (onOpenAll) heading.append(iconButton("openAll", t("openAll"), onOpenAll));
  const rows = open ? inside.map(show) : [];
  for (const row of rows) row.className = "together";
  return [heading, ...rows];
}

// Groups closed tabs by day. Tabs that were closed together can be restored
// together, either one window or, for example after a shutdown, all windows at once.
function closedRows(closed, reopen) {
  const windows = [...Map.groupBy(closed, ([, { t, win }]) => `${t} ${win}`)].slice(0, CLOSED_SHOWN);
  const ids = (items) => items.map(([id]) => id);
  return windows.flatMap(([key, items], i) => {
    const [, { t: at }] = items[0];
    const before = windows[i - 1]?.[1][0][1].t;
    const day = dayOf(at);
    const head = i && dayOf(before) === day ? [] : [element("li", { className: "day", textContent: day })];
    const rows = items.length === 1 ? [reopen(items[0])] : windowRows(key,
      items.map(([id, entry]) => ({ ...entry, id })), (entry) => reopen([entry.id, entry]),
      () => act("reopen", { ids: ids(items) }));
    const atOnce = closed.filter(([, entry]) => entry.t === at);
    if (atOnce.length === items.length || before === at) return [...head, ...rows];
    return [...head, allButton(t("reopenAll", atOnce.length), () => act("reopen", { ids: ids(atOnce) })), ...rows];
  });
}

const allButton = (text, onclick) => element("li", {}, element("button", {
  type: "button", className: "tab all", onclick,
}, icon("openAll"), element("span", { textContent: text })));

// The tabs of another computer, most recently used first. They are grouped by window
// if there is more than one.
function computerRows(id, mirrored, show) {
  const tabs = state.others[id].tabs.toSorted((a, b) => (b.used || 0) - (a.used || 0));
  const windows = [...Map.groupBy(tabs, (tab) => tab.win)];
  if (windows.length < 2) {
    const all = !mirrored && tabs.length > 1 &&
      allButton(t("openAllTabs", tabs.length), () => act("openAll", { computerId: id }));
    return [...(all ? [all] : []), ...tabs.map((tab) => show(tab))];
  }
  return windows.flatMap(([win, inside]) => (inside.length === 1 ? [show(inside[0])]
    : windowRows(win, inside, (tab) => show(tab),
      !mirrored && (() => act("openAll", { computerId: id, win })))));
}

const emptyRow = (text) => element("li", { className: "emptyRow", textContent: text });

function renderList(mirrored) {
  const closed = features.closed ? closedTabs() : [];
  const query = $("search").value.trim().toLowerCase();
  const matches = ({ url, title }) => `${title}\n${url}`.toLowerCase().includes(query);
  const reopen = ([id, entry], note) => row(entry, note, () => act("reopen", { ids: [id] }));
  const show = (tab, note) => row(tab, note, (background) => open(tab.url, background));

  let results = [];
  if (view === "search" && query) {
    const here = new Set(state.tabs.map(({ url }) => url));
    const elsewhere = mirrored ? [] : others().flatMap(([, { name, tabs }]) =>
      tabs.filter((tab) => matches(tab) && !here.has(tab.url)).map((tab) => show(tab, name)));
    results = [...elsewhere, ...state.tabs.filter(matches).map((tab) => show(tab)),
      ...closed.filter(([, entry]) => matches(entry)).map((item) => reopen(item, ago(item[1].t)))];
    if (!results.length) results = [emptyRow(t("noResults"))];
  }

  let rows = [];
  if (chosen) {
    rows = computerRows(chosen, mirrored, show);
    if (!rows.length) rows = [emptyRow(t("noTabs"))];
    const { sentAt } = state.others[chosen];
    if (Date.now() - sentAt > OLD_MS) rows.unshift(emptyRow(t("synced", ago(sentAt))));
  } else if (mirrored) {
    const behind = others().map(([, other]) => other)
      .findLast(({ tabs }) => tabs.length !== state.tabs.length);
    rows = [emptyRow(behind ? t("behind", behind.name, ago(behind.sentAt)) : t("mirroredNote"))];
  }
  for (const [id, key, nodes] of [["list", chosen, rows], ["results", null, results], ["closed", null,
    closed.length ? closedRows(closed, reopen) : [emptyRow(t("noClosed"))]]]) {
    const { scrollTop } = $(id);
    draw(id, [closed.map(([entry]) => entry), key], nodes);
    $(id).scrollTop = scrollTop;
  }
}

function renderLost() {
  const { length } = lostTabs();
  const one = length === 1;
  $("lost").hidden = !length || view !== "tabs";
  $("lost").querySelector("p").textContent = t(one ? "lostOne" : "lostMany", length);
}

// Show changes right away, since saving them may have to wait for a sync.
const unsaved = new Set();
function currentNotes() {
  const notes = { ...state.notes };
  for (const { id, values, now } of unsaved) editNote(notes, id, values, now);
  return notes;
}

async function changeNote(id, values) {
  const change = { id, values, now: Date.now() };
  unsaved.add(change);
  setTimeout(render); // after the focus has moved
  try {
    await ask("note", { id, ...values });
    await load();
  } catch (error) {
    fail(error);
    redraw("noteList"); // show the stored note, not the failed change
  }
  unsaved.delete(change);
  render();
}

// Users often delete several notes in a row, so a double-click counts as two clicks,
// and the next note moves up right away.
const deleteNoteButton = (id) => deleteButton(id, t("removeNote"), () => {
  changeNote(id, { text: "" });
  render();
}, true);

function pageButton({ url }, text, onclick) {
  const button = element("button", { type: "button", className: "bare page", onclick },
    element("img", { src: faviconUrl(url), alt: "" }));
  label(button, text);
  return button;
}

// Asks the user for access to Google Drive. This opens a window, which closes the
// popup, so the background finishes the job. With `get`, it then downloads that
// file.
async function useDrive(get) {
  const allowed = await chrome.permissions.request({ permissions: ["identity", "offscreen"] });
  return allowed && act("useDrive", { get });
}

async function sendFiles(files) {
  if (!files.length) return;
  show("notes");
  actionError = null;
  $("attach").disabled = true;
  try {
    for (const file of files) {
      if (file.size > MAX_BYTES) throw new Error(t("fileBig"));
      // A folder looks like a file until it is read.
      await putFile({ id: crypto.randomUUID(), name: file.name, blob: file, at: Date.now() })
        .catch(() => { throw new Error(t("fileRead")); });
    }
  } catch (error) {
    fail(error);
  }
  $("attach").disabled = false;
  await ask("sendFiles").catch(fail);
  render();
}

function fileRow({ name, size, job, onOpen, bin }) {
  const running = isRunning(job);
  const failed = job?.state === "failed";
  const text = failed ? t("retry") : job?.state === "done" ? t("saved")
    : running ? `${Math.floor(100 * job.done / (size || 1))}%` : sizeOf(size);
  const button = element("button", { type: "button", className: "tab", title: name, onclick: onOpen },
    icon(failed ? "alert" : running ? "sync" : job?.state === "done" ? "check" : "file"),
    element("span", { textContent: name }), element("small", { textContent: text }));
  button.classList.toggle("bad", failed);
  button.classList.toggle("busy", running);
  return element("li", { className: failed ? "note file failed" : "note file" }, button, bin,
    ...(failed ? [element("p", { className: "bad", textContent: errorText(job.error) })] : []));
}

const isRunning = (job) => ["waiting", "active"].includes(job?.state);
function cancelButton(job) {
  const button = iconButton(isRunning(job) ? "close" : "trash", t("cancel"), () => act("cancelFile", { id: job.id }));
  button.classList.add("bin");
  return button;
}

const jobRow = (job) => fileRow({
  ...job, job, onOpen: () => job.state === "failed" && act("sendFiles"),
  bin: cancelButton(job),
});

function noteRow([id, { text, url, file, done }]) {
  const job = jobs.find((one) => one.id === id);
  if (file) {
    return fileRow({
      name: text, size: file.size, job,
      onOpen: () => !isRunning(job) && (features.files ? act("getFile", { id }) : useDrive(id)),
      bin: isRunning(job) ? cancelButton(job) : deleteNoteButton(id),
    });
  }
  const box = element("input", {
    type: "checkbox", checked: done, onchange: () => changeNote(id, { done: box.checked }),
  });
  box.setAttribute("aria-label", text);
  const field = element("textarea", {
    rows: 1, textContent: text, maxLength: 2000,
    onchange: () => changeNote(id, { text: field.value }),
    onkeydown: (event) => {
      if (event.key === "Enter" && !event.shiftKey) field.blur();
    },
  });
  field.setAttribute("aria-label", text);
  const bin = deleteNoteButton(id);
  const parts = [box, field, bin];
  const address = url || (isSyncable(text.trim()) && text.trim());
  if (address) parts.splice(1, 0, pageButton({ url: address }, text, () => open(address)));
  return element("li", { className: done ? "note done" : "note" }, ...parts);
}

function renderNotes() {
  $("attach").hidden = !features.files;
  const sending = jobs.filter(({ kind }) => kind === "send");
  draw("transfers", sending.map(({ id }) => id), sending.map(jobRow));
  const notes = listNotes(currentNotes());
  // Don't redraw the list while the user is editing a note.
  if (document.activeElement.matches("#noteList textarea")) return;
  const { scrollTop } = $("noteList");
  draw("noteList", notes.map(([id, { url, file }]) => [id, url, file]), notes.map(noteRow));
  $("noteList").scrollTop = scrollTop;
}

function renderSettings() {
  if (document.activeElement !== $("rename")) $("rename").value = account.name;
  const computers = [...others(), ...state.unreadable.map((id) => [id, { name: t("unknown") }])];
  draw("computerList", null, computers.map(([id, { name, sentAt }]) => element("li", {}, icon("computer"),
    element("span", { textContent: name, title: name }),
    element("small", isArmed(id) ? { className: "bad", textContent: t("removeConfirm") }
      : { textContent: sentAt ? t("synced", ago(sentAt)) : "" }),
    deleteButton(id, t("remove"), () => forget(id)))));
  for (const box of $("features").querySelectorAll("input")) box.checked = features[box.name];
  $("passphraseSection").hidden = !account.passphrase;
  if (account.passphrase) $("passphrase").value = account.passphrase;
  const sure = isArmed("disconnect");
  $("disconnect").classList.toggle("armed", sure);
  draw("disconnect", null, [icon($("disconnect").disabled ? "sync" : "unlink"),
    element("span", { textContent: t(sure ? "disconnectConfirm" : "disconnect") })]);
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

// Briefly shows a check mark.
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
  renderPending = pressed;
  if (pressed) return;
  const mirrored = (pendingMode || state.mode.value) === "mirrored";
  if (mirrored !== wasMirrored) chosen = null;
  wasMirrored = mirrored;
  if (!state.others[chosen]) chosen = null;
  if (!chosen && !mirrored) chosen = others()[0]?.[0] || null;
  if (features[view] === false) view = "tabs";
  if (mirrored || !others().length) explaining = false;
  const waiting = state.error === "passphrase" && joining?.code;

  // Redrawing the focused element would lose a keyboard user's place, so restore it
  // afterwards.
  const focused = document.activeElement;
  const place = ["joinRequests", "others", "list", "results", "closed", "noteList", "computerList"].map((id) =>
    [id, [...$(id).querySelectorAll("button, input, textarea")].indexOf(focused)]).find(([, i]) => i >= 0);

  for (const [id, name] of VIEWS) $(id).hidden = view !== name;
  for (const [button, name] of BUTTONS) $(button).setAttribute("aria-pressed", view === name);
  for (const [button, name] of BUTTONS) $(button).hidden = features[name] === false;
  renderRequests(waiting);
  renderLost();
  renderMode(mirrored);
  renderComputers(mirrored);
  renderList(mirrored);
  renderNotes();
  renderSettings();
  if (place) {
    const all = [...$(place[0]).querySelectorAll("button, input, textarea")];
    (all[place[1]] || all.at(-1))?.focus();
  }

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
  const stored = await chrome.storage.local.get(["account", "state", "update", "joining", "features"]);
  if (!stored.account) return; // not set up, or just disconnected
  ({ jobs = [] } = await chrome.storage.session.get("jobs"));
  ({ account, update, joining } = stored);
  features = { ...FEATURES, ...stored.features };
  // Older versions may have stored a state without these fields.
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
  // There is nothing to show yet, so go straight to setup.
  await startSetup();
} else {
  prepare();
  $("separate").title = t("separateNote");
  $("mirrored").title = t("mirroredNote");
  reveal(false);
  $("main").hidden = $("nav").hidden = false;
  render();
  $("addComputer").onclick = $("addFirst").onclick = $("reconnect").onclick = () => chrome.runtime.openOptionsPage();
  for (const type of ["online", "offline"]) addEventListener(type, render);
  $("separate").onclick = () => {
    if (pendingMode) return;
    if (state.mode.value === "mirrored") setMode("separate");
    show("tabs");
  };
  $("mirrored").onclick = () => {
    if (pendingMode) return;
    view = "tabs";
    explaining = state.mode.value !== "mirrored";
    render();
    if (explaining) $("mirrorYes").focus();
  };
  $("lostYes").onclick = () => act("reopen", { ids: lostTabs().map(([id]) => id) });
  $("lostNo").onclick = () => act("dismissLost");
  $("features").onchange = ({ target }) => {
    if (target.name === "files" && target.checked) {
      target.checked = false; // until Google grants access
      return useDrive();
    }
    features[target.name] = target.checked;
    chrome.storage.local.set({ features });
    render();
  };
  $("mirrorYes").onclick = () => {
    explaining = false;
    setMode("mirrored");
    $("mirrored").focus();
  };
  $("mirrorNo").onclick = () => {
    show("tabs");
    $("mirrored").focus();
  };
  $("showTabs").onclick = () => show("tabs");
  $("showClosed").onclick = () => show("closed");
  $("showNotes").onclick = () => {
    show("notes");
    $("newNote").focus();
  };
  $("showSearch").onclick = () => {
    show("search");
    $("search").select();
  };
  // Typing anywhere starts a search.
  addEventListener("keydown", (event) => {
    if (view === "search" && event.key === "Escape") {
      event.preventDefault(); // would close the popup
      show("tabs");
      $("showTabs").focus();
    }
    if (event.key.length !== 1 || event.key === " " || event.ctrlKey || event.metaKey || event.altKey ||
      event.target.matches("input, textarea")) return;
    show("search");
    $("search").select(); // the typed letter goes there
  });
  $("settings").onclick = () => show("settings");
  $("rename").onfocus = () => $("rename").select();
  $("rename").onblur = () => setTimeout(render); // restores the name if the field was left empty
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
  $("attach").onclick = () => $("chosen").click();
  $("chosen").onchange = async () => {
    await sendFiles([...$("chosen").files]);
    $("chosen").value = "";
  };
  addEventListener("paste", (event) => {
    if (!features.files || !event.clipboardData.files.length) return;
    event.preventDefault();
    sendFiles([...event.clipboardData.files]);
  });
  for (const type of ["dragover", "dragleave", "drop"]) {
    addEventListener(type, (event) => {
      if (!features.files || !event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      if (type === "dragover" && view !== "notes") show("notes");
      document.body.classList.toggle("dropping", type === "dragover");
      if (type === "drop") sendFiles([...event.dataTransfer.files]);
    });
  }
  $("add").onsubmit = (event) => {
    event.preventDefault();
    const text = $("newNote").value;
    $("newNote").value = "";
    if (text.trim()) changeNote(crypto.randomUUID(), { text });
  };
  $("search").oninput = render;
  $("search").onkeydown = (event) => {
    if (event.key === "Enter") $("results").querySelector("button")?.click();
    if (event.key === "ArrowDown") $("results").querySelector("button")?.focus();
  };
  for (const id of ["list", "results", "closed"]) $(id).onkeydown = (event) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const buttons = [...$(id).querySelectorAll(".tab")];
    const next = buttons.indexOf(document.activeElement) + step;
    (next < 0 && id === "results" ? $("search") : buttons[next])?.focus();
  };
  chrome.storage.onChanged.addListener(load);
  act("sync");
}
