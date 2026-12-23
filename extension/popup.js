import { MOST_BYTES } from "./drive.js";
import { icon } from "./icons.js";
import { editNote, listNotes } from "./notes.js";
import { putFile } from "./outbox.js";
import { addedBox, addedComputer, requestBoxes, waitingBox } from "./pairing.js";
import {
  ago, ask, draw, element, errorText, iconButton, isArmed, label, matchVersions, prepare, pressTwice, redraw, sizeOf, t,
} from "./ui.js";
import { isNewer } from "./update.js";
import { describeTab, faviconUrl, isSyncable } from "./urls.js";

const CLOSED_SHOWN = 50;
const UNDO_MS = 10_000;
const OLD_MS = 24 * 60 * 60 * 1000; // when to say how old the tabs of a computer are
const VIEWS = [["tabs", "tabs"], ["closed", "closed"], ["notes", "notes"], ["find", "search"], ["options", "settings"]];
const BUTTONS = [["showTabs", "tabs"], ["showClosed", "closed"], ["showNotes", "notes"], ["showSearch", "search"], ["settings", "settings"]];
const $ = (id) => document.getElementById(id);

// What can be switched off in the settings, for this computer only.
const FEATURES = { closed: true, notes: true, files: false };

let account, state, update, joining, features;
let chosen = null; // the computer whose tabs are listed
const unfolded = new Set(); // the names of the windows there whose tabs are shown
let explaining = false; // mirroring was pressed, not yet confirmed
let view = "tabs"; // or "closed", "notes", "search" or "settings"
let wanted = null; // the mode just chosen, until it is stored
let wasSame = null;
let actionError = null;
let jobs = []; // files being sent or received; see transfers.js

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

// Those that were open when the browser was last closed, and did not come back.
const lostTabs = () => (features.closed && state.lost
  ? Object.entries(state.closed).filter(([, entry]) => entry.t === state.lost) : []);

function choose(id) {
  // With separate tabs there is always one to look at.
  chosen = wasSame && view === "tabs" && chosen === id ? null : id;
  view = "tabs";
  explaining = false;
  unfolded.clear();
  render();
}

// Another computer that wants to join this one, or this one waiting for that.
function renderAsking(waiting) {
  const added = addedComputer(state);
  const boxes = requestBoxes(state, act, render);
  if (added) boxes.push(addedBox(added));
  if (waiting) boxes.push(waitingBox(joining.code, () => chrome.runtime.openOptionsPage()));
  draw("asking", (state.asking || []).map(({ id }) => id), boxes);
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
  draw("link", null, same ? [icon("link")] : []);
  $("here").firstChild.textContent = state.tabs.length;
  const shown = view === "tabs" && !explaining ? chosen : null;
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
  // What to do about these is in the settings.
  const unreadable = state.unreadable.map(() => element("button", {
    type: "button", className: "computer bad missing", title: t("unknown"), onclick: () => show("settings"),
  }, element("span", { className: "screen" }, icon("alert")),
  element("span", { className: "name", textContent: t("unknown") })));
  const screens = [...unreadable, ...readable];
  $("computers").classList.toggle("many", screens.length > 1);
  $("computers").hidden = !screens.length;
  $("alone").hidden = screens.length > 0 || $("asking").childElementCount > 0;
  draw("others", [...others().map(([id]) => id), ...state.unreadable], screens);
  $("others").scrollTop = scrollTop;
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
    return [allButton(t("reopenAll", atOnce.length), () => act("reopen", { ids: ids(atOnce) }), ago(at)), ...rows];
  });
}

const allButton = (text, onclick, note = "") => element("li", {}, element("button", {
  type: "button", className: "tab all", onclick,
}, icon("openAll"), element("span", { textContent: text }), element("small", { textContent: note })));

// The tabs of another computer, what was looked at last first. They are easier
// to find by window, unless there is only one.
function computerRows(id, same, show) {
  const tabs = state.others[id].tabs.toSorted((a, b) => (b.used || 0) - (a.used || 0));
  const windows = [...Map.groupBy(tabs, (tab) => tab.win)];
  if (windows.length < 2) {
    const all = !same && tabs.length > 1 &&
      allButton(t("openAllTabs", tabs.length), () => act("openAll", { computerId: id }));
    return [...(all ? [all] : []), ...tabs.map((tab) => show(tab))];
  }
  return windows.flatMap(([win, inside]) => (inside.length === 1 ? [show(inside[0])]
    : windowRows(win, inside, "", (tab) => show(tab),
      !same && (() => act("openAll", { computerId: id, win })))));
}

