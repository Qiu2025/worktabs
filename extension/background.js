// The service worker: decides when to sync, and answers the popup and the setup page.
import { windowOf } from "./closed.js";
import * as cloud from "./cloud.js";
import { decrypt, deriveKey, encrypt, makeProof, newSalt, padding } from "./crypto.js";
import { findJoinKey, makeJoinKey, makeReply, openJoinKey } from "./approval.js";
import { SyncError } from "./errors.js";
import { compose, parse } from "./files.js";
import { cancelJoining, connectWith, continueJoining, sendJoinRequest, unlock, updateRequests, whileJoining } from "./joining.js";
import { editNote } from "./notes.js";
import { isRemoved, notify } from "./notices.js";
import { spacing, spend } from "./pace.js";
import { generate } from "./passphrase.js";
import {
  allTabs, attempt, closingTabs, follow, lastKnown, loadWaiting, normalWindows, openWaiting, QUIT_DELAY_MS, reconcile,
  rememberClosedTab, replacedTabs, setMode, viewed,
} from "./reconcile.js";
import { change, close, remember } from "./shared.js";
import { currentSession, inTurn, waitForRestore, withState } from "./state.js";
import { deleteAll, forgetTransfers, resumeTransfers, sweep, transferRequests, trashFile } from "./transfers.js";
import { checkForUpdate, VERSION } from "./update.js";
import { describeTab } from "./urls.js";

const EVENT_DELAY_MS = 1_000; // let redirects and bursts of tabs settle
const SHORT_DELAY_MS = 200; // for events that need no settling
const INCOMING_DELAY_MS = 200; // let changes that arrive together be handled together

// ---- Other computers ----

const fileName = (id) => `computer-${id}`;

// Returns null if the file wasn't encrypted with this key.
async function readFile(key, id, text) {
  const data = await decrypt(key, fileName(id), text).catch(() => null);
  try {
    return data && parse(data);
  } catch (error) {
    throw error instanceof SyncError ? error : new SyncError("unreadable");
  }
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
  if (!(await reconcile(state, syncSoon))) return false;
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

  if (!(await reconcile(state, syncSoon))) return false;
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

// Removes the account and all synced data from this computer. Its tabs stay open.
async function forgetAccount() {
  await loadWaiting();
  await whileJoining(async () => {
    await cancelJoining();
    await forgetTransfers();
    await inTurn(() => chrome.storage.local.clear());
  });
  await loadWaiting(); // tabs that arrived in the meantime
  await showBadge();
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
    await inTurn(async () => {
      const { account } = await chrome.storage.local.get("account");
      if (account) await chrome.storage.local.set({ account: { ...account, name } });
    });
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

  async note({ id, text, done }) {
    const file = await withState(async (state) => {
      const before = state.notes[id]?.file;
      editNote(state.notes, id, { text, done }, Date.now());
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
      await notify(account.key, computerId);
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
