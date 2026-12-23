// Reads and changes the tabs in this browser, so that they match the synced data. The
// rules for that are in shared.js, closed.js and order.js.
import { keepClosed, MAX_CLOSED, windowOf } from "./closed.js";
import { fillIn } from "./files.js";
import { mergeNotes } from "./notes.js";
import { arrange, movedWindows, moves, sorted } from "./order.js";
import {
  close, fixTimes, KEEP_CLOSED_MS, merge, observe, plan, relink, relinkByPosition, remember, windowNamed,
} from "./shared.js";
import { currentSession, START_DELAY_MS } from "./state.js";
import { trashFile } from "./transfers.js";
import { describeTab, isSyncable, readWaitingUrl, waitingUrl } from "./urls.js";

const STUCK_MS = 15_000; // a page still loading after this long may never finish
const RELINK_MS = 500; // how often to look for restored tabs during the start delay
export const QUIT_DELAY_MS = 10_000; // tells closing a window apart from quitting the browser
const CLOSE_WAIT_MS = 2_000; // for pages that ask the user before closing
const PARALLEL_LOADS = 4;
const LOAD_WAIT_MS = 5_000; // per tab
const AWAY_SECONDS = 60; // the user counts as away after this long without input

// Tabs the user has viewed since the last sync.
export const viewed = new Set();

// The last known contents of each tab in a normal window. If a tab is closed before
// it was ever synced, the browser only reports its id.
export const lastKnown = new Map();

// Tabs whose close event has arrived but is still waiting for the lock. Maps the tab
// id to whether its whole window was closed.
export const closingTabs = new Map();

// The same for tabs whose id changed, for example because the browser unloaded them.
export const replacedTabs = new Map();

export function follow(links, removed, added) {
  if (!links[removed]) return;
  links[added] = links[removed];
  delete links[removed];
}

export async function normalWindows() {
  return chrome.windows.getAll({ windowTypes: ["normal"] });
}

export const allTabs = async () => (await chrome.tabs.query({ windowType: "normal" })).map(describeTab);

const noteFiles = ({ notes }) => Object.values(notes).map(({ file }) => file?.id).filter(Boolean);

