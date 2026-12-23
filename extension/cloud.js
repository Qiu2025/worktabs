// Stores data in the user's own Chrome sync, which copies it to their other
// computers. Reads and writes are local, and the browser syncs them whenever it is
// online. Each computer only writes its own file.
//
//   index         { salt, proof } as JSON, the same for all computers; empty after
//                 a reset, until a computer is set up again
//   pc-<id>-<n>   part n of a computer's file: "<revision> <count> <text>"
//   removed-<id>  a notice that the computer was removed; kept until it reads it
//   joinKey, request-<id>, reply-<id>  for approving computers; see approval.js
//
// The total limit is 100 KB, and each item can be up to 8 KB including its name.
import { SyncError } from "./errors.js";

const INDEX = "index";
const PART = 8_100;
const ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const FILE = new RegExp(`^pc-(${ID})-(\\d+)$`);
const NOTICE = new RegExp(`^removed-(${ID})$`);
const MESSAGE = new RegExp(`^(?:request|reply)-${ID}$`);
const JOIN_KEY = "joinKey";
const area = chrome.storage.sync;

// Returns { index, files, notices, joinKey, messages }. A file is { rev, text }, where
// text is null if its parts don't match, for example because some haven't arrived
// yet. `messages` holds all request- and reply- items by name.
export async function read() {
  const parts = {};
  const notices = {};
  const messages = {};
  const all = await area.get(null);
  for (const [name, value] of Object.entries(all)) {
    const [, id, n] = name.match(FILE) || [];
    if (id) (parts[id] ??= {})[n] = String(value).split(" ");
    const removed = name.match(NOTICE)?.[1];
    if (removed) notices[removed] = value;
    if (MESSAGE.test(name)) messages[name] = value;
  }
  const files = {};
  for (const [id, found] of Object.entries(parts)) {
    const [rev, count] = found[0] || [];
    const list = Array.from({ length: Math.min(Number(count) || 0, 100) }, (_, n) => found[n]);
    const whole = list.length > 0 && list.every((part) => part?.[0] === rev);
    files[id] = { rev, text: whole ? list.map((part) => part[2]).join("") : null };
  }
  return { index: all[INDEX], files, notices, joinKey: all[JOIN_KEY], messages };
}

const namesOf = async (id) =>
  Object.keys(await area.get(null)).filter((name) => name.match(FILE)?.[1] === id);

async function set(items) {
  try {
    await area.set(items);
  } catch (error) {
    throw /quota_?bytes/i.test(error.message) ? new SyncError("large") : error;
  }
}

export async function write(id, rev, text) {
  const room = PART - `pc-${id}-00${rev} 00 `.length;
  const texts = text.match(new RegExp(`.{1,${room}}`, "g"));
  const items = Object.fromEntries(texts.map((part, n) =>
    [`pc-${id}-${n}`, `${rev} ${texts.length} ${part}`]));
  await set(items);
  // The file is already complete. If this cleanup fails, the next write repeats it.
  await area.remove((await namesOf(id)).filter((name) => !Object.hasOwn(items, name))).catch(console.warn);
}

// A new index is written together with its join key, so that no computer sees one
// without the other.
export const writeIndex = (index, joinKey) => set({ [INDEX]: index, ...(joinKey && { [JOIN_KEY]: joinKey }) });
export const writeJoinKey = (joinKey) => set({ [JOIN_KEY]: joinKey });
export const writeMessage = (name, text) => set({ [name]: text });
export const removeMessages = (names) => area.remove(names);
export const writeNotice = (id, text) => set({ [`removed-${id}`]: text });

// Deletes a computer's file and, with `mark`, its removal notice.
export async function remove(id, mark = false) {
  await area.remove([...await namesOf(id), ...(mark ? [`removed-${id}`] : [])]);
}

export const removeNotices = (ids) => area.remove(ids.map((id) => `removed-${id}`));

// Keeps the removal notices. A lost computer may not have read its notice yet and
// still needs to, even after the others were reset.
async function clearExcept(...kept) {
  await area.remove(Object.keys(await area.get(null)).filter((name) => !kept.includes(name) && !NOTICE.test(name)));
}

export const clear = () => clearExcept();

// The other computers restore a missing index, but not an empty one.
export async function reset() {
  await writeIndex("");
  await clearExcept(INDEX);
}
