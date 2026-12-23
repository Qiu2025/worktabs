import { keepClosed, windowOf } from "./closed.js";
import * as cloud from "./cloud.js";
import { checkProof, decrypt, deriveKey, encrypt, makeProof, newPair, newSalt, padding } from "./crypto.js";
import { codeOf, findJoinKey, makeJoinKey, makeReply, makeRequest, openJoinKey, readReply, readRequest } from "./approval.js";
import { SyncError } from "./errors.js";
import { compose, fillIn, parse } from "./files.js";
import { editNote, mergeNotes } from "./notes.js";
import { arrange, movedWindows, moves, sorted } from "./order.js";
import { spacing, spend } from "./pace.js";
import { generate, isGenerated } from "./passphrase.js";
import {
  change, close, fixTimes, KEEP_CLOSED_MS, merge, observe, plan, relink, relinkByPosition, remember, windowNamed,
} from "./shared.js";
import { deleteAll, forgetTransfers, resumeTransfers, sweep, transferRequests, trashFile } from "./transfers.js";
import { checkForUpdate, VERSION } from "./update.js";
import { describeTab, isSyncable, readWaitingUrl, waitingUrl } from "./urls.js";

const EVENT_DELAY_MS = 1_000; // let redirects and bursts of tabs settle
const SHORT_DELAY_MS = 200; // for events that need no settling
const INCOMING_DELAY_MS = 200; // let changes that arrive together be handled together
const START_DELAY_MS = 5_000; // let the browser restore its own tabs first
const STUCK_MS = 15_000; // a page still loading after this long may never finish
const RELINK_MS = 500; // how often to look for restored tabs during the start delay
const QUIT_DELAY_MS = 10_000; // tells closing a window apart from quitting the browser
const CLOSE_WAIT_MS = 2_000; // for pages that ask the user before closing
const PARALLEL_LOADS = 4;
const LOAD_WAIT_MS = 5_000; // per tab
const AWAY_SECONDS = 60; // the user counts as away after this long without input
const MAX_CLOSED = 500;
const MAX_NOTICES = 20; // removal notices for computers that haven't read theirs yet
const REQUEST_EXPIRY_MS = 24 * 60 * 60 * 1000; // join requests expire after this
const MAX_REQUESTS = 5;

// Kept in chrome.storage.local:
//   account     { key, index, computerId, name, passphrase }; the passphrase is only
//               stored if it was generated here
//   state       see below
//   joining     set while this computer waits for approval: { id, name, code, at }
//               and the keys for the request; see approval.js
//   declinedBy  the index of the computers that declined the request, until it
//               is sent again
const freshState = () => ({
  mode: { value: "separate", t: 0 }, // "separate" or "mirrored"; the latest choice wins
  joined: false, // whether this computer's tabs have been added to the shared set
  shared: {},
  order: { ids: [], t: 0 }, // order of the shared tabs
  unfinishedOrder: null, // the local tabs, if they couldn't be put in that order yet
  closed: {}, // tabs closed here or in earlier shared sets, for reopening
  lostAt: null, // when the tabs that didn't come back after a restart were marked closed
  notes: {},
  links: {},
  windows: {}, // maps local window ids to shared names; see shared.js
  previous: [],
  session: null,
  tabs: [], // open on this computer
  waiting: [], // the open tabs that haven't been loaded yet
  windowless: false, // all windows were closed, but Chrome kept running
  reopenWaiting: false, // the waiting tabs may have been closed along with the extension
  others: {}, // last known data of the other computers, by computer id
  unreadable: [], // ids of computers whose data can't be read
  tombstones: {}, // which closed tabs the others still need to be told about; see files.js
  restored: null, // ids of the tabs that were open right after the browser started
  loading: {}, // by tab id: { url, since }
  sent: null, // what this computer last uploaded; see files.js. `rev` is the file's revision
  approved: null, // the last computer approved, until shown to the user: { name, known, t }
  joinRequests: [], // pending join requests: { id, name, code } and their keys
  firstSeen: {}, // when each request- and reply- item was first seen here, by name
  error: null,
  budget: null, // write budget; see pace.js
});