// Reconciles the state, the local tabs and the data from other computers. Returns
// false if the local tabs couldn't be read. While the browser is still restoring its
// tabs, it calls `retry` with the delay after which to try again.
export async function reconcile(state, retry) {
  const session = await currentSession();
  if (state.session !== session.id) {
    state.previous.push(...Object.values(state.links).map(remember));
    state.links = {};
    state.windows = {};
    state.session = session.id;
    state.reopenWaiting = true;
    state.restored = null;
  }

  // Without a window there is nothing to compare, so change nothing. The tabs come
  // back with the next window.
  if (!(await normalWindows()).length) {
    state.windowless = true;
    return false;
  }
  let tabs = await allTabs();
  // Every window has an active tab, but the user is only looking at one of them.
  const { id: front } = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
  for (const tab of tabs) tab.active &&= tab.windowId === front;
  const now = Date.now();
  state.restored ??= tabs.map((tab) => tab.id);
  markStuckTabs(state, tabs, now);

  const wait = session.readyAt - now;
  if (wait > 0 && wait <= START_DELAY_MS) {
    if (state.mode.value === "mirrored") relink({ ...state, tabs });
    retry(Math.min(wait, RELINK_MS));
    return false;
  }

  fixTimes(state, now);
  for (const other of Object.values(state.others)) {
    if (other.mode.t > state.mode.t) setMode(state, other.mode);
  }
  const files = noteFiles(state);
  mergeNotes(state.notes, Object.values(state.others).map((other) => other.notes), now);
  // The computer that deleted the note may not have access to Google Drive.
  const left = noteFiles(state);
  for (const id of files) if (!left.includes(id)) await trashFile(id);

  const restarted = state.reopenWaiting;
  if (state.reopenWaiting) {
    state.reopenWaiting = false;
    await reloadBrokenTabs(tabs);
    // Updating or disabling an extension closes its pages, so reopen them. After a
    // browser start, leave it to the browser to decide which tabs to restore.
    const { startup } = await chrome.storage.session.get("startup");
    if (!startup && state.mode.value === "separate") {
      const open = new Set(tabs.map((tab) => tab.url));
      const windows = Object.fromEntries(tabs.map(({ windowId }) => [windowId, windowId]));
      await openWaiting(state.waiting.filter((tab) => !open.has(tab.url)), windows);
      tabs = await allTabs();
    }
  }

  if (state.mode.value === "mirrored") {
    const { shared, links } = state;
    for (const [removed, added] of replacedTabs) {
      follow(links, removed, added);
      for (const tab of tabs) if (tab.id === removed) tab.id = added;
    }
    for (const [tabId, link] of Object.entries(links)) {
      if (closingTabs.get(Number(tabId))) link.closing ??= now;
      if (link.closing > now) link.closing = now; // the clock was set back
      if (closingTabs.get(Number(tabId)) === false || (link.closing && now - link.closing >= QUIT_DELAY_MS)) {
        close(shared, link.id, now);
        delete links[tabId];
        lastKnown.delete(Number(tabId));
      }
    }
    const joined = Object.values(state.others)
      .filter((other) => other.mode.value === "mirrored" && other.mode.t === state.mode.t);
    merge(shared, joined.map((other) => other.shared), now, isSyncable, links);
    if (state.previous.length) {
      relink({ ...state, tabs });
      relinkByPosition({ ...state, tabs });
    }
    const addresses = state.joined ? [] : tabs.map((tab) => tab.url).filter(Boolean);
    const joinIds = new Map(await Promise.all(addresses.map(async (url) => [url, await shortId(url)])));
    const redundant = observe({
      shared, links, previous: state.previous, windows: state.windows, tabs, now,
      // If the shared set is old, a tab that was closed long ago must not match one
      // that is open here.
      joinedAt: state.joined || now - state.mode.t > KEEP_CLOSED_MS ? 0 : state.mode.t,
      newId: () => toShort(crypto.getRandomValues(new Uint8Array(9))),
      joinId: (url) => joinIds.get(url),
      viewed,
      userActive: (await chrome.idle.queryState(AWAY_SECONDS)) === "active",
    });
    viewed.clear();
    state.joined = true;
    state.previous = [];
    // Tabs moved here count, unless another computer changed the order later.
    const latest = joined.map((other) => other.order)
      .reduce((a, b) => (b.t > a.t || (b.t === a.t && b.ids.join() > a.ids.join()) ? b : a), state.order);
    if (latest !== state.order) state.order = latest;
    else updateOrder(state, tabs, now, state.unfinishedOrder && movedWindows(state.unfinishedOrder, tabs));
    await apply(state, redundant, tabs);
    const before = tabs;
    tabs = await allTabs();
    updateOrder(state, tabs, now, movedWindows(before, tabs));
    const done = await putInOrder(state, tabs);
    tabs = await allTabs();
    // Chrome refuses to move tabs while the user is dragging one. Remember that the
    // order is incomplete, so that it isn't mistaken for the user's own order and
    // doesn't undo the other computer's change.
    state.unfinishedOrder = done ? null
      : tabs.map(({ id, windowId, index, pinned }) => ({ id, windowId, index, pinned }));
    if (done) updateOrder(state, tabs, now);
  }

  const syncable = tabs.filter((tab) => tab.url);
  if (state.mode.value === "separate") {
    const { closed, lost } = keepClosed(state.closed, {
      before: state.tabs, tabs: syncable, session: session.id, restarted, now, newId: () => crypto.randomUUID(),
    });
    state.closed = closed;
    if (lost && (restarted || state.windowless)) state.lostAt = now;
  }
  state.windowless = false;
  state.tabs = syncable.map(({ id, windowId, url, title, pinned, used }) =>
    ({ id: state.links[id]?.id, tab: id, url, title, pinned, used, win: windowId }));
  state.waiting = syncable.filter((tab) => tab.waiting)
    .map(({ url, title, pinned, windowId }) => ({ url, title, pinned, win: windowId }));
  fillIn(state);
  return true;
}

// When the browser starts, it may restore tabs before this extension is ready.
// Waiting tabs then show an error page and wouldn't load when viewed.
async function reloadBrokenTabs(tabs) {
  const pages = await chrome.runtime.getContexts({ contextTypes: ["TAB"] });
  const alive = new Set(pages.map((page) => page.tabId));
  for (const { id, waiting, unloaded, loading } of tabs) {
    if (waiting && !unloaded && !loading && !alive.has(id)) await attempt(chrome.tabs.reload(id));
  }
}

// Every shared tab stores its id, and space is limited, so ids are short.
const toShort = (bytes) => btoa(String.fromCharCode(...bytes));
const shortId = async (text) => toShort(new Uint8Array(
  await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).subarray(0, 9));

