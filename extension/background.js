import * as gist from "./gist.js";
import { SyncError } from "./gist.js";
import {
  checkProof, decrypt, deriveKey, encrypt, isCode, isWhole, makeCode, makeProof, newSalt, openCode,
} from "./crypto.js";
import { editNote, mergeNotes } from "./notes.js";
import { arrange, moves, sorted } from "./order.js";
import {
  change, close, KEEP_CLOSED_MS, merge, observe, plan, relink, relinkByPlace, remember,
} from "./shared.js";
import { checkForUpdate, VERSION } from "./update.js";
import { describeTab, isSyncable, readWaitingUrl, waitingUrl } from "./urls.js";

const FORMAT = 1;
const EVENT_DELAY_MS = 3_000; // lets redirects and bursts of tabs settle
const MIN_INTERVAL_MS = 15_000; // between requests, to stay clear of GitHub's limits
const START_DELAY_MS = 5_000; // lets the browser restore its own tabs first
const STUCK_MS = 15_000; // a page still loading after this may never finish
const RELINK_MS = 500; // how often to look for them meanwhile
const QUIT_DELAY_MS = 10_000; // tells closing a window from quitting the browser
const CLOSE_WAIT_MS = 2_000; // for a page that asks the user before it closes
const AWAY_SECONDS = 60; // without a key or the mouse, nobody is there
const LONGEST_PAUSE_MS = 2 * 60 * 60 * 1000;

// Kept in chrome.storage.local:
//   account  { token, key, gistId, index, computerId, name }
//   state    as below
const freshState = () => ({
  mode: { value: "separate", t: 0 }, // "separate" or "same"; the latest choice wins
  joined: false, // whether this computer's tabs are in the shared set yet
  shared: {},
  order: { ids: [], t: 0 }, // of the shared tabs
  closed: {}, // from shared sets that were left, to open them again
  notes: {},
  links: {},
  previous: [],
  session: null,
  tabs: [], // open here
  waiting: [], // of those, the ones that have not loaded yet
  reopen: false, // the waiting tabs may have gone away with the extension
  others: {}, // what the other computers last sent, by computer id
  unreadable: [], // ids of computers whose data cannot be read
  renew: false, // move to a new gist soon, to leave past versions behind
  etag: null,
  restored: null, // ids of the tabs there when the browser had just started
  loading: {}, // by tab id: { url, since }
  sent: null, // { digest, last, text, at } of this computer's file
  sending: null, // the same, while it is not known whether it arrived
  lastSync: 0,
  lastTry: 0,
  retryAt: 0,
  error: null,
});

// Everything that touches `state` runs one at a time, and never waits for the
// network while it holds the lock.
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

// Tab ids mean nothing after a restart, and session storage is emptied by one.
async function currentSession() {
  let { session } = await chrome.storage.session.get("session");
  if (!session) {
    session = { id: crypto.randomUUID(), readyAt: Date.now() + START_DELAY_MS };
    await chrome.storage.session.set({ session });
  }
  return session;
}

// Tabs looked at since they were last compared.
const touched = new Set();

// Closed tabs whose event has arrived but whose turn for the lock has not.
const closedNow = new Set();

async function normalWindows() {
  return chrome.windows.getAll({ windowTypes: ["normal"] });
}

