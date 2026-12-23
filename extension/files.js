// Builds and reads the file each computer uploads. Space is limited, so data that
// all computers share is stored only once: each file holds a part of it, and
// together the files hold everything. Plain functions on plain data.
//
// An entry stays in the file of the computer that changed it last. If two files
// contain the same entry, the computer with the lower id keeps it. If no file does,
// because a computer was removed, every computer that knows the entry writes it.
//
// A closed tab is announced until all computers have seen it, and for at least a
// day, because a computer that isn't known yet may have read about the open tab.
// Each file lists in `seen` which versions of the other files it has read.
import { SyncError } from "./errors.js";
import { asText, change, isTime } from "./shared.js";
import { isSyncable } from "./urls.js";

const FORMAT = 3; // increase this if older versions can't read the new files
const MAX_RECENT = 50; // how many of the most recently used tabs to list
const MAX_CLOSED = 1_000;
const ANNOUNCE_MS = 24 * 60 * 60 * 1000;
const LAST_USED_MS = 2 * 60 * 1000;

const own = (object, key) => (object && Object.hasOwn(object, key) ? object[key] : undefined);
const isSame = (a, b) => a?.t === b.t && ((a.closed && b.closed) || asText(a) === asText(b));

// Whether this computer has to write an entry that other files may contain too.
const mustWrite = (held, holders, me) => !holders.length || (held && holders.every((id) => id > me));

// Selects this computer's part of `all`. `held` maps the entries in its last file to
// their `t`.
function part({ all, files, held, me }) {
  const mine = [];
  const theirs = {};
  for (const [id, entry] of Object.entries(all)) {
    const holders = files.filter((file) => isSame(own(file.entries, id), entry)).map((file) => file.id);
    if (mustWrite(own(held, id) === entry.t, holders, me)) mine.push([id, entry]);
    else theirs[id] = holders[0];
  }
  return { mine, theirs };
}

// Whether a closed tab still has to be announced. For each one, `tombstones` stores:
//   t     the `t` of the closed entry
//   at    when this computer's file started announcing it
//   by    the computer whose file last announced it
//   done  all computers know, so it is no longer announced
function needsAnnouncing(tombstones, [id, entry], files, me, at) {
  let tombstone = own(tombstones, id);
  if (tombstone?.t !== entry.t) tombstone = tombstones[id] = { t: entry.t };
  // Another computer still lists it as open.
  if (files.some(({ entries }) => own(entries, id) && !entries[id].closed)) {
    tombstones[id] = { t: entry.t, at: tombstone.at ?? at };
    return true;
  }
  // That computer's file still exists but no longer announces it, so all computers
  // know.
  if (files.some((file) => file.id === tombstone.by)) tombstone.done = true;
  if (tombstone.done) return false;
  delete tombstone.by;
  tombstone.at ??= at;
  tombstone.done = at - tombstone.at >= ANNOUNCE_MS && files.every((file) => file.seen[me] >= tombstone.at);
  return !tombstone.done;
}

// If a computer lists a tab as open although all computers knew it was closed, it
// joined later with the same page open and never heard about the closing. The user
// didn't close that page, so keep it.
function reopenForLateJoiners({ shared, tombstones }, files, now) {
  for (const [id, { t, done }] of Object.entries(tombstones)) {
    const entry = own(shared, id);
    if (!done || !entry?.closed || entry.t !== t) continue;
    const open = files.map(({ entries }) => own(entries, id)).find((other) => other && !other.closed);
    if (!open) continue;
    const { url, title, pinned, win = entry.win } = open;
    change(entry, { url, title, pinned, win }, now);
    delete entry.closed;
  }
}

const closings = (files) => Object.fromEntries(files.map(({ id, entries }) =>
  [id, Object.entries(entries).filter(([, entry]) => entry.closed).map(([key, { t }]) => `${key} ${t}`)]));