// Runs everything that touches `state` one at a time.
let queue = Promise.resolve();
function withState(work) {
  const result = queue.then(async () => {
    const stored = await chrome.storage.local.get(["account", "state"]);
    if (!stored.account) return null;
    const state = { ...freshState(), ...stored.state };
    const value = await work(state, stored.account);
    await chrome.storage.local.set({ state });
    return value;
  });
  queue = result.catch(() => {});
  return result;
}

// Tab ids are only valid until the browser restarts, which also clears session
// storage.
async function currentSession() {
  let { session } = await chrome.storage.session.get("session");
  if (!session) {
    session = { id: crypto.randomUUID(), readyAt: Date.now() + START_DELAY_MS };
    await chrome.storage.session.set({ session });
  }
  return session;
}

// Tabs the user has viewed since the last sync.
const viewed = new Set();

// The last known contents of each tab in a normal window. If a tab is closed before
// it was ever synced, the browser only reports its id.
const lastKnown = new Map();

// Tabs whose close event has arrived but is still waiting for the lock. Maps the tab
// id to whether its whole window was closed.
const closingTabs = new Map();

// The same for tabs whose id changed, for example because the browser unloaded them.
const replacedTabs = new Map();

function follow(links, removed, added) {
  if (!links[removed]) return;
  links[added] = links[removed];
  delete links[removed];
}

async function normalWindows() {
  return chrome.windows.getAll({ windowTypes: ["normal"] });
}

const allTabs = async () => (await chrome.tabs.query({ windowType: "normal" })).map(describeTab);

const noteFiles = ({ notes }) => Object.values(notes).map(({ file }) => file?.id).filter(Boolean);