const nothing = (text) => element("li", { className: "nothing", textContent: text });

function renderList(same) {
  const closed = features.closed ? closedTabs() : [];
  const query = $("search").value.trim().toLowerCase();
  const matches = ({ url, title }) => `${title}\n${url}`.toLowerCase().includes(query);
  const reopen = ([id, entry]) => row(entry, ago(entry.t), () => act("reopen", { ids: [id] }));
  const show = (tab, note) => row(tab, note, (background) => open(tab.url, background));

  let results = [];
  if (view === "search" && query) {
    const here = new Set(state.tabs.map(({ url }) => url));
    const elsewhere = same ? [] : others().flatMap(([, { name, tabs }]) =>
      tabs.filter((tab) => matches(tab) && !here.has(tab.url)).map((tab) => show(tab, name)));
    results = [...elsewhere, ...state.tabs.filter(matches).map((tab) => show(tab)),
      ...closed.filter(([, entry]) => matches(entry)).map(reopen)];
    if (!results.length) results = [nothing(t("noResults"))];
  }

  let rows = [];
  if (chosen) {
    rows = computerRows(chosen, same, show);
    if (!rows.length) rows = [nothing(t("noTabs"))];
    const { sentAt } = state.others[chosen];
    if (Date.now() - sentAt > OLD_MS) rows.unshift(nothing(t("synced", ago(sentAt))));
  } else if (same) {
    const behind = others().map(([, other]) => other)
      .findLast(({ tabs }) => tabs.length !== state.tabs.length);
    rows = [nothing(behind ? t("behind", behind.name, ago(behind.sentAt)) : t("mirroredNote"))];
  }
  for (const [id, key, nodes] of [["list", chosen, rows], ["results", null, results], ["closed", null,
    closed.length ? closedRows(closed, reopen) : [nothing(t("noClosed"))]]]) {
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

// What was changed shows at once: storing it may have to wait for a sync.
const unsaved = new Set();
function currentNotes() {
  const notes = { ...state.notes };
  for (const { id, values, now } of unsaved) editNote(notes, id, values, now);
  return notes;
}

async function changeNote(id, values) {
  const change = { id, values, now: Date.now() };
  unsaved.add(change);
  setTimeout(render); // once the focus has moved
  try {
    await ask("note", { id, ...values });
    await load();
  } catch (error) {
    fail(error);
    redraw("noteList"); // shows what is stored, not what was tried
  }
  unsaved.delete(change);
  render();
}

// Notes that were just removed, to take that back.
let removed = [];
let removedTimer;
function setRemoved(notes) {
  removed = notes;
  clearTimeout(removedTimer);
  if (notes.length) removedTimer = setTimeout(() => setRemoved([]), UNDO_MS);
  render();
}

function removeNote(id) {
  const note = currentNotes()[id];
  changeNote(id, { text: "" });
  setRemoved([...removed, [id, note]]);
}

function undoRemove() {
  for (const [id, { text, url, file, done, at }] of removed) changeNote(id, { text, url, file, done, at });
  setRemoved([]);
}

function pageButton({ url }, text, onclick) {
  const button = element("button", { type: "button", className: "bare page", onclick },
    element("img", { src: faviconUrl(url), alt: "" }));
  label(button, text);
  return button;
}

// Has the user allow access to Google Drive. That opens a window, which closes
// this popup; the background goes on, and with `get` it receives that file then.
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
      if (file.size > MOST_BYTES) throw new Error(t("fileBig"));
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

function fileRow({ id, name, size, job, onOpen, onRemove, removeText }) {
  const running = job && ["waiting", "active"].includes(job.state);
  const failed = job?.state === "failed";
  const text = failed ? t("retry") : job?.state === "done" ? t("saved")
    : running ? `${Math.floor(100 * job.done / (size || 1))}%` : sizeOf(size);
  const button = element("button", { type: "button", className: "tab", title: name, onclick: onOpen },
    icon(failed ? "alert" : running ? "sync" : job?.state === "done" ? "check" : "file"),
    element("span", { textContent: name }), element("small", { textContent: text }));
  button.classList.toggle("bad", failed);
  button.classList.toggle("busy", Boolean(running));
  return element("li", { className: "note file" }, button,
    iconButton(running ? "close" : "trash", removeText, onRemove),
    ...(failed ? [element("p", { className: "bad", textContent: errorText(job.error) })] : []));
}

const jobRow = (job) => fileRow({
  ...job, job, onOpen: () => job.state === "failed" && act("sendFiles"),
  removeText: t("cancel"), onRemove: () => act("cancelFile", { id: job.id }),
});

function noteRow([id, { text, url, file, done }]) {
  const job = jobs.find((one) => one.id === id);
  if (file) {
    const running = ["waiting", "active"].includes(job?.state);
    return fileRow({
      name: text, size: file.size, job,
      onOpen: () => !running && (features.files ? act("getFile", { id }) : useDrive(id)),
      removeText: t(running ? "cancel" : "removeNote"),
      onRemove: () => (running ? act("cancelFile", { id }) : removeNote(id)),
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
  const bin = iconButton("trash", t("removeNote"), () => removeNote(id));
  const parts = [box, field, bin];
  const address = url || (isSyncable(text.trim()) && text.trim());
  if (address) parts.splice(1, 0, pageButton({ url: address }, text, () => open(address)));
  return element("li", { className: done ? "note done" : "note" }, ...parts);
}

function renderNotes() {
  const one = removed.length === 1;
  $("removed").hidden = !removed.length;
  $("removed").querySelector("span").textContent = t(one ? "removedOne" : "removedMany", removed.length);
  $("attach").hidden = !features.files;
  const sending = jobs.filter(({ kind }) => kind === "send");
  draw("transfers", sending.map(({ id }) => id), sending.map(jobRow));
  const notes = listNotes(currentNotes());
  // Do not pull a line away from under someone who is writing in it.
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
    element("small", isArmed(id) ? { className: "bad", textContent: t("removeSure") }
      : { textContent: sentAt ? t("synced", ago(sentAt)) : "" }),
    binButton(id, t("remove"), () => forget(id)))));
  for (const box of $("features").querySelectorAll("input")) box.checked = features[box.name];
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
  if (!state.others[chosen]) chosen = null;
  if (!chosen && !same) chosen = others()[0]?.[0] || null;
  if (features[view] === false) view = "tabs";
  if (same || !others().length) explaining = false;
  const waiting = state.error === "passphrase" && joining?.code;

  // Replacing what has the focus would throw a keyboard user back to the top.
  const focused = document.activeElement;
  const place = ["asking", "others", "list", "results", "closed", "noteList", "computerList"].map((id) =>
    [id, [...$(id).querySelectorAll("button, input, textarea")].indexOf(focused)]).find(([, i]) => i >= 0);

  for (const [id, name] of VIEWS) $(id).hidden = view !== name;
  for (const [button, name] of BUTTONS) $(button).setAttribute("aria-pressed", view === name);
  for (const [button, name] of BUTTONS) $(button).hidden = features[name] === false;
  renderAsking(waiting);
  renderLost();
  renderMode(same);
  renderComputers(same);
  renderList(same);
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
  $("main").hidden = $("nav").hidden = false;
  render();
  $("addComputer").onclick = $("addFirst").onclick = $("reconnect").onclick = () => chrome.runtime.openOptionsPage();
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
  $("lostYes").onclick = () => act("reopen", { ids: lostTabs().map(([id]) => id) });
  $("lostNo").onclick = () => act("dismissLost");
  $("features").onchange = ({ target }) => {
    if (target.name === "files" && target.checked) {
      target.checked = false; // until Google agreed
      return useDrive();
    }
    features[target.name] = target.checked;
    chrome.storage.local.set({ features });
    render();
  };
  $("mirrorYes").onclick = () => {
    explaining = false;
    setMode("same");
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
  // Typing anywhere searches.
  addEventListener("keydown", (event) => {
    if (view === "search" && event.key === "Escape") {
      event.preventDefault(); // it would close the popup
      show("tabs");
      $("showTabs").focus();
    }
    if (event.key.length !== 1 || event.key === " " || event.ctrlKey || event.metaKey || event.altKey ||
      event.target.matches("input, textarea")) return;
    show("search");
    $("search").select(); // the letter goes there
  });
  $("settings").onclick = () => show("settings");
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
  $("undo").onclick = undoRemove;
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