// Brings the state, the tabs here and the other computers' data together.
// Returns whether the tabs here could be read.
async function reconcile(state, account) {
  const session = await currentSession();
  if (state.session !== session.id) {
    state.previous.push(...Object.values(state.links).map(remember));
    state.links = {};
    state.session = session.id;
    state.reopen = true;
    state.restored = null;
  }

  // Without a window there is nothing to compare with, and nothing may change:
  // these tabs come back with the next window.
  if (!(await normalWindows()).length) return false;
  const query = async () => (await chrome.tabs.query({ windowType: "normal" })).map(describeTab);
  let tabs = await query();
  const now = Date.now();
  state.restored ??= tabs.map((tab) => tab.id);
  settle(state, tabs, now);

  const wait = session.readyAt - now;
  if (wait > 0 && wait <= START_DELAY_MS) {
    if (state.mode.value === "same") relink({ ...state, tabs });
    syncSoon(Math.min(wait, RELINK_MS));
    return false;
  }

  for (const other of Object.values(state.others)) {
    if (other.mode.t > state.mode.t) setMode(state, other.mode);
  }
  mergeNotes(state.notes, Object.values(state.others).map((other) => other.notes), now, isSyncable);

  if (state.reopen) {
    state.reopen = false;
    // Updating or switching off an extension closes its pages. When the browser
    // itself starts, what to bring back is up to the browser.
    const { startup } = await chrome.storage.session.get("startup");
    if (!startup && state.mode.value === "separate") {
      const open = new Set(tabs.map((tab) => tab.url));
      await openWaiting(state.waiting.filter((tab) => !open.has(tab.url)));
      tabs = await query();
    }
  }

  if (state.mode.value === "same") {
    const { shared, links } = state;
    for (const [tabId, link] of Object.entries(links)) {
      if (link.closing > now) link.closing = now; // the clock was set back
      if (closedNow.has(Number(tabId)) || (link.closing && now - link.closing >= QUIT_DELAY_MS)) {
        close(shared, link.id, now);
        delete links[tabId];
      }
    }
    const joined = Object.values(state.others)
      .filter((other) => other.mode.value === "same" && other.mode.t === state.mode.t);
    merge(shared, joined.map((other) => other.shared), now, isSyncable);
    if (state.previous.length) {
      relink({ ...state, tabs });
      relinkByPlace({ ...state, tabs });
    }
    const redundant = observe({
      shared, links, previous: state.previous, tabs, now,
      // In an old set, a tab closed long ago must not claim one open here.
      joinedAt: state.joined || now - state.mode.t > KEEP_CLOSED_MS ? 0 : state.mode.t,
      newId: () => crypto.randomUUID(),
      touched,
      userHere: (await chrome.idle.queryState(AWAY_SECONDS)) === "active",
    });
    touched.clear();
    state.joined = true;
    state.previous = [];
    // What was moved here counts, unless another computer moved something later.
    const latest = joined.map((other) => other.order)
      .reduce((a, b) => (b.t > a.t ? b : a), state.order);
    if (latest !== state.order) state.order = latest;
    else updateOrder(state, tabs, now);
    await apply(state, redundant, tabs);
    tabs = await query();
    await putInOrder(state, tabs);
    updateOrder(state, tabs = await query(), now);
  }

  const syncable = tabs.filter((tab) => tab.url);
  state.tabs = syncable.map(({ url, title, pinned, used }) => ({ url, title, pinned, used }));
  state.waiting = syncable.filter((tab) => tab.waiting).map(({ url, title }) => ({ url, title }));
  return true;
}

function setMode(state, mode) {
  state.closed = Object.fromEntries(Object.entries({ ...state.closed, ...state.shared })
    .filter(([, entry]) => entry.closed && entry.url)
    .sort(([, a], [, b]) => b.t - a.t).slice(0, KEPT_CLOSED));
  Object.assign(state, {
    mode: { value: mode.value, t: mode.t }, joined: false,
    shared: {}, order: { ids: [], t: 0 }, links: {}, previous: [],
  });
}

// A tab the user closes meanwhile makes a call fail; the next round sees that.
const attempt = (promise) => promise.catch((error) => {
  console.warn(error);
  return null;
});

async function openWaiting(entries) {
  const target = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
  const opened = [];
  for (const entry of entries) {
    opened.push(await attempt(chrome.tabs.create({
      windowId: target.id, url: waitingUrl(entry), pinned: Boolean(entry.pinned), active: false,
    })));
  }
  return opened;
}