// Reconciles the state, the local tabs and the data from other computers. Returns
// false if the local tabs couldn't be read.
async function reconcile(state) {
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
    syncSoon(Math.min(wait, RELINK_MS));
    return false;
  }

  fixTimes(state, now);
  for (const other of Object.values(state.others)) {
    if (other.mode.t > state.mode.t) setMode(state, other.mode);
  }
  const files = noteFiles(state);
  mergeNotes(state.notes, Object.values(state.others).map((other) => other.notes), now, isSyncable);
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
async function rememberClosedTab(state, { tab, url, title, pinned, used, win }) {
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

function setMode(state, mode) {
  state.closed = Object.fromEntries(Object.entries({ ...state.closed, ...state.shared })
    .filter(([, entry]) => entry.closed && entry.url)
    .sort(([, a], [, b]) => b.t - a.t).slice(0, MAX_CLOSED));
  Object.assign(state, {
    mode: { value: mode.value, t: mode.t }, joined: false, tombstones: {},
    shared: {}, order: { ids: [], t: 0 }, unfinishedOrder: null, links: {}, windows: {}, previous: [],
  });
}

// Calls fail if the user closes the tab in the meantime. The next sync handles that.
const attempt = (promise) => promise.catch((error) => {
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

async function openWaiting(entries, windows) {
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

// ---- Other computers ----

const fileName = (id) => `computer-${id}`;
const noticeName = (id) => `removed-${id}`;

// Returns null if the file wasn't encrypted with this key.
async function readFile(key, id, text) {
  const data = await decrypt(key, fileName(id), text).catch(() => null);
  try {
    return data && parse(data);
  } catch (error) {
    throw error instanceof SyncError ? error : new SyncError("unreadable");
  }
}

// Anyone with access to the storage could write a removal notice, so it only counts
// if it was encrypted with the key.
const isRemoved = async (key, id, text) => text !== undefined &&
  Boolean(await decrypt(key, noticeName(id), text).catch(() => false));

// A computer that never comes back never clears its removal notice, so limit how
// many are kept. Drop notices from an earlier passphrase first, then the oldest.
async function pruneNotices(key, id) {
  const { notices } = await cloud.read();
  delete notices[id];
  const removed = await Promise.all(Object.entries(notices).map(async ([other, text]) =>
    [other, Number((await decrypt(key, noticeName(other), text).catch(() => null))?.removed) || 0]));
  await cloud.removeNotices(removed.sort(([, a], [, b]) => b - a).slice(MAX_NOTICES - 1).map(([other]) => other));
}

function parseIndex(index) {
  try {
    return Object(JSON.parse(index));
  } catch {
    return {};
  }
}

// Returns the key, or null if the passphrase is wrong.
async function unlock(index, passphrase) {
  const { salt, proof } = parseIndex(index);
  try {
    const key = await deriveKey(passphrase, salt);
    return (await checkProof(key, proof)) ? key : null;
  } catch {
    throw new SyncError("unreadable");
  }
}

// Creates the join key if needed and collects pending join requests. See approval.js.
async function updateRequests(state, { key }, { joinKey: text, messages }) {
  let joinKey = await openJoinKey(key, text);
  if (!joinKey) {
    const made = await makeJoinKey(key);
    await cloud.writeJoinKey(made);
    joinKey = await openJoinKey(key, made);
  }
  // Measure their age from when they were first seen here, because the other
  // computer's clock may be wrong.
  const now = Date.now();
  state.firstSeen = Object.fromEntries(Object.keys(messages)
    .map((name) => [name, Math.min(state.firstSeen[name] ?? now, now)]));
  const old = Object.keys(messages).filter((name) => now - state.firstSeen[name] > REQUEST_EXPIRY_MS);
  if (old.length) await cloud.removeMessages(old);
  for (const name of old) delete state.firstSeen[name];

  const joinRequests = [];
  const names = Object.keys(state.firstSeen).sort((a, b) => state.firstSeen[b] - state.firstSeen[a]);
  for (const name of names) {
    const id = name.slice("request-".length);
    if (!name.startsWith("request-") || messages[`reply-${id}`] !== undefined) continue;
    if (joinRequests.length === MAX_REQUESTS) break;
    const request = await readRequest(joinKey, id, messages[name]);
    if (!request) continue;
    const known = state.joinRequests.find((one) => one.id === id && one.pub === request.pub && one.joinKey === joinKey.pub);
    joinRequests.push(known || { ...request, id, code: await codeOf(joinKey.pub, request.pub), joinKey: joinKey.pub });
  }
  state.joinRequests = joinRequests;
}

// Makes sure no two computers have the same name.
async function makeNameUnique(state, account) {
  const taken = new Set(Object.values(state.others).map((other) => other.name));
  const { name } = account;
  for (let n = 2; taken.has(account.name); n++) account.name = `${name} ${n}`;
  if (account.name !== name) await chrome.storage.local.set({ account });
}

// Runs one sync: reads new data, updates the local tabs and uploads local changes.
// Returns true if this computer was removed by another one.
const runSync = (force) => withState(async (state, account) => {
  // Reconcile with the data already known first. After a restart, tabs must be
  // matched again before a mode change from another computer resets the shared set.
  if (!(await reconcile(state))) return false;
  const { key, computerId } = account;
  const stored = await cloud.read();
  const { index, files, notices } = stored;
  // Check this first, because the other computers may have been reset since.
  if (await isRemoved(key, computerId, notices[computerId])) return true;
  if (index === undefined) await cloud.writeIndex(account.index);
  else if (index !== account.index) {
    Object.assign(state, { joinRequests: [], error: "passphrase" }); // see continueJoining
    return false;
  }
  await updateRequests(state, account, stored).catch(console.warn);

  const mine = files[computerId];
  if (state.sent && mine?.rev !== state.sent.rev || !mine?.text) {
    const found = mine?.text && await readFile(key, computerId, mine.text).catch(() => null);
    if (found && found.sentAt > (state.sent?.at || 0)) {
      // Another computer is using a copy of this browser profile. Give this one a
      // new id.
      await chrome.storage.local.set({ account: { ...account, computerId: crypto.randomUUID() } });
      state.sent = null;
      syncSoon(0);
      return false;
    }
    // The last upload was lost, so write it again.
    if (state.sent) state.sent.digest = null;
  }

  let problem = null;
  const others = {};
  const unreadable = [];
  for (const [id, { rev, text }] of Object.entries(files)) {
    if (id === computerId) continue;
    if (await isRemoved(key, id, notices[id])) {
      await cloud.remove(id);
      continue;
    }
    const before = Object.hasOwn(state.others, id) ? state.others[id] : null;
    if (before && (before.rev === rev || text === null)) {
      others[id] = before;
      continue;
    }
    if (text === null) continue; // the other parts haven't arrived yet
    try {
      const other = await readFile(key, id, text);
      if (other) {
        others[id] = { ...other, rev };
        continue;
      }
      // Left over from before a reset. If that computer still exists, it writes its
      // file again once it has the new key.
      if (!before) {
        await cloud.remove(id);
        continue;
      }
      throw new SyncError("unreadable");
    } catch (error) {
      // One bad file must not block the others. Keep using the last data that was
      // readable.
      problem ??= error;
      if (before) others[id] = before;
      else unreadable.push(id);
    }
  }
  Object.assign(state, { others, unreadable });

  if (!(await reconcile(state))) return false;
  if (!state.sent) await makeNameUnique(state, account);
  const now = Date.now();
  const outgoing = compose(state, account, now);
  const space = outgoing && spacing(state.budget, outgoing.urgent, now);
  const wait = (state.sent?.at || 0) + space - now;
  if (outgoing && !force && wait > 0 && wait <= space) {
    syncSoon(wait);
    // The upload hasn't been retried yet, so the data is still too large.
    if (state.error === "large") problem ??= new SyncError("large");
  } else if (outgoing) {
    const rev = crypto.randomUUID().slice(0, 8);
    const text = await encrypt(key, fileName(computerId), { ...outgoing.data, pad: padding() });
    const before = state.sent;
    // Save this before writing. Otherwise the new file would look like it came from
    // a copy of this profile.
    state.sent = { ...outgoing.sent, rev };
    state.budget = spend(state.budget, now);
    await chrome.storage.local.set({ state });
    try {
      await cloud.write(computerId, rev, text);
    } catch (error) {
      state.sent = before;
      problem = error;
    }
  }
  if (problem && !(problem instanceof SyncError)) console.error(problem);
  state.error = problem ? problem.code || "internal" : null;
  return false;
});

async function sync(force = false) {
  const entered = await continueJoining().catch(console.warn);
  try {
    if (await runSync(force || entered)) {
      const { account } = await chrome.storage.local.get("account");
      await forgetAccount();
      await cloud.remove(account.computerId, true);
    }
  } catch (error) {
    if (!(error instanceof SyncError)) console.error(error);
    await withState((state) => {
      state.error = error instanceof SyncError ? error.code : "internal";
    });
  }
  await showBadge();
  if (entered) await showPopup();
}

// Shows the result to a user who is adding a computer, unless a page already does.
// Chrome may refuse to open the popup, but the badge is always updated.
async function showPopup() {
  const pages = await chrome.runtime.getContexts({ contextTypes: ["POPUP", "TAB"] });
  for (const { contextType, documentUrl, tabId } of pages) {
    if (contextType === "POPUP") return;
    if (documentUrl.endsWith("/setup.html") && (await attempt(chrome.tabs.get(tabId)))?.active) return;
  }
  await chrome.action.openPopup?.().catch(() => {});
}

async function showBadge() {
  const { account, state } = await chrome.storage.local.get(["account", "state"]);
  const count = account && state?.joinRequests?.length;
  await chrome.action.setBadgeBackgroundColor({ color: count ? "#0b6b57" : "#b3261e" });
  await chrome.action.setBadgeText({ text: count ? String(count) : account && state?.error ? "!" : "" });
  const ids = count ? state.joinRequests.map(({ id }) => id) : [];
  const { asked = [] } = await chrome.storage.session.get("asked");
  await chrome.storage.session.set({ asked: ids });
  if (ids.some((id) => !asked.includes(id))) await showPopup();
}

let timer = null;
let due = 0;
function syncSoon(delay = EVENT_DELAY_MS) {
  const at = performance.now() + delay;
  if (timer && due <= at) return;
  clearTimeout(timer);
  due = at;
  timer = setTimeout(() => {
    timer = null;
    sync();
  }, delay);
}

// ---- Joining other computers ----

// These also run one at a time. Code here may wait for `queue`, but code in `queue`
// must never wait for this.
let joins = Promise.resolve();
function whileJoining(work) {
  const result = joins.then(work);
  joins = result.catch(() => {});
  return result;
}

const writeRequest = async (joining) => cloud.writeMessage(`request-${joining.id}`, await makeRequest(joining));

async function sendJoinRequest(name, joinKey) {
  const pair = await newPair();
  const code = await codeOf(joinKey, pair.pub);
  const joining = { id: crypto.randomUUID(), name, code, at: Date.now(), joinKey, ...pair };
  await chrome.storage.local.remove("declinedBy");
  await chrome.storage.local.set({ joining });
  await writeRequest(joining);
}

async function cancelJoining() {
  const { joining } = await chrome.storage.local.get("joining");
  if (!joining) return;
  await chrome.storage.local.remove("joining");
  await cloud.removeMessages([`request-${joining.id}`, `reply-${joining.id}`]);
}

// Continues joining from wherever it stopped, since approval may take days. If two
// computers are set up before they see each other's data, they end up with different
// keys and only one key survives. The other computer then sends a join request
// automatically. Returns whether this computer was approved.
const continueJoining = () => whileJoining(async () => {
  const { account, joining, declinedBy } = await chrome.storage.local.get(["account", "joining", "declinedBy"]);
  if (!account && !joining) return false;
  const { index, joinKey: text, messages, notices } = await cloud.read();
  if (!index || account?.index === index ||
      (account && await isRemoved(account.key, account.computerId, notices[account.computerId]))) {
    await cancelJoining();
    return false;
  }
  const joinKey = await findJoinKey(text);
  if (!joining) {
    if (joinKey && declinedBy !== index) await sendJoinRequest(account.name, joinKey);
    return false;
  }
  if (!account && Math.abs(Date.now() - joining.at) > REQUEST_EXPIRY_MS) {
    await cancelJoining();
    return false;
  }
  const [request, reply] = [`request-${joining.id}`, `reply-${joining.id}`];
  if (messages[reply] !== undefined) {
    const answer = await readReply(joining, messages[reply]);
    if (!answer) {
      await cloud.removeMessages([reply]); // so that they can reply again
    } else if (!answer.key) {
      await chrome.storage.local.set({ declinedBy: index });
      await cancelJoining();
      return false;
    } else if (await checkProof(answer.key, parseIndex(index).proof)) {
      await connectWith({ ...answer, index, name: joining.name });
      return true;
    }
  }
  if (joinKey && joinKey !== joining.joinKey) {
    await cancelJoining();
    await sendJoinRequest(joining.name, joinKey);
  } else if (messages[request] === undefined) {
    await writeRequest(joining);
  }
  return false;
});

// Connects this computer to the ones that use this key.
async function connectWith({ key, index, name, passphrase }) {
  const { account } = await chrome.storage.local.get("account");
  const { notices } = await cloud.read();
  let computerId = account?.computerId;
  if (!computerId || notices[computerId]) computerId = crypto.randomUUID();
  // Its old file may be encrypted with a different key.
  await cloud.remove(computerId);
  queue = queue.then(async () => {
    const { state } = await chrome.storage.local.get("state");
    await chrome.storage.local.set({
      account: { key, name, index, computerId, ...(isGenerated(passphrase) && { passphrase }) },
      state: {
        ...freshState(), ...state, others: {}, unreadable: [], joinRequests: [], firstSeen: {}, sent: null, error: null,
      },
    });
  });
  await queue;
  await chrome.storage.local.remove("declinedBy");
  await cancelJoining();
}

// ---- Browser events ----

chrome.storage.sync.onChanged.addListener(() => syncSoon(INCOMING_DELAY_MS));
chrome.tabs.onCreated.addListener(() => syncSoon());
chrome.tabs.onMoved.addListener(() => syncSoon(SHORT_DELAY_MS));
chrome.tabs.onAttached.addListener(() => syncSoon(SHORT_DELAY_MS));
chrome.tabs.onActivated.addListener(({ tabId }) => viewed.add(tabId));
chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  const [tab] = await chrome.tabs.query({ windowId, active: true });
  if (tab) viewed.add(tab.id);
});
chrome.tabs.onUpdated.addListener(async (tabId, changed, tab) => {
  if (changed.url || changed.status === "complete" || "pinned" in changed) syncSoon();
  const { type } = await chrome.windows.get(tab.windowId).catch(() => ({}));
  if (type === "normal") lastKnown.set(tabId, describeTab(tab));
});

chrome.tabs.onRemoved.addListener(async (tabId, { isWindowClosing, windowId }) => {
  closingTabs.set(tabId, isWindowClosing);
  await withState(async (state) => {
    const shown = lastKnown.get(tabId);
    if (shown?.url) await rememberClosedTab(state, { ...shown, tab: tabId, win: windowId });
    const link = state.links[tabId];
    if (!link) return;
    if (isWindowClosing) {
      link.closing = Date.now();
    } else {
      close(state.shared, link.id, Date.now());
      delete state.links[tabId];
    }
  });
  closingTabs.delete(tabId);
  lastKnown.delete(tabId);
  syncSoon(SHORT_DELAY_MS);
  if (isWindowClosing) setTimeout(() => sync(), QUIT_DELAY_MS + 500);
});

// If no window is left, the browser is quitting, so these tabs must be kept.
chrome.windows.onRemoved.addListener(() => withState(async (state) => {
  if ((await normalWindows()).length) return;
  for (const [tabId, link] of Object.entries(state.links)) {
    if (!link.closing) continue;
    state.previous.push(remember(link));
    delete state.links[tabId];
  }
}));

chrome.tabs.onReplaced.addListener(async (added, removed) => {
  replacedTabs.set(removed, added);
  await withState((state) => follow(state.links, removed, added));
  replacedTabs.delete(removed);
});

chrome.alarms.onAlarm.addListener(() => {
  sync();
  checkForUpdate();
  cleanUpFiles().catch(console.warn);
});

chrome.runtime.onStartup.addListener(async () => {
  await chrome.storage.session.set({ startup: true });
  syncSoon(0);
});

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  const { account } = await chrome.storage.local.get("account");
  if (reason === "install" && !account) await chrome.runtime.openOptionsPage();
  syncSoon();
});