// Remembers a closed tab and its last known contents.
export async function rememberClosedTab(state, { tab, url, title, pinned, used, win }) {
  const session = await currentSession();
  if (state.session !== session.id || state.reopenWaiting) return;
  const shown = { tab, url, title, pinned, used, win };
  if (state.mode.value === "separate") {
    // A sync that was already running may have recorded this.
    if (Object.values(state.closed).some((entry) => entry.url === url &&
      entry.win === windowOf(session.id, win) && Math.abs(Date.now() - entry.t) < QUIT_DELAY_MS)) return;
    // The next sync notices that the tab is gone, along with the rest of its window.
    state.tabs = [...state.tabs.filter((other) => other.tab !== tab), shown];
  } else if (!state.links[tab] && !Object.values(state.shared).some((entry) => entry.url === url)) {
    state.closed = keepClosed(state.closed, {
      before: [shown], tabs: await allTabs(), session: session.id, restarted: false,
      now: Date.now(), newId: () => crypto.randomUUID(),
    }).closed;
  }
}

export function setMode(state, mode) {
  state.closed = Object.fromEntries(Object.entries({ ...state.closed, ...state.shared })
    .filter(([, entry]) => entry.closed && entry.url)
    .sort(([, a], [, b]) => b.t - a.t).slice(0, MAX_CLOSED));
  Object.assign(state, {
    mode: { value: mode.value, t: mode.t }, joined: false, tombstones: {},
    shared: {}, order: { ids: [], t: 0 }, unfinishedOrder: null, links: {}, windows: {}, previous: [],
  });
}

// Calls fail if the user closes the tab in the meantime. The next sync handles that.
export const attempt = (promise) => promise.catch((error) => {
  console.warn(error);
  return null;
});

// Puts a new or existing tab into the window with the given name. If this opens a
// new window, it must not take focus from the user.
async function putInWindow(win, windows, { tabId, url, pinned }) {
  const windowId = win ? windowNamed(win, windows, await allTabs())
    : (await chrome.windows.getLastFocused({ windowTypes: ["normal"] })).id;
  if (windowId !== null && !tabId) {
    return attempt(chrome.tabs.create({ windowId, url, pinned, active: false }));
  }
  let tab;
  if (windowId !== null) {
    tab = await attempt(chrome.tabs.move(tabId, { windowId, index: -1 }));
  } else {
    const window = await attempt(chrome.windows.create({ ...(tabId ? { tabId } : { url }), focused: false }));
    if (window) windows[window.id] = win;
    tab = window?.tabs[0];
  }
  // Moving a tab to another window unpins it.
  if (tab && pinned) await attempt(chrome.tabs.update(tab.id, { pinned }));
  return tab;
}

export async function openWaiting(entries, windows) {
  const opened = [];
  for (const entry of entries) {
    opened.push(await putInWindow(entry.win, windows,
      { url: waitingUrl(entry), pinned: Boolean(entry.pinned) }));
  }
  return opened;
}

// Some pages never finish loading. Stop waiting for them after a while so that they
// still sync.
function markStuckTabs(state, tabs, now) {
  const loading = {};
  for (const tab of tabs) {
    if (!tab.loading || !tab.committed) continue;
    const before = state.loading[tab.id];
    const since = before?.url === tab.url ? Math.min(before.since, now) : now;
    loading[tab.id] = { url: tab.url, since };
    if (now - since >= STUCK_MS) tab.loading = false;
  }
  state.loading = loading;
}

// The shared tabs of each window, from left to right. Moving tabs would break up tab
// groups, so windows with groups keep their own order.
function sharedWindows(state, tabs) {
  const windows = new Map();
  const grouped = new Set(tabs.filter((tab) => tab.grouped).map((tab) => tab.windowId));
  for (const tab of [...tabs].sort((a, b) => a.index - b.index)) {
    const link = state.links[tab.id];
    if (!link || state.shared[link.id].closed || grouped.has(tab.windowId)) continue;
    if (!windows.has(tab.windowId)) windows.set(tab.windowId, []);
    windows.get(tab.windowId).push({ id: link.id, pinned: tab.pinned, tabId: tab.id });
  }
  return windows;
}

