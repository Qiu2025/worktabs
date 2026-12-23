// The background's part in sending files: what there is to do, and access to
// Google Drive. The files themselves pass through transfer.js.
//
// A job is { id, kind, name, size, file?, state, done, error?, t }:
//   id     of the note it belongs to, or will
//   kind   "send" or "get"
//   state  "waiting", "active", "failed" or "done"
import { SyncError } from "./errors.js";
import { listAges, remove } from "./drive.js";
import { dropFile, dropFiles, listFiles } from "./outbox.js";

export const KEEP_FILES_MS = 7 * 24 * 60 * 60 * 1000;
const SWEEP_MS = 24 * 60 * 60 * 1000;
const SHOW_DONE_MS = 10_000;
const UNDO_MS = 5 * 60 * 1000; // more than the popup gives

// Changes the list of jobs, one change after the other.
let queue = Promise.resolve();
function withJobs(change) {
  const result = queue.then(async () => {
    let { jobs } = await chrome.storage.session.get("jobs");
    const before = JSON.stringify(jobs);
    // After a start of the browser: what has not been sent yet.
    jobs ??= (await listFiles()).map(({ id, name, blob, at }) =>
      ({ id, kind: "send", name, size: blob.size, state: "waiting", done: 0, t: at }));
    const value = await change(jobs);
    if (JSON.stringify(jobs) !== before) await chrome.storage.session.set({ jobs });
    return value;
  });
  queue = result.catch(() => {});
  return result;
}

const change = (id, values) => withJobs((jobs) => {
  const job = jobs.find((one) => one.id === id);
  if (job) Object.assign(job, values, { t: Date.now() });
  return Boolean(job);
});

const drop = (id) => withJobs((jobs) => {
  const at = jobs.findIndex((job) => job.id === id);
  if (at >= 0) jobs.splice(at, 1);
});

const mayUse = () => chrome.permissions.contains({ permissions: ["identity", "offscreen"] });

export async function getToken(stale) {
  if (!(await mayUse())) throw new SyncError("driveAuth");
  if (stale) await chrome.identity.removeCachedAuthToken({ token: stale });
  const { token } = await chrome.identity.getAuthToken({ interactive: false }).catch(() => ({}));
  if (!token) throw new SyncError("driveAuth");
  return token;
}

const isWorking = async () =>
  (await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length > 0;

let starting = Promise.resolve();
const start = () => (starting = starting.then(async () => {
  if (await isWorking()) return chrome.runtime.sendMessage({ type: "work" });
  // Whoever was at it is gone.
  const left = await withJobs((jobs) => {
    for (const job of jobs) if (job.state === "active") job.state = "waiting";
    return jobs.some((job) => job.state === "waiting");
  });
  if (!left) return;
  await chrome.offscreen.createDocument({
    url: "transfer.html", reasons: ["BLOBS"], justification: "Encrypts and transfers files the user chose.",
  });
}).catch(console.warn));

// Goes on with what was interrupted, and sends again what did not get through.
export async function resumeTransfers() {
  if (!(await mayUse())) return;
  await withJobs((jobs) => {
    for (const job of jobs) {
      if (job.error === "driveOffline") Object.assign(job, { state: "waiting", error: undefined });
    }
    const kept = jobs.filter((job) => job.state !== "done" || Math.abs(Date.now() - job.t) < SHOW_DONE_MS);
    jobs.splice(0, jobs.length, ...kept);
  });
  await start();
}

// Remembers that nobody needs a file any more. It may still be brought back.
export async function trashFile(id, unwanted = true) {
  const { trash = {} } = await chrome.storage.local.get("trash");
  if (unwanted) trash[id] = Date.now();
  else delete trash[id];
  await chrome.storage.local.set({ trash });
}

// Deletes files that were removed or are too old, and returns the ids of those.
export async function sweep() {
  const { trash = {}, swept } = await chrome.storage.local.get(["trash", "swept"]);
  if (swept === undefined || !(await mayUse())) return [];
  const now = Date.now();
  const removed = Object.keys(trash).filter((id) => Math.abs(now - trash[id]) > UNDO_MS);
  const isDue = Math.abs(now - swept) > SWEEP_MS;
  if (!removed.length && !isDue) return [];
  const old = isDue ? (await listAges(getToken)).filter(({ age }) => age > KEEP_FILES_MS).map(({ id }) => id) : [];
  for (const id of new Set([...removed, ...old])) await remove(getToken, id);
  const { trash: rest = {} } = await chrome.storage.local.get("trash");
  for (const id of removed) delete rest[id];
  await chrome.storage.local.set({ trash: rest, ...(isDue && { swept: now }) });
  return old;
}

export async function deleteAll() {
  if (!(await mayUse())) return;
  for (const { id } of await listAges(getToken)) await remove(getToken, id);
}

export async function forgetTransfers() {
  await withJobs((jobs) => jobs.splice(0));
  await dropFiles();
}

// `noteOf` finds a note, and `addNote` makes one for a file that was sent.
export const transferRequests = ({ noteOf, addNote }) => ({
  // Asks for access to Google Drive if there is none yet. The popup may be
  // closed by the window for that, so the rest is done here.
  async useDrive({ get }) {
    const { token } = await chrome.identity.getAuthToken({ interactive: true }).catch((error) => {
      console.warn(error);
      return {};
    });
    if (!token) throw new SyncError("driveAuth");
    const { features, swept = 0 } = await chrome.storage.local.get(["features", "swept"]);
    await chrome.storage.local.set({ features: { ...features, files: true }, swept });
    if (get) await this.getFile({ id: get });
  },

  async sendFiles() {
    const files = await listFiles();
    await withJobs((jobs) => {
      for (const { id, name, blob } of files) {
        const job = jobs.find((one) => one.id === id);
        if (job?.state === "failed") Object.assign(job, { state: "waiting", error: undefined, done: 0 });
        if (!job) jobs.push({ id, kind: "send", name, size: blob.size, state: "waiting", done: 0, t: Date.now() });
      }
    });
    await start();
  },

  async getFile({ id }) {
    const note = await noteOf(id);
    if (!note?.file) throw new SyncError("driveGone");
    await withJobs((jobs) => {
      const at = jobs.findIndex((job) => job.id === id);
      if (["waiting", "active"].includes(jobs[at]?.state)) return;
      if (at >= 0) jobs.splice(at, 1);
      const { text: name, file } = note;
      jobs.push({ id, kind: "get", name, size: file.size, file, state: "waiting", done: 0, t: Date.now() });
    });
    await start();
  },

  async cancelFile({ id }) {
    await drop(id);
    await dropFile(id);
  },

  // From transfer.js
  token: ({ stale }) => getToken(stale),
  nextJob: () => withJobs((jobs) => {
    const job = jobs.find(({ state }) => state === "waiting");
    if (job) Object.assign(job, { state: "active", done: 0 });
    return job || null;
  }),
  jobProgress: ({ id, done }) => change(id, { done }),
  async jobDone({ id, file }) {
    if (!file) return void await change(id, { state: "done" });
    const { jobs = [] } = await chrome.storage.session.get("jobs");
    const job = jobs.find((one) => one.id === id);
    if (job) await addNote(id, job.name, file);
    else await trashFile(file.id); // cancelled at the last moment
    await drop(id);
  },
  async jobFailed({ id, error }) {
    await change(id, { state: "failed", error });
  },
});