(async () => {
  await currentSession();
  syncSoon(0);
  if (!(await chrome.alarms.get("sync"))) {
    await chrome.alarms.create("sync", { periodInMinutes: 0.5 });
  }
  await showBadge();
})();

// Files are only stored in Google Drive temporarily. Once they expire, their notes
// are deleted too.
async function cleanUpFiles() {
  await resumeTransfers();
  const deleted = await sweep();
  if (!deleted.length) return;
  await withState((state) => {
    for (const [id, { file }] of Object.entries(state.notes)) {
      if (file && deleted.includes(file.id)) editNote(state.notes, id, { text: "" }, Date.now());
    }
  });
  syncSoon();
}

// ---- Requests from the popup and the setup page ----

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
async function loadWaiting() {
  const left = (await chrome.tabs.query({}))
    .map((tab) => ({ id: tab.id, page: readWaitingUrl(tab.pendingUrl || tab.url) }))
    .filter(({ page }) => page);
  await Promise.all(Array.from({ length: PARALLEL_LOADS }, async () => {
    for (let tab; (tab = left.shift());) {
      if (await attempt(chrome.tabs.update(tab.id, { url: tab.page.url }))) await waitUntilLoaded(tab.id);
    }
  }));
}

// Removes the account and all synced data from this computer. Its tabs stay open.
async function forgetAccount() {
  await loadWaiting();
  await whileJoining(async () => {
    await cancelJoining();
    await forgetTransfers();
    queue = queue.then(() => chrome.storage.local.clear());
    await queue;
  });
  await loadWaiting(); // tabs that arrived in the meantime
  await showBadge();
}

