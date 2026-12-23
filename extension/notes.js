// A single list for all computers. `notes` maps an id to { text, file?, done, at,
// t } or, once deleted, { deleted, t }. A note with `file` stands for a file in Google
// Drive: { id, key, size }, see drive.js. As with shared tabs, the latest `t` wins.
import { asText, isTime, KEEP_CLOSED_MS } from "./shared.js";

const MAX_LENGTH = 2_000;

const make = ({ text, file, done, at, t }) => ({
  text: text.slice(0, MAX_LENGTH), ...(file && { file }), done: Boolean(done), at: Math.min(at, t), t,
});

const cleanFile = ({ id, key, size } = {}) =>
  /^[\w-]{5,200}$/.test(id) && /^[A-Za-z0-9+/]{43}=$/.test(key) && Number.isSafeInteger(size) && size >= 0 && { id, key, size };

function clean(note, now) {
  if (!note || !isTime(note.t, now)) return null;
  if (note.deleted) return { deleted: true, t: note.t };
  if (typeof note.text !== "string" || !Number.isFinite(note.at)) return null;
  return make({ ...note, file: cleanFile(note.file || undefined) });
}

export function mergeNotes(notes, copies, now) {
  const kept = new Set(Object.keys(notes).filter((id) => !notes[id].deleted));
  for (const copy of copies) {
    for (const [id, raw] of Object.entries(copy)) {
      const note = clean(raw, now);
      if (!note) continue;
      if (!note.deleted) kept.add(id);
      const mine = Object.hasOwn(notes, id) ? notes[id] : null;
      if (!mine || note.t > mine.t ||
          (note.t === mine.t && asText(note) > asText(mine))) notes[id] = note;
    }
  }
  for (const [id, note] of Object.entries(notes)) {
    if (note.deleted && note.t < now - KEEP_CLOSED_MS && !kept.has(id)) delete notes[id];
  }
}

// Clearing the text deletes the note.
export function editNote(notes, id, { text, file, done }, now) {
  const before = Object.hasOwn(notes, id) && !notes[id].deleted ? notes[id] : null;
  const note = { text: "", done: false, at: now, ...before };
  if (text !== undefined) note.text = String(text).trim();
  if (file !== undefined) note.file = file;
  if (done !== undefined) note.done = Boolean(done);
  note.t = Math.max(now, (notes[id]?.t ?? 0) + 1);
  if (note.text) notes[id] = make(note);
  else if (before) notes[id] = { deleted: true, t: note.t };
}

// Unfinished notes first, newest at the top.
export const listNotes = (notes) => Object.entries(notes).filter(([, note]) => !note.deleted)
  .sort(([, a], [, b]) => a.done - b.done || b.at - a.at);