// Returns { data, sent }, or null if there is nothing new to write. The caller
// stores `sent` as `state.sent`.
export function compose(state, { computerId: me, name }, now) {
  const before = state.sent || {};
  const at = Math.max(now, (before.at || 0) + 1);
  const everyone = Object.entries(state.others);
  const mirrored = state.mode.value === "mirrored";
  const files = everyone.filter(([, other]) => mirrored && other.mode.t === state.mode.t)
    .map(([id, { sentAt, seen, shared, order }]) => ({ id, sentAt, seen, entries: shared, order }));

  reopenForLateJoiners(state, files, now);
  const shared = part({ all: mirrored ? state.shared : {}, files, held: before.shared, me });
  const tombstones = {};
  for (const [id, tombstone] of Object.entries(state.tombstones)) {
    if (own(state.shared, id)?.closed) tombstones[id] = tombstone;
  }
  for (const [id, by] of Object.entries(shared.theirs)) {
    if (state.shared[id].closed) tombstones[id] = { t: state.shared[id].t, by };
  }
  state.tombstones = tombstones;
  const open = shared.mine.filter(([, entry]) => !entry.closed);
  const closed = shared.mine.filter((item) => item[1].closed && needsAnnouncing(tombstones, item, files, me, at))
    .sort(([, a], [, b]) => b.t - a.t).slice(0, MAX_CLOSED);
  const notes = part({
    all: state.notes, held: before.notes, me,
    files: everyone.map(([id, other]) => ({ id, entries: other.notes })),
  }).mine;
  const { order } = state;
  const ordering = files.filter((file) => file.order.t === order.t && file.order.ids.join() === order.ids.join())
    .map((file) => file.id);

  const byUse = state.tabs.toSorted((a, b) => (b.used || 0) - (a.used || 0));
  const rank = new Map(byUse.map((tab, i) => [tab, byUse.length - i]));
  const windows = [...new Set(state.tabs.map((tab) => tab.win))];
  const data = {
    format: FORMAT, name, mode: state.mode, sentAt: at,
    seen: Object.fromEntries(files.map((file) => [file.id, file.sentAt])),
    tabs: mirrored ? [] : state.tabs.map((tab) =>
      [tab.url, tab.title, rank.get(tab), tab.pinned ? 1 : 0, windows.indexOf(tab.win) + 1]),
    recent: mirrored ? byUse.slice(0, MAX_RECENT).map((tab) => tab.id).filter(Boolean) : [],
    shared: [
      ...open.map(([id, { t, url, title, pinned, win }]) => [id, t, url, title, pinned ? 1 : 0, win]),
      ...closed.map(([id, { t }]) => [id, t]),
    ],
    order: mirrored && order.ids.length && mustWrite(before.order === order.t, ordering, me) ? order : null,
    notes,
  };

  // Titles that change by themselves, such as unread counts, don't trigger an
  // upload. The most recently used tab only does so occasionally.
  const digest = JSON.stringify({
    ...data, sentAt: 0, seen: 0, recent: 0, mode: state.mode.t, order: data.order,
    shared: data.shared.slice(0, open.length).toSorted(([a], [b]) => (a < b ? -1 : 1)),
    notes: notes.map(([id, { t }]) => [id, t]),
    tabs: data.tabs.map(([url, title, , pinned, win]) => [url, pinned, win, Boolean(title)]),
  });
  // Navigation can wait a little when the budget is low. Other changes can't.
  const urgent = JSON.stringify([
    state.mode.t, order.t, name, open.map(([id, { pinned, win }]) => [id, pinned, win]).sort(),
    notes.map(([id, { t }]) => [id, t]), data.tabs.map(([, , , pinned, win]) => [pinned, win]),
  ]);
  const last = byUse[0]?.url;
  const heard = closings(files);
  const announcing = closed.some(([id, { t }]) => own(before.shared, id) !== t);
  const hasNewClosings = Object.entries(heard).some(([id, list]) => {
    const known = new Set(own(before.heard, id));
    return list.some((closing) => !known.has(closing));
  });
  if (digest === before.digest && !announcing && !hasNewClosings &&
      (last === before.last || Math.abs(now - before.at) < LAST_USED_MS)) return null;
  const times = (items) => Object.fromEntries(items.map(([id, { t }]) => [id, t]));
  return {
    data,
    urgent: urgent !== before.urgent || announcing,
    sent: {
      digest, urgent, last, heard, at, shared: times([...open, ...closed]), notes: times(notes),
      order: data.order ? order.t : null,
    },
  };
}

// Converts a file from another computer into its entry in `state.others`.
export function parse(data, now = Date.now()) {
  if (data?.format > FORMAT) throw new SyncError("newer");
  if (data?.format !== FORMAT || !isTime(data.mode?.t, now) || !Number.isFinite(data.sentAt) ||
      !["mirrored", "separate"].includes(data.mode.value) ||
      ![data.tabs, data.recent, data.shared, data.notes].every(Array.isArray)) {
    throw new SyncError("unreadable");
  }
  return {
    name: String(data.name || ""),
    mode: { value: data.mode.value, t: data.mode.t },
    sentAt: data.sentAt,
    seen: Object(data.seen),
    tabs: data.tabs.filter(([url]) => isSyncable(url)).map(([url, title, used, pinned, win]) =>
      ({ url, title: String(title || ""), pinned: Boolean(pinned), used: Number(used) || 0, win: Number(win) || 0 })),
    recent: data.recent,
    shared: Object.fromEntries(data.shared.filter(([, , url]) => url === undefined || isSyncable(url)).map(([id, t, url, title, pinned, win]) => [id, url === undefined
      ? { url: "", title: "", pinned: false, t, closed: true }
      : { url, title: String(title || ""), pinned: Boolean(pinned), t,
        ...(win && typeof win === "string" ? { win } : {}) }])),
    order: Array.isArray(data.order?.ids) && isTime(data.order.t, now)
      ? { ids: data.order.ids, t: data.order.t } : { ids: [], t: 0 },
    notes: Object.fromEntries(data.notes),
  };
}

// In Mirrored mode, files don't list their computer's tabs. Fills them in from the
// shared set, most recently used first.
export function fillIn(state) {
  for (const other of Object.values(state.others)) {
    if (other.mode.value !== "mirrored") continue;
    const known = other.mode.t === state.mode.t;
    if (!known && other.tabs.length) continue; // already filled in while the modes matched
    const entries = known ? state.shared : Object.assign({}, ...Object.values(state.others)
      .filter(({ mode }) => mode.t === other.mode.t).map(({ shared }) => shared));
    const ids = new Set([...other.recent.filter((id) => own(entries, id)), ...Object.keys(entries)]);
    other.tabs = [...ids].map((id) => entries[id]).filter((entry) => !entry.closed && isSyncable(entry.url))
      .map(({ url, title, pinned, win }, i, { length }) => ({ url, title, pinned, win, used: length - i }));
  }
}
