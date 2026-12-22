import * as gist from "./gist.js";
import { SyncError } from "./gist.js";
import { checkProof, decrypt, deriveKey, encrypt, makeProof, newSalt } from "./crypto.js";
import { change, close, merge, observe, plan } from "./shared.js";
import { describeTab, isSyncable, readWaitingUrl, waitingUrl } from "./urls.js";

const FORMAT = 1;
const EVENT_DELAY_MS = 3_000; // lets redirects and bursts of tabs settle
const MIN_INTERVAL_MS = 15_000; // between requests, to stay clear of GitHub's limits
const START_DELAY_MS = 5_000; // lets the browser restore its own tabs first
const QUIT_DELAY_MS = 10_000; // tells closing a window from quitting the browser

// Kept in chrome.storage.local:
//   account  { token, key, gistId, computerId, name }
//   state    as below
const freshState = () => ({
  mode: { value: "separate", t: 0 }, // "separate" or "same"; the latest choice wins
  joined: false, // whether this computer's tabs are in the shared set yet
  shared: {},
  links: {},
  previous: [],
  session: null,
  tabs: [], // open here
  waiting: [], // of those, the ones that have not loaded yet
  reopen: false, // the waiting tabs went away with an extension update
  others: {}, // what the other computers last sent, by computer id
  etag: null,
  sent: null, // { digest, text } of this computer's file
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

// Closed tabs whose event has arrived but whose turn for the lock has not.
const closedNow = new Set();

async function normalWindows() {
  return chrome.windows.getAll({ windowTypes: ["normal"] });
}

// Brings the state, the tabs here and the other computers' data together.
// Returns whether the tabs here could be read.
async function reconcile(state, account) {
  const session = await currentSession();
  const wait = session.readyAt - Date.now();
  if (wait > 0) {
    syncSoon(wait);
    return false;
  }
  if (state.session !== session.id) {
    state.previous = Object.values(state.links).map(({ id, seen }) => ({ id, seen }));
    state.links = {};
    state.session = session.id;
  }

  for (const other of Object.values(state.others)) {
    if (other.mode.t > state.mode.t) setMode(state, other.mode);
  }

  if (!(await normalWindows()).length) return false;
  const query = async () => (await chrome.tabs.query({ windowType: "normal" })).map(describeTab);
  let tabs = await query();
  const now = Date.now();

  if (state.reopen) {
    state.reopen = false;
    if (state.mode.value === "separate") {
      const open = new Set(tabs.map((tab) => tab.url));
      await openWaiting(state.waiting.filter((tab) => !open.has(tab.url)));
      tabs = await query();
    }
  }

  if (state.mode.value === "same") {
    const { shared, links } = state;
    for (const [tabId, link] of Object.entries(links)) {
      if (closedNow.has(Number(tabId)) || (link.closing && now - link.closing >= QUIT_DELAY_MS)) {
        close(shared, link.id, now);
        delete links[tabId];
      }
    }
    merge(shared, Object.values(state.others)
      .filter((other) => other.mode.value === "same" && other.mode.t === state.mode.t)
      .map((other) => other.shared), now, isSyncable);
    const redundant = observe({
      shared, links, previous: state.previous, tabs, now,
      joinedAt: state.joined ? 0 : state.mode.t,
      newId: () => crypto.randomUUID(),
    });
    state.joined = true;
    state.previous = [];
    await apply(state, redundant, tabs);
    tabs = await query();
  }

  const syncable = tabs.filter((tab) => tab.url);
  state.tabs = syncable.map(({ url, title, pinned }) => ({ url, title, pinned }));
  state.waiting = syncable.filter((tab) => tab.waiting).map(({ url, title }) => ({ url, title }));
  return true;
}

function setMode(state, mode) {
  Object.assign(state, {
    mode: { value: mode.value, t: mode.t }, joined: false, shared: {}, links: {}, previous: [],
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

async function apply(state, redundant, tabs) {
  const actions = plan(state);
  const opened = await openWaiting(actions.open.map(({ entry }) => entry));
  actions.open.forEach(({ id, entry }, i) => {
    if (opened[i]) {
      state.links[opened[i].id] = {
        id, url: entry.url, seen: entry.url, pinned: entry.pinned, waiting: true,
      };
    }
  });

  const closing = [...redundant, ...actions.close];
  // Closing the last tab would quit the browser.
  if (closing.length && closing.length >= tabs.length && !opened.some(Boolean)) {
    await chrome.tabs.create({});
  }
  for (const tabId of closing) {
    delete state.links[tabId];
    await attempt(chrome.tabs.remove(tabId));
  }

  for (const { tabId, entry } of actions.navigate) {
    if (await attempt(chrome.tabs.update(tabId, { url: waitingUrl(entry) }))) {
      Object.assign(state.links[tabId], { url: entry.url, seen: entry.url, waiting: true });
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
});

// A title that changes by itself, such as an unread count, is not worth a write.
const digest = (data) =>
  JSON.stringify({ ...data, tabs: data.tabs.map((tab) => [tab.url, tab.pinned, Boolean(tab.title)]) });

function checkPayload(data) {
  if (data?.format > FORMAT) throw new SyncError("newer");
  if (data?.format !== FORMAT || !Array.isArray(data.tabs) || !Number.isFinite(data.mode?.t) ||
      !["same", "separate"].includes(data.mode.value) || typeof data.shared !== "object") {
    throw new SyncError("unreadable");
  }
  return {
    name: String(data.name || ""),
    mode: data.mode,
    tabs: data.tabs.filter((tab) => isSyncable(tab?.url)),
    shared: data.shared || {},
    sentAt: Number(data.sentAt) || 0,
  };
}

async function exchange(force) {
  const now = Date.now();
  const start = await withState(async (state, account) => {
    await reconcile(state, account);
    if (state.retryAt > now) return null;
    const wait = state.lastTry + MIN_INTERVAL_MS - now;
    if (!force && wait > 0) {
      syncSoon(Math.min(wait, MIN_INTERVAL_MS));
      return null;
    }
    state.lastTry = now;
    return { account, etag: state.etag, others: state.others };
  });
  if (!start) return;
  const { account } = start;
  const { token, key, gistId, computerId } = account;
  // The account may be replaced or removed while a request is on its way.
  const withSameAccount = (work) => withState((state, current) =>
    current.computerId === computerId && current.gistId === gistId ? work(state, current) : null);

  let problem = null;
  try {
    const remote = await gist.read(token, gistId, start.etag);
    const others = {};
    if (remote) {
      for (const [id, text] of Object.entries(remote.files)) {
        if (id === computerId) continue;
        try {
          if (text === null) throw new SyncError("unreadable");
          others[id] = checkPayload(await decrypt(key, gist.fileName(id), text));
        } catch (error) {
          // One bad file must not stop the others. What it last said still holds.
          problem ??= error instanceof SyncError ? error : new SyncError("unreadable");
          if (start.others[id]) others[id] = start.others[id];
        }
      }
    }

    const outgoing = await withSameAccount(async (state, current) => {
      if (remote) {
        state.others = others;
        // Asking again in full is the only way to notice that it was repaired.
        state.etag = problem ? null : remote.etag;
        if (state.sent && remote.files[computerId] !== state.sent.text) state.sent = null;
      }
      if (!(await reconcile(state, current))) return null;
      const data = payload(state, current);
      return digest(data) === state.sent?.digest ? null : data;
    });

    if (outgoing) {
      const text = await encrypt(key, gist.fileName(computerId), { ...outgoing, sentAt: Date.now() });
      if (text.length > 1_000_000) throw new SyncError("large");
      await gist.write(token, gistId, computerId, text);
      await withSameAccount((state) => {
        state.sent = { digest: digest(outgoing), text };
      });
    }
    if (problem) throw problem;
    await withSameAccount((state) => {
      Object.assign(state, { lastSync: Date.now(), error: null, retryAt: 0 });
    });
  } catch (error) {
    if (!(error instanceof SyncError)) console.error(error);
    await withSameAccount((state) => {
      state.error = error instanceof SyncError ? error.code : "internal";
      state.retryAt = error.retryAt || 0;
    });
  }
  await showBadge();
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
    if (link.closing) delete state.links[tabId];
  }
}));

chrome.tabs.onReplaced.addListener((added, removed) => withState((state) => {
  if (!state.links[removed]) return;
  state.links[added] = state.links[removed];
  delete state.links[removed];
}));

chrome.alarms.onAlarm.addListener(() => sync());

chrome.runtime.onStartup.addListener(() => syncSoon());

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === "install") await chrome.runtime.openOptionsPage();
  if (reason === "update") await withState((state) => { state.reopen = true; });
  syncSoon();
});

