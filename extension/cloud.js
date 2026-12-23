// Stores data in the user's own Chrome sync, which copies it to their other
// computers. Reads and writes are local, and the browser syncs them whenever it is
// online. Each computer only writes its own file.
//
//   index        { salt, proof } as JSON, the same for all computers; empty after
//                a reset, until a computer is set up again
//   pc-<id>-<n>  part n of a computer's file: "<revision> <count> <text>"
//   gone-<id>    a notice that the computer was removed; kept until it reads it
//   door, ask-<id>, let-<id>  for approving new computers; see door.js
//
// The total limit is 100 KB, and each item can be up to 8 KB including its name.
import { SyncError } from "./errors.js";

const INDEX = "index";
const PART = 8_100;
const ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const FILE = new RegExp(`^pc-(${ID})-(\\d+)$`);
const GONE = new RegExp(`^gone-(${ID})$`);
const LETTER = new RegExp(`^(?:ask|let)-${ID}$`);
const DOOR = "door";
const area = chrome.storage.sync;

// Returns { index, files, gone, door, letters }. A file is { rev, text }, where text
// is null if its parts don't match, for example because some haven't arrived yet.
// `letters` holds all ask- and let- items by name.
export async function read() {
  const parts = {};
  const gone = {};
  const letters = {};
  const all = await area.get(null);
  for (const [name, value] of Object.entries(all)) {
    const [, id, n] = name.match(FILE) || [];
    if (id) (parts[id] ??= {})[n] = String(value).split(" ");
    const removed = name.match(GONE)?.[1];
    if (removed) gone[removed] = value;
    if (LETTER.test(name)) letters[name] = value;
  }
  const files = {};
  for (const [id, found] of Object.entries(parts)) {
    const [rev, count] = found[0] || [];
    const list = Array.from({ length: Math.min(Number(count) || 0, 100) }, (_, n) => found[n]);
    const whole = list.length > 0 && list.every((part) => part?.[0] === rev);
    files[id] = { rev, text: whole ? list.map((part) => part[2]).join("") : null };
  }
  return { index: all[INDEX], files, gone, door: all[DOOR], letters };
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

// A new index is written together with its door, so that no computer sees one
// without the other.
export const writeIndex = (index, door) => set({ [INDEX]: index, ...(door && { [DOOR]: door }) });
export const writeDoor = (door) => set({ [DOOR]: door });
export const writeMessage = (name, text) => set({ [name]: text });
export const removeMessages = (names) => area.remove(names);
export const writeNotice = (id, text) => set({ [`gone-${id}`]: text });

// Deletes a computer's file and, with `mark`, its removal notice.
export async function remove(id, mark = false) {
  await area.remove([...await namesOf(id), ...(mark ? [`gone-${id}`] : [])]);
}

export const removeNotices = (ids) => area.remove(ids.map((id) => `gone-${id}`));

// Keeps the removal notices. A lost computer may not have read its notice yet and
// still needs to, even after the others were reset.
async function clearExcept(...kept) {
  await area.remove(Object.keys(await area.get(null)).filter((name) => !kept.includes(name) && !GONE.test(name)));
}

export const clear = () => clearExcept();

// The other computers restore a missing index, but not an empty one.
export async function reset() {
  await writeIndex("");
  await clearExcept(INDEX);
}
