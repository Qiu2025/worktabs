// One list for all computers. `notes` maps an id to { text, url?, done, at, t }
// or, once deleted, { gone, t }. With `url` it stands for a page. The latest `t` wins, as for shared tabs.
import { KEEP_CLOSED_MS } from "./shared.js";

const LONGEST = 2_000;

// Always in this order, as equal times are settled by comparing the JSON.
const make = ({ text, url, done, at, t }) => ({
  text: text.slice(0, LONGEST), ...(url && { url }), done: Boolean(done), at, t,
});

function clean(note, isSyncable) {
  if (!note || !Number.isFinite(note.t)) return null;
  if (note.gone) return { gone: true, t: note.t };
  if (typeof note.text !== "string" || !Number.isFinite(note.at)) return null;
  return make({ ...note, url: isSyncable(note.url) && note.url });
}

export function mergeNotes(notes, copies, now, isSyncable) {
  const kept = new Set(Object.keys(notes).filter((id) => !notes[id].gone));
  for (const copy of copies) {
    for (const [id, raw] of Object.entries(copy)) {
      const note = clean(raw, isSyncable);
      if (!note) continue;
      if (!note.gone) kept.add(id);
      const mine = Object.hasOwn(notes, id) ? notes[id] : null;
      if (!mine || note.t > mine.t ||
          (note.t === mine.t && JSON.stringify(note) > JSON.stringify(mine))) notes[id] = note;
    }
  }
  for (const [id, note] of Object.entries(notes)) {
    if (note.gone && note.t < now - KEEP_CLOSED_MS && !kept.has(id)) delete notes[id];
  }
}

// Leaving the text empty deletes the note.
export function editNote(notes, id, { text, url, done }, now) {
  const before = Object.hasOwn(notes, id) && !notes[id].gone ? notes[id] : null;
  const note = { text: "", done: false, at: now, ...before };
  if (text !== undefined) note.text = String(text).trim();
  if (url !== undefined) note.url = url;
  if (done !== undefined) note.done = Boolean(done);
  note.t = Math.max(now, (notes[id]?.t ?? 0) + 1);
  if (note.text) notes[id] = make(note);
  else if (before) notes[id] = { gone: true, t: note.t };
}

// Open ones first, the newest at the top.
export const listNotes = (notes) => Object.entries(notes).filter(([, note]) => !note.gone)
  .sort(([, a], [, b]) => a.done - b.done || b.at - a.at);
