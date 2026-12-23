// The data stored on this computer and the browser session it belongs to.
import { oneAtATime } from "./queue.js";

export const START_DELAY_MS = 5_000; // let the browser restore its own tabs first

// Kept in chrome.storage.local:
//   account     { key, index, computerId, name, passphrase }
//   state       see below
//   joining     set while this computer waits for approval: { id, name, code, at }
//               and the keys for the request; see approval.js
//   declinedBy  the index of the computers that declined the request, until it
//               is sent again
export const freshState = () => ({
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

// Everything that changes `account` or `state` goes through this.
export const inTurn = oneAtATime();

export const withState = (work) => inTurn(async () => {
  const stored = await chrome.storage.local.get(["account", "state"]);
  if (!stored.account) return null;
  const state = { ...freshState(), ...stored.state };
  const value = await work(state, stored.account);
  await chrome.storage.local.set({ state });
  return value;
});

// Tab ids are only valid until the browser restarts, which also clears session
// storage.
export async function currentSession() {
  let { session } = await chrome.storage.session.get("session");
  if (!session) {
    session = { id: crypto.randomUUID(), readyAt: Date.now() + START_DELAY_MS };
    await chrome.storage.session.set({ session });
  }
  return session;
}

// Waits until the browser has had time to restore its tabs.
export async function waitForRestore() {
  const wait = (await currentSession()).readyAt - Date.now();
  if (wait > 0 && wait <= START_DELAY_MS) await new Promise((done) => setTimeout(done, wait));
}
