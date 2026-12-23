// A single list for all computers. `notes` maps an id to { text, url?, file?, done,
// at, t } or, once deleted, { deleted, t }. A note with `url` stands for a page, and
// one with `file` for a file in Google Drive: { id, key, size }, see drive.js. As
// with shared tabs, the latest `t` wins.
import { asText, isTime, KEEP_CLOSED_MS } from "./shared.js";

const MAX_LENGTH = 2_000;

const make = ({ text, url, file, done, at, t }) => ({
  text: text.slice(0, MAX_LENGTH), ...(url && { url }), ...(file && { file }), done: Boolean(done), at: Math.min(at, t), t,
});

const cleanFile = ({ id, key, size } = {}) =>
  /^[\w-]{5,200}$/.test(id) && /^[A-Za-z0-9+/]{43}=$/.test(key) && Number.isSafeInteger(size) && size >= 0 && { id, key, size };

function clean(note, isSyncable, now) {
  if (!note || !isTime(note.t, now)) return null;
  if (note.deleted) return { deleted: true, t: note.t };
  if (typeof note.text !== "string" || !Number.isFinite(note.at)) return null;
  return make({ ...note, url: isSyncable(note.url) && note.url, file: cleanFile(note.file || undefined) });
}

export function mergeNotes(notes, copies, now, isSyncable) {
  const kept = new Set(Object.keys(notes).filter((id) => !notes[id].deleted));
  for (const copy of copies) {
    for (const [id, raw] of Object.entries(copy)) {
      const note = clean(raw, isSyncable, now);
      if (!note) continue;
      if (!note.deleted) kept.add(id);
      const mine = Object.hasOwn(notes, id) ? notes[id] : null;
      // Older versions drop fields they don't know, so restore the file.
      const file = note.file || mine?.file;
      if (file && !note.deleted) note.file = file;
      if (mine && file && !mine.deleted) mine.file = file;
      if (!mine || note.t > mine.t ||
          (note.t === mine.t && asText(note) > asText(mine))) notes[id] = note;
    }
  }
  for (const [id, note] of Object.entries(notes)) {
    if (note.deleted && note.t < now - KEEP_CLOSED_MS && !kept.has(id)) delete notes[id];
  }
}

// Clearing the text deletes the note.
export function editNote(notes, id, { text, url, file, done }, now) {
  const before = Object.hasOwn(notes, id) && !notes[id].deleted ? notes[id] : null;
  const note = { text: "", done: false, at: now, ...before };
  if (text !== undefined) note.text = String(text).trim();
  if (url !== undefined) note.url = url;
  if (file !== undefined) note.file = file;
  if (done !== undefined) note.done = Boolean(done);
  note.t = Math.max(now, (notes[id]?.t ?? 0) + 1);
  if (note.text) notes[id] = make(note);
  else if (before) notes[id] = { deleted: true, t: note.t };
}

// Unfinished notes first, newest at the top.
export const listNotes = (notes) => Object.entries(notes).filter(([, note]) => !note.deleted)
  .sort(([, a], [, b]) => a.done - b.done || b.at - a.at);
