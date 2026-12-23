// A hidden page that uploads and downloads files one at a time, because the popup
// may be closed and the background may be suspended in the meantime. The background
// keeps the list of jobs and their status; see transfers.js.
import { SyncError } from "./errors.js";
import { newKey } from "./crypto.js";
import { download, upload } from "./drive.js";
import { dropFile, getFile } from "./outbox.js";

const IDLE_MS = 5 * 60 * 1000; // large files may still be saving after the last step

async function ask(type, values) {
  const { value, error } = await chrome.runtime.sendMessage({ type, ...values });
  if (error) throw new SyncError(error);
  return value;
}

const CANCELLED = Symbol("cancelled");

const getToken = (stale) => ask("token", { stale });

function save(blob, name) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
}

async function run({ id, kind, name, file }) {
  // Reports progress, and stops if the job was cancelled.
  const progress = async (done) => {
    if (!(await ask("jobProgress", { id, done }))) throw CANCELLED;
  };
  if (kind === "get") {
    save(await download(getToken, file, progress), name);
    return ask("jobDone", { id });
  }
  const { blob } = await getFile(id) || {};
  if (!blob) throw CANCELLED;
  const key = newKey();
  const sent = await upload(getToken, blob, key, progress);
  await ask("jobDone", { id, file: { id: sent, key, size: blob.size } });
  await dropFile(id);
}

let working = false;
let again = false;
let idle;
async function work() {
  again = working;
  if (working) return;
  working = true;
  clearTimeout(idle);
  try {
    for (let job; (job = await ask("nextJob")) || again;) {
      again = false;
      if (!job) continue;
      await run(job).catch((error) => {
        if (error === CANCELLED) return ask("cancelFile", { id: job.id });
        if (!(error instanceof SyncError)) console.error(error);
        return ask("jobFailed", { id: job.id, error: error instanceof SyncError ? error.code : "internal" });
      });
    }
  } finally {
    // If the background didn't answer, it starts the remaining jobs again later.
    working = false;
    idle = setTimeout(() => window.close(), IDLE_MS);
  }
}

chrome.runtime.onMessage.addListener(({ type }) => {
  if (type === "work") work();
});
work();
