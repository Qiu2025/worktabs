// Storage in the user's own Chrome sync, which carries it to their other
// computers. Reading and writing is local; the browser does the rest whenever
// it is online. Each computer writes only its own file.
//
//   index        { salt, proof } as JSON, the same for all; empty after starting
//                over, until a computer is set up anew
//   pc-<id>-<n>  part n of a computer's file: "<revision> <count> <text>"
//   gone-<id>    says that the computer was removed; stays until it has read that
//   door, ask-<id>, let-<id>  for letting a computer in; see door.js
//
// All of it together may take 100 KB, and one item 8 KB with its name.
const INDEX = "index";
const PART = 8_100;
const ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const FILE = new RegExp(`^pc-(${ID})-(\\d+)$`);
const GONE = new RegExp(`^gone-(${ID})$`);
const LETTER = new RegExp(`^(?:ask|let)-${ID}$`);
const DOOR = "door";
const area = chrome.storage.sync;

// `code` names the message the user sees.
export class SyncError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

// Returns { index, files, gone, door, letters }. A file is { rev, text }, with null
// as the text while its parts do not belong together, as when some are still on
// their way. The letters are all of ask- and let-, by their names.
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
  // The file is whole already. What is left over goes the next time at the latest.
  await area.remove((await namesOf(id)).filter((name) => !Object.hasOwn(items, name))).catch(console.warn);
}

// A new index comes with its door, so that nobody sees the one without the other.
export const writeIndex = (index, door) => set({ [INDEX]: index, ...(door && { [DOOR]: door }) });
export const writeDoor = (door) => set({ [DOOR]: door });
export const writeLetter = (name, text) => set({ [name]: text });
export const removeLetters = (names) => area.remove(names);
export const markGone = (id, text) => set({ [`gone-${id}`]: text });

// Deletes a computer's file, and with `mark` the word that it was removed.
export async function remove(id, mark = false) {
  await area.remove([...await namesOf(id), ...(mark ? [`gone-${id}`] : [])]);
}

export const forgetGone = (ids) => area.remove(ids.map((id) => `gone-${id}`));

// All but the word to the computers that were removed. One that was lost may not
// have read it yet, and has to even after the others were set up anew.
async function clearBut(...kept) {
  await area.remove(Object.keys(await area.get(null)).filter((name) => !kept.includes(name) && !GONE.test(name)));
}

export const clear = () => clearBut();

// Unlike a missing index, an empty one is not put back by the other computers.
export async function startOver() {
  await writeIndex("");
  await clearBut(INDEX);
}