// Some pages never finish loading, and must not be left out for ever.
function settle(state, tabs, now) {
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

// The shared tabs of each window, from left to right. Moving tabs would tear
// tab groups apart, so a window with groups keeps its own order.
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

function updateOrder(state, tabs, now) {
  const ids = arrange(state.order.ids, [...sharedWindows(state, tabs).values()],
    (id) => state.shared[id] && !state.shared[id].closed);
  if (ids.join("\n") !== state.order.ids.join("\n")) {
    state.order = { ids, t: Math.max(now, state.order.t + 1) };
  }
}

// Shared tabs trade places among themselves; others stay where they are.
async function putInOrder(state, tabs) {
  for (const [windowId, window] of sharedWindows(state, tabs)) {
    const tabOf = new Map(window.map((tab) => [tab.id, tab.tabId]));
    const wanted = sorted(state.order.ids, window).map((id) => tabOf.get(id));
    const all = tabs.filter((tab) => tab.windowId === windowId)
      .sort((a, b) => a.index - b.index).map((tab) => tab.id);
    for (const [tabId, index] of moves(all, wanted)) {
      if (!(await attempt(chrome.tabs.move(tabId, { index })))) return;
    }
  }
}

async function apply(state, redundant, tabs) {
  const actions = plan(state);
  if (actions.open.length) {
    // Should the browser quit halfway, these tabs must be known when it returns.
    await chrome.storage.local.set({ state });
  }
  const place = new Map(state.order.ids.map((id, i) => [id, i]));
  actions.open.sort((a, b) => (place.get(a.id) ?? 1e9) - (place.get(b.id) ?? 1e9));
  const opened = await openWaiting(actions.open.map(({ entry }) => entry));
  actions.open.forEach(({ id, entry }, i) => {
    if (opened[i]) {
      state.links[opened[i].id] = {
        id, url: entry.url, seen: entry.url, pinned: entry.pinned, fresh: true,
      };
    }
  });

  const closing = [...redundant, ...actions.close];
  // Closing the last tab would quit the browser.
  if (closing.length && closing.length >= tabs.length && !opened.some(Boolean)) {
    await chrome.tabs.create({});
  }
  await Promise.all(closing.map(async (tabId) => {
    const result = await Promise.race([
      chrome.tabs.remove(tabId).then(() => "closed", () => "refused"),
      new Promise((done) => setTimeout(done, CLOSE_WAIT_MS, "asking")),
    ]);
    if (result === "closed") delete state.links[tabId];
    // Something unsaved is on that page. It stays until the user decides.
    if (result === "asking" && state.links[tabId]) state.links[tabId].kept = true;
  }));

  for (const { tabId, entry } of actions.navigate) {
    if (await attempt(chrome.tabs.update(tabId, { url: waitingUrl(entry) }))) {
      Object.assign(state.links[tabId], { url: entry.url, seen: entry.url, fresh: true });
    }
  }
  for (const { tabId, entry } of actions.pin) {
    if (await attempt(chrome.tabs.update(tabId, { pinned: entry.pinned }))) {
      state.links[tabId].pinned = entry.pinned;
    }
  }
}

// ---- Network ----

const payload = (state, account) => ({
  format: FORMAT,
  name: account.name,
  mode: state.mode,
  tabs: state.tabs,
  shared: state.mode.value === "same" ? state.shared : {},
  order: state.order,
  notes: state.notes,
});

// Neither a title that changes by itself, such as an unread count, nor the time
// a tab was used is worth a write. Which one was used last is, now and then.
const KEPT_CLOSED = 50;
const LAST_USED_MS = 2 * 60 * 1000;
const lastUsed = (data) =>
  data.tabs.reduce((a, b) => (b.used > a.used ? b : a), { used: 0 }).url;
const digest = (data) => JSON.stringify({
  ...data,
  tabs: data.tabs.map((tab) => [tab.url, tab.pinned, Boolean(tab.title)]),
});

// Returns null for a computer that was removed.
function checkPayload(data) {
  if (data?.removed) return null;
  if (data?.format > FORMAT) throw new SyncError("newer");
  if (data?.format !== FORMAT || !Array.isArray(data.tabs) || !Number.isFinite(data.mode?.t) ||
      !["same", "separate"].includes(data.mode.value) || typeof data.shared !== "object" ||
      typeof (data.notes ?? {}) !== "object") {
    throw new SyncError("unreadable");
  }
  return {
    name: String(data.name || ""),
    mode: data.mode,
    tabs: data.tabs.filter((tab) => isSyncable(tab?.url)),
    shared: data.shared || {},
    order: Array.isArray(data.order?.ids) && Number.isFinite(data.order.t)
      ? data.order : { ids: [], t: 0 },
    notes: data.notes || {},
    sentAt: Number(data.sentAt) || 0,
  };
}

async function readFile(key, id, text) {
  try {
    if (text === null) throw new Error("incomplete");
    return checkPayload(await decrypt(key, gist.fileName(id), text));
  } catch (error) {
    throw error instanceof SyncError ? error : new SyncError("unreadable");
  }
}

async function exchange(force) {
  const now = Date.now();
  const account = await withState(async (state, current) => {
    if (!(await reconcile(state, current))) return null;
    // A longer wait than there can be means that the clock was set back.
    const pause = state.retryAt - now;
    if (pause > 0 && pause <= LONGEST_PAUSE_MS) return null;
    const wait = state.lastTry + MIN_INTERVAL_MS - now;
    if (!force && wait > 0 && wait <= MIN_INTERVAL_MS) {
      syncSoon(wait);
      return null;
    }
    state.lastTry = now;
    return current;
  });
  if (!account) return;

  try {
    let done;
    try {
      done = await round(account);
    } catch (error) {
      if (error.code !== "missing") throw error;
      done = await round(await relocate(account));
    }
    if (done) await withAccount(account, (state) => {
      Object.assign(state, { lastSync: Date.now(), error: null, retryAt: 0 });
    });
  } catch (error) {
    if (!(error instanceof SyncError)) console.error(error);
    await withAccount(account, (state) => {
      state.error = error instanceof SyncError ? error.code : "internal";
      state.retryAt = error.retryAt || 0;
    });
  }
  await showBadge();
}

// The computer may be disconnected, or connected anew, during a request.
const withAccount = ({ computerId, token }, work) => withState((state, current) =>
  current.computerId === computerId && current.token === token ? work(state, current) : null);

async function useGist(account, gistId) {
  const moved = { ...account, gistId };
  await withAccount(account, async (state, current) => {
    await chrome.storage.local.set({ account: { ...current, gistId } });
    Object.assign(state, { etag: null, renew: false });
  });
  return moved;
}

// Another computer has moved the data to a new gist.
async function relocate(account) {
  const found = await gist.find(account.token);
  if (!found) throw new SyncError("missing");
  if (found.index !== account.index) throw new SyncError("passphrase");
  return useGist(account, found.id);
}

// Returns whether everything here and there has been taken in.
async function round(account) {
  const { token, key, gistId, computerId } = account;
  const before = await withAccount(account, ({ etag, others, sent, sending }) =>
    ({ etag, others, sent, sending }));
  if (!before) return false;

  let problem = null;
  const others = {};
  const unreadable = [];
  const remote = await gist.read(token, gistId, before.etag);
  if (remote) {
    const own = remote.files[computerId];
    if (own !== undefined && own !== before.sent?.text && own !== before.sending?.text) {
      const found = await readFile(key, computerId, own).catch(() => undefined);
      if (found === null) {
        // Someone removed this computer from another one.
        await forgetAccount();
        return false;
      }
      if (found?.sentAt > Math.max(before.sent?.at || 0, before.sending?.at || 0)) {
        // Another computer runs on a copy of this browser profile. Part ways.
        await withAccount(account, async (state, current) => {
          await chrome.storage.local.set({ account: { ...current, computerId: crypto.randomUUID() } });
          Object.assign(state, { sent: null, sending: null, etag: null, lastTry: 0 });
        });
        syncSoon();
        return false;
      }
    }
    for (const [id, text] of Object.entries(remote.files)) {
      if (id === computerId) continue;
      try {
        const other = await readFile(key, id, text);
        if (other) others[id] = other;
      } catch (error) {
        // One bad file must not stop the others. What it last said still holds.
        problem ??= error;
        if (Object.hasOwn(before.others, id)) others[id] = before.others[id];
        else unreadable.push(id);
      }
    }
  }

  let ready = false;
  const outgoing = await withAccount(account, async (state, current) => {
    const old = { others: state.others, etag: state.etag };
    if (remote) {
      Object.assign(state, { others, unreadable });
      // Asking again in full is the only way to notice that it was repaired.
      state.etag = problem ? null : remote.etag;
      state.renew ||= remote.old;
      if (state.sent && remote.files[computerId] !== state.sent.text) state.sent = null;
    }
    ready = await reconcile(state, current);
    if (!ready) {
      // The last window closed meanwhile. Take it all in when there is one again.
      Object.assign(state, old);
      return null;
    }
    const data = payload(state, current);
    const { sent } = state;
    const known = digest(data) === sent?.digest &&
      (lastUsed(data) === sent.last || Math.abs(Date.now() - sent.at) < LAST_USED_MS);
    return known ? null : data;
  });

  if (outgoing) {
    const at = Date.now();
    const text = await encrypt(key, gist.fileName(computerId), { ...outgoing, sentAt: at });
    if (text.length > 1_000_000) throw new SyncError("large");
    const sending = { digest: digest(outgoing), last: lastUsed(outgoing), text, at };
    await withAccount(account, (state) => { state.sending = sending; });
    await gist.write(token, gistId, computerId, text);
    await withAccount(account, (state) => { state.sent = sending; });
  }

  if (await withAccount(account, (state) => state.renew)) {
    const renewed = await gist.renew(token, gistId);
    if (renewed) await useGist(account, renewed);
    else await relocate(account);
  }
  if (problem) throw problem;
  return ready;
}

let running = null;
async function sync(force = false) {
  // A round already under way may have read the tabs before the latest change.
  while (running) await running;
  running = exchange(force)
    .catch(async (error) => {
      console.error(error);
      await withState((state) => { state.error = "internal"; });
      await showBadge();
    })
    .finally(() => { running = null; });
  return running;
}

async function showBadge() {
  const { account, state } = await chrome.storage.local.get(["account", "state"]);
  await chrome.action.setBadgeBackgroundColor({ color: "#b3261e" });
  await chrome.action.setBadgeText({ text: account && state?.error ? "!" : "" });
}

let timer = null;
function syncSoon(delay = EVENT_DELAY_MS) {
  timer ??= setTimeout(() => {
    timer = null;
    sync();
  }, delay);
}

// ---- Browser events ----

chrome.tabs.onCreated.addListener(() => syncSoon());
chrome.tabs.onMoved.addListener(() => syncSoon());
chrome.tabs.onActivated.addListener(({ tabId }) => touched.add(tabId));
chrome.tabs.onUpdated.addListener((tabId, changed) => {
  if (changed.url || changed.status === "complete" || "pinned" in changed) syncSoon();
});

chrome.tabs.onRemoved.addListener(async (tabId, { isWindowClosing }) => {
  if (!isWindowClosing) closedNow.add(tabId);
  await withState((state) => {
    const link = state.links[tabId];
    if (!link) return;
    if (isWindowClosing) {
      link.closing = Date.now();
    } else {
      close(state.shared, link.id, Date.now());
      delete state.links[tabId];
    }
  });
  closedNow.delete(tabId);
  syncSoon();
  if (isWindowClosing) setTimeout(() => sync(), QUIT_DELAY_MS + 500);
});

// With no window left the browser is quitting: those tabs are still wanted.
chrome.windows.onRemoved.addListener(() => withState(async (state) => {
  if ((await normalWindows()).length) return;
  for (const [tabId, link] of Object.entries(state.links)) {
    if (!link.closing) continue;
    state.previous.push(remember(link));
    delete state.links[tabId];
  }
}));

chrome.tabs.onReplaced.addListener((added, removed) => withState((state) => {
  if (!state.links[removed]) return;
  state.links[added] = state.links[removed];
  delete state.links[removed];
}));

chrome.alarms.onAlarm.addListener(() => {
  sync();
  checkForUpdate();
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

// ---- Requests from the popup and the setup page ----

// Takes the account and everything synced off this computer. Its tabs stay.
async function forgetAccount() {
  // Waiting tabs are pages of this extension; make them ordinary ones.
  for (const tab of await chrome.tabs.query({})) {
    const waiting = readWaitingUrl(tab.pendingUrl || tab.url);
    if (waiting) await attempt(chrome.tabs.update(tab.id, { url: waiting.url }));
  }
  queue = queue.then(() => chrome.storage.local.clear());
  await queue;
  await showBadge();
}

// The browser has had the time to restore its tabs.
async function settled() {
  const wait = (await currentSession()).readyAt - Date.now();
  if (wait > 0 && wait <= START_DELAY_MS) await new Promise((done) => setTimeout(done, wait));
}

const requests = {
  // What to paste on another computer in place of a token.
  async invite() {
    const { account } = await chrome.storage.local.get("account");
    if (!account) throw new SyncError("internal");
    return makeCode(account.key, JSON.parse(account.index).salt, account.token);
  },

  async connect({ token: given, passphrase, name }) {
    if (isCode(given) && !isWhole(given)) throw new SyncError("code");
    const token = isCode(given) ? await openCode(passphrase, given) : given;
    if (!token) throw new SyncError("passphrase");
    const stored = await chrome.storage.local.get("account");
    let found = await gist.find(token);
    let key;
    if (found) {
      key = await deriveKey(passphrase, found.salt);
      if (!(await checkProof(key, found.proof))) throw new SyncError("passphrase");
    } else {
      const salt = newSalt();
      key = await deriveKey(passphrase, salt);
      const created = await gist.create(token, salt, await makeProof(key));
      // Settles which gist to use if another computer made one just now.
      found = await gist.find(token);
      if (!found) throw new SyncError("server");
      if (found.salt !== salt) {
        await gist.remove(token, created);
        key = await deriveKey(passphrase, found.salt);
        if (!(await checkProof(key, found.proof))) throw new SyncError("passphrase");
      }
    }
    let computerId = stored.account?.computerId || crypto.randomUUID();
    const { files } = await gist.read(token, found.id);
    if (files[computerId] !== undefined &&
        (await readFile(key, computerId, files[computerId]).catch(() => ({}))) === null) {
      computerId = crypto.randomUUID(); // it was removed, and is now back
    }
    const account = { token, key, name, gistId: found.id, index: found.index, computerId };
    queue = queue.then(async () => {
      const { state } = await chrome.storage.local.get("state");
      await chrome.storage.local.set({
        account,
        state: { ...freshState(), ...state, etag: null, error: null, retryAt: 0 },
      });
    });
    await queue;
    await settled();
    await sync(true);
  },

  async rename({ name }) {
    queue = queue.then(async () => {
      const { account } = await chrome.storage.local.get("account");
      if (account) await chrome.storage.local.set({ account: { ...account, name } });
    });
    await queue;
    await sync(true);
  },

  // Returns whether this computer's data is still on GitHub.
  async disconnect() {
    while (running) await running;
    const { account } = await chrome.storage.local.get("account");
    await forgetAccount();
    if (!account) return false;
    const { token, key, computerId } = account;
    try {
      const found = await gist.find(token);
      if (!found || found.index !== account.index) return false;
      const { files } = await gist.read(token, found.id);
      const own = files[computerId];
      delete files[computerId];
      // A file that cannot be read may belong to a computer still in use.
      const others = await Promise.all(Object.entries(files).map(([id, text]) =>
        readFile(key, id, text).catch(() => true)));
      if (others.some(Boolean)) {
        if (own !== undefined) await gist.write(token, found.id, computerId, null);
      }
      else await gist.remove(token, found.id);
      return false;
    } catch {
      return true;
    }
  },

  async version() {
    return VERSION;
  },

  sync() {
    checkForUpdate();
    return sync(true);
  },

  async note({ id, text, url, done }) {
    if (url !== undefined && !isSyncable(url)) throw new SyncError("internal");
    await withState((state) => editNote(state.notes, id, { text, url, done }, Date.now()));
    syncSoon();
  },

  async mode({ value }) {
    if (!["same", "separate"].includes(value)) throw new SyncError("internal");
    await settled();
    // Join what is there now, not what was there at the last check.
    await sync(true);
    await withState((state) => {
      if (state.mode.value !== value) {
        setMode(state, { value, t: Math.max(Date.now(), state.mode.t + 1) });
      }
    });
    await sync(true);
  },

  // One closed tab is opened to be read at once; several come back waiting.
  async reopen({ ids }) {
    await withState(async (state) => {
      const entries = ids.map((id) => [id, state.shared[id] || state.closed[id]])
        .filter(([, entry]) => entry?.closed && entry.url);
      const tabs = entries.length === 1
        ? [await chrome.tabs.create({ url: entries[0][1].url })]
        : await openWaiting(entries.map(([, entry]) => ({ ...entry, pinned: false })));
      entries.forEach(([id, entry], i) => {
        if (!tabs[i]) return;
        delete state.closed[id];
        if (!state.shared[id]) return; // a new tab like any other
        change(entry, { pinned: false }, Date.now());
        delete entry.closed;
        state.links[tabs[i].id] = {
          id, url: entry.url, seen: entry.url, pinned: false, active: tabs[i].active, fresh: true,
        };
      });
    });
    syncSoon();
  },

  // Opens every tab of another computer that is not open here yet.
  openAll: ({ computerId }) => withState(async (state) => {
    const open = new Set((await chrome.tabs.query({})).map((tab) => describeTab(tab).url));
    const tabs = state.others[computerId]?.tabs || [];
    await openWaiting(tabs.filter((tab) => !open.has(tab.url)));
  }),

  async forget({ computerId }) {
    await sync(true); // finds the gist in use, should it have moved
    const { account } = await chrome.storage.local.get("account");
    if (!account || computerId === account.computerId) return;
    // It disconnects itself when it reads this.
    const text = await encrypt(account.key, gist.fileName(computerId), { removed: true });
    await gist.write(account.token, account.gistId, computerId, text);
    await withState((state) => {
      delete state.others[computerId];
      state.renew = true;
    });
    await sync(true);
  },
};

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