// Waits until the browser has had time to restore its tabs.
async function waitForRestore() {
  const wait = (await currentSession()).readyAt - Date.now();
  if (wait > 0 && wait <= START_DELAY_MS) await new Promise((done) => setTimeout(done, wait));
}

async function answerRequest(id, approve, answer) {
  await withState(async (state, account) => {
    const request = state.joinRequests.find((one) => one.id === id);
    const joinKey = await openJoinKey(account.key, (await cloud.read()).joinKey);
    if (!request || joinKey?.pub !== request.joinKey) return;
    await cloud.writeMessage(`reply-${id}`, await makeReply(joinKey, request, answer(account)));
    state.joinRequests = state.joinRequests.filter((one) => one !== request);
    if (approve) state.approved = { name: request.name, known: Object.keys(state.others), t: Date.now() };
  });
  await sync();
}

const requests = {
  // The first computer generates a passphrase; others can enter it.
  async connect({ passphrase, name }) {
    await whileJoining(async () => {
      const { index: found } = await cloud.read();
      if (found) {
        const key = await unlock(found, passphrase);
        if (!key) throw new SyncError("wrong");
        return connectWith({ key, index: found, name, passphrase });
      }
      const made = generate();
      const salt = newSalt();
      const key = await deriveKey(made, salt);
      const index = JSON.stringify({ salt, proof: await makeProof(key) });
      await cloud.writeIndex(index, await makeJoinKey(key));
      return connectWith({ key, index, name, passphrase: made });
    });
    await waitForRestore();
    await sync(true);
  },

  async requestToJoin({ name }) {
    if (!(await cloud.read()).index) return requests.connect({ name });
    await whileJoining(async () => {
      await cancelJoining();
      const joinKey = await findJoinKey((await cloud.read()).joinKey);
      if (!joinKey) throw new SyncError("internal");
      await sendJoinRequest(name, joinKey).catch(async (error) => {
        await cancelJoining();
        throw error;
      });
    });
  },

  cancelJoining: () => whileJoining(cancelJoining),

  approve: ({ id }) => answerRequest(id, true, ({ key, passphrase }) => ({ key, passphrase })),
  decline: ({ id }) => answerRequest(id, false, () => ({})),
  dismissLost: () => withState((state) => { state.lostAt = null; }),
  dismissApproved: () => withState((state) => { state.approved = null; }),

  async rename({ name }) {
    queue = queue.then(async () => {
      const { account } = await chrome.storage.local.get("account");
      if (account) await chrome.storage.local.set({ account: { ...account, name } });
    });
    await queue;
    await sync(true);
  },

  // The last computer to disconnect deletes everything except the removal notices.
  async disconnect() {
    await waitForRestore();
    await sync(true); // restores any tabs the browser didn't
    const { account } = await chrome.storage.local.get("account");
    await forgetAccount();
    if (!account) return;
    await cloud.remove(account.computerId);
    const { files, notices } = await cloud.read();
    const left = await Promise.all(Object.keys(files).map(async (id) =>
      !(await isRemoved(account.key, id, notices[id]))));
    if (left.some(Boolean)) return;
    await cloud.clear();
    await deleteAll().catch(console.warn);
  },

  // For a forgotten passphrase. The other computers then have to be approved again.
  reset: () => whileJoining(async () => {
    await cloud.reset();
    await cancelJoining();
  }),

  async version() {
    return VERSION;
  },

  sync() {
    checkForUpdate();
    return sync(true);
  },

  async note({ id, text, url, done }) {
    if (url !== undefined && !isSyncable(url)) throw new SyncError("internal");
    const file = await withState(async (state) => {
      const before = state.notes[id]?.file;
      editNote(state.notes, id, { text, url, done }, Date.now());
      if (!before || state.notes[id].file) return null;
      await trashFile(before.id);
      return before;
    });
    if (file) cleanUpFiles().catch(console.warn); // retried on the next alarm if this fails
    syncSoon(SHORT_DELAY_MS);
  },

  async mode({ value }) {
    if (!["mirrored", "separate"].includes(value)) throw new SyncError("internal");
    await waitForRestore();
    // Sync first, so that the mode change uses the current tabs.
    await sync(true);
    await withState((state) => {
      if (state.mode.value !== value) {
        setMode(state, { value, t: Math.max(Date.now(), state.mode.t + 1) });
      }
    });
    await sync(true);
  },

  // A single tab is loaded right away. Several tabs are restored as waiting tabs.
  async reopen({ ids }) {
    await withState(async (state) => {
      const entries = ids.map((id) => [id, state.shared[id] || state.closed[id]])
        .filter(([, entry]) => entry?.closed && entry.url);
      const mirrored = state.mode.value === "mirrored";
      const windows = mirrored ? state.windows : Object.fromEntries((await allTabs()).filter((tab) => tab.url)
        .map(({ windowId }) => [windowId, windowOf(state.session, windowId)]));
      const tabs = entries.length === 1
        ? [await chrome.tabs.create({ url: entries[0][1].url })]
        : await openWaiting(entries.map(([, entry]) => ({ ...entry, pinned: !mirrored && entry.pinned })), windows);
      if (entries.length > 1 && tabs[0]) {
        await attempt(chrome.windows.update(tabs[0].windowId, { focused: true }));
      }
      entries.forEach(([id, entry], i) => {
        if (!tabs[i]) return;
        delete state.closed[id];
        if (!state.shared[id]) return; // treated like any new tab
        change(entry, { pinned: false }, Date.now());
        delete entry.closed;
        state.links[tabs[i].id] = {
          id, url: entry.url, seen: entry.url, pinned: false, win: entry.win,
          active: tabs[i].active, fresh: true,
        };
      });
    });
    syncSoon();
  },

  // Opens the tabs of another computer that aren't open here yet, either all of them
  // or those of one window. Keeps them grouped by window and focuses the first one.
  openAll: ({ computerId, win }) => withState(async (state) => {
    const here = await allTabs();
    const windows = {};
    let first = null;
    const groups = Map.groupBy(state.others[computerId]?.tabs || [], (tab) => tab.win);
    for (const [name, tabs] of groups) {
      if (win !== undefined && win !== name) continue;
      const urls = new Set(tabs.map((tab) => tab.url));
      const [known] = [...Map.groupBy(here.filter((tab) => urls.has(tab.url)), (tab) => tab.windowId)]
        .sort(([, a], [, b]) => b.length - a.length);
      // If the window was opened here before, add the missing tabs to it.
      const key = `window ${name}`;
      if (known && known[1].length * 2 >= tabs.length) windows[known[0]] = key;
      const missing = tabs.filter((tab) => !here.some(({ url }) => url === tab.url));
      const [tab] = await openWaiting(missing.map((entry) => ({ ...entry, win: key })), windows);
      first ??= tab?.windowId ?? known?.[0];
    }
    if (first) await attempt(chrome.windows.update(first, { focused: true }));
  }),

  async forget({ computerId }) {
    await withState(async (state, account) => {
      if (computerId === account.computerId) return;
      await pruneNotices(account.key, computerId);
      // The removed computer disconnects itself when it reads this.
      await cloud.writeNotice(computerId,
        await encrypt(account.key, noticeName(computerId), { removed: Date.now() }));
      await cloud.remove(computerId);
    });
    await sync(true);
  },
};

Object.assign(requests, transferRequests({
  noteOf: (id) => withState((state) => state.notes[id]),
  async addNote(id, text, file) {
    await withState((state) => editNote(state.notes, id, { text, file }, Date.now()));
    syncSoon(SHORT_DELAY_MS);
  },
}));

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !Object.hasOwn(requests, message.type)) return;
  requests[message.type](message).then(
    (value) => respond({ value }),
    (error) => {
      if (!(error instanceof SyncError)) console.error(error);
      respond({ error: error instanceof SyncError ? error.code : "internal" });
    });
  return true;
});