(async () => {
  await currentSession();
  if (!(await chrome.alarms.get("sync"))) {
    await chrome.alarms.create("sync", { periodInMinutes: 0.5 });
  }
  await showBadge();
})();

// ---- Requests from the popup and the setup page ----

const requests = {
  async connect({ token, passphrase, name }) {
    const stored = await chrome.storage.local.get("account");
    let found = await gist.find(token);
    let key;
    if (found) {
      key = await deriveKey(passphrase, found.salt);
      if (!(await checkProof(key, found.proof))) throw new SyncError("passphrase");
    } else {
      const salt = newSalt();
      key = await deriveKey(passphrase, salt);
      await gist.create(token, salt, await makeProof(key));
      // Settles which gist to use if another computer made one just now.
      found = await gist.find(token);
      if (!found) throw new SyncError("server");
      if (found.salt !== salt) {
        key = await deriveKey(passphrase, found.salt);
        if (!(await checkProof(key, found.proof))) throw new SyncError("passphrase");
      }
    }
    const account = {
      token, key, name, gistId: found.id,
      computerId: stored.account?.computerId || crypto.randomUUID(),
    };
    queue = queue.then(async () => {
      const { state } = await chrome.storage.local.get("state");
      await chrome.storage.local.set({
        account,
        state: { ...freshState(), ...state, etag: null, sent: null, error: null, retryAt: 0 },
      });
    });
    await queue;
    const { readyAt } = await currentSession();
    if (readyAt > Date.now()) await new Promise((done) => setTimeout(done, readyAt - Date.now()));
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

  async disconnect() {
    // Waiting tabs are pages of this extension; make them ordinary ones.
    for (const tab of await chrome.tabs.query({})) {
      const waiting = readWaitingUrl(tab.pendingUrl || tab.url);
      if (waiting) await attempt(chrome.tabs.update(tab.id, { url: waiting.url }));
    }
    queue = queue.then(() => chrome.storage.local.clear());
    await queue;
    await showBadge();
  },

  sync: () => sync(true),

  async mode({ value }) {
    if (!["same", "separate"].includes(value)) throw new SyncError("internal");
    // Join what is there now, not what was there at the last check.
    await sync(true);
    await withState((state) => {
      if (state.mode.value !== value) {
        setMode(state, { value, t: Math.max(Date.now(), state.mode.t + 1) });
      }
    });
    await sync(true);
  },

  async reopen({ id }) {
    await withState(async (state) => {
      const entry = state.shared[id];
      if (!entry?.closed) return;
      const tab = await chrome.tabs.create({ url: entry.url });
      change(entry, {}, Date.now());
      delete entry.closed;
      state.links[tab.id] = {
        id, url: entry.url, seen: entry.url, pinned: false, waiting: true,
      };
      entry.pinned = false;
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
    const { account } = await chrome.storage.local.get("account");
    if (!account || computerId === account.computerId) return;
    await gist.write(account.token, account.gistId, computerId, null);
    await withState((state) => { delete state.others[computerId]; });
    await sync(true);
  },
};

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !Object.hasOwn(requests, message.type)) return;
  requests[message.type](message).then(
    () => respond({}),
    (error) => {
      if (!(error instanceof SyncError)) console.error(error);
      respond({ error: error instanceof SyncError ? error.code : "internal" });
    });
  return true;
});