// `only` limits this to the given window ids.
function updateOrder(state, tabs, now, only) {
  const windows = [...sharedWindows(state, tabs)].filter(([id]) => !only || only.includes(id));
  const ids = arrange(state.order.ids, windows.map(([, window]) => window),
    (id) => state.shared[id] && !state.shared[id].closed);
  if (ids.join("\n") !== state.order.ids.join("\n")) {
    state.order = { ids, t: Math.max(now, state.order.t + 1) };
  }
}

// Reorders shared tabs without moving the other tabs. Returns whether all moves
// succeeded.
async function putInOrder(state, tabs) {
  for (const [windowId, window] of sharedWindows(state, tabs)) {
    const tabOf = new Map(window.map((tab) => [tab.id, tab.tabId]));
    const wanted = sorted(state.order.ids, window).map((id) => tabOf.get(id));
    const all = tabs.filter((tab) => tab.windowId === windowId)
      .sort((a, b) => a.index - b.index).map((tab) => tab.id);
    for (const [tabId, index] of moves(all, wanted)) {
      if (!(await attempt(chrome.tabs.move(tabId, { index })))) return false;
    }
  }
  return true;
}

async function apply(state, redundant, tabs) {
  const actions = plan(state);
  if (actions.open.length) {
    // If the browser quits halfway, these tabs must be known when it starts again.
    await chrome.storage.local.set({ state });
  }
  const place = new Map(state.order.ids.map((id, i) => [id, i]));
  actions.open.sort((a, b) => (place.get(a.id) ?? 1e9) - (place.get(b.id) ?? 1e9));
  const opened = await openWaiting(actions.open.map(({ entry }) => entry), state.windows);
  actions.open.forEach(({ id, entry }, i) => {
    if (opened[i]) {
      state.links[opened[i].id] = {
        id, url: entry.url, seen: entry.url, pinned: entry.pinned, win: entry.win, fresh: true,
      };
    }
  });

  const closing = [...redundant, ...actions.close];
  // Closing the last tab would quit the browser.
  if (closing.length && closing.length >= tabs.length && !opened.some(Boolean)) {
    await chrome.tabs.create({});
  }
  await Promise.all(closing.map(async (tabId) => {
    lastKnown.delete(tabId);
    const result = await Promise.race([
      chrome.tabs.remove(tabId).then(() => "closed", () => "refused"),
      new Promise((done) => setTimeout(done, CLOSE_WAIT_MS, "blocked")),
    ]);
    if (result === "closed") delete state.links[tabId];
    // The page has unsaved changes. Keep it open until the user decides.
    if (result === "blocked" && state.links[tabId]) state.links[tabId].keptOpen = true;
  }));

  for (const { tabId, entry } of actions.navigate) {
    if (await attempt(chrome.tabs.update(tabId, { url: waitingUrl(entry) }))) {
      Object.assign(state.links[tabId], { url: entry.url, seen: entry.url, fresh: true, incoming: true });
    }
  }
  for (const { tabId, entry } of actions.pin) {
    if (await attempt(chrome.tabs.update(tabId, { pinned: entry.pinned }))) {
      state.links[tabId].pinned = entry.pinned;
    }
  }
  // Moving the active tab away activates and loads its neighbour, so move it last.
  const active = new Set(tabs.filter((tab) => tab.active).map((tab) => tab.id));
  actions.move.sort((a, b) => active.has(a.tabId) - active.has(b.tabId));
  for (const { tabId, entry } of actions.move) {
    const { pinned } = state.links[tabId];
    if (await putInWindow(entry.win, state.windows, { tabId, pinned })) state.links[tabId].win = entry.win;
  }
}

async function waitUntilLoaded(tabId) {
  const end = Date.now() + LOAD_WAIT_MS;
  while (Date.now() < end) {
    await new Promise((done) => setTimeout(done, 200));
    if ((await chrome.tabs.get(tabId).catch(() => null))?.status !== "loading") return;
  }
}

// Turns waiting tabs, which are pages of this extension, into regular tabs. This
// loads them, so only a few are loaded at a time to avoid flooding sites with
// requests.
export async function loadWaiting() {
  const left = (await chrome.tabs.query({}))
    .map((tab) => ({ id: tab.id, page: readWaitingUrl(tab.pendingUrl || tab.url) }))
    .filter(({ page }) => page);
  await Promise.all(Array.from({ length: PARALLEL_LOADS }, async () => {
    for (let tab; (tab = left.shift());) {
      if (await attempt(chrome.tabs.update(tab.id, { url: tab.page.url }))) await waitUntilLoaded(tab.id);
    }
  }));
}
