// What a computer writes for the others. There is little room, so what all of
// them share is stored only once: each file holds a part of it, and together
// the files hold everything. Plain functions on plain data.
//
// An entry stays in the file of whoever changed it last. If two files hold the
// same, the computer with the lower id keeps it. If none does, because a
// computer was removed, everyone who knows it writes it.
//
// That a tab was closed is told until all computers have heard it, and for a day
// at least, as one that is not known yet may have read of the open tab. Each
// file says in `seen` which version of the others it knows.
import { SyncError } from "./errors.js";
import { asText, change, isTime } from "./shared.js";
import { isSyncable } from "./urls.js";

const FORMAT = 2; // 1 did not say which window a tab is in
const RECENT = 50; // of so many tabs it is told which were used last
const MOST_CLOSED = 1_000;
const TELL_MS = 24 * 60 * 60 * 1000;
const LAST_USED_MS = 2 * 60 * 1000;

const own = (object, key) => (object && Object.hasOwn(object, key) ? object[key] : undefined);
const alike = (a, b) => a?.t === b.t && ((a.closed && b.closed) || asText(a) === asText(b));

// Whether this computer has to write something others hold too.
const keeps = (held, holders, me) => !holders.length || (held && holders.every((id) => id > me));

// The part of `all` for this computer. `held` maps what its file had to `t`.
function part({ all, files, held, me }) {
  const mine = [];
  const theirs = {};
  for (const [id, entry] of Object.entries(all)) {
    const holders = files.filter((file) => alike(own(file.entries, id), entry)).map((file) => file.id);
    if (keeps(own(held, id) === entry.t, holders, me)) mine.push([id, entry]);
    else theirs[id] = holders[0];
  }
  return { mine, theirs };
}

// Whether that a tab was closed still has to be told. `tombs` keeps for each:
//   t     which closing it is about
//   at    since when this computer's file says so
//   by    whose file said so last
//   done  everyone knows, so it is no longer told
function untold(tombs, [id, entry], files, me, at) {
  let tomb = own(tombs, id);
  if (tomb?.t !== entry.t) tomb = tombs[id] = { t: entry.t };
  // Someone still lists it as open.
  if (files.some(({ entries }) => own(entries, id) && !entries[id].closed)) {
    tombs[id] = { t: entry.t, at: tomb.at ?? at };
    return true;
  }
  // Its file is still there but no longer says so: that computer saw to it.
  if (files.some((file) => file.id === tomb.by)) tomb.done = true;
  if (tomb.done) return false;
  delete tomb.by;
  tomb.at ??= at;
  tomb.done = at - tomb.at >= TELL_MS && files.every((file) => file.seen[me] >= tomb.at);
  return !tomb.done;
}

// Everyone knew that a tab was closed, and yet a computer lists it as open: it
// joined since, with the same page open, and could not hear of it. That page is
// its own, and nobody closed it there.
function keepLateJoiners({ shared, tombs }, files, now) {
  for (const [id, { t, done }] of Object.entries(tombs)) {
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

// Returns { data, sent } if there is something new to write, or else null.
// `sent` is to be kept as `state.sent`.
export function compose(state, { computerId: me, name }, now) {
  const before = state.sent || {};
  const at = Math.max(now, (before.at || 0) + 1);
  const everyone = Object.entries(state.others);
  const same = state.mode.value === "same";
  const files = everyone.filter(([, other]) => same && other.mode.t === state.mode.t)
    .map(([id, { sentAt, seen, shared, order }]) => ({ id, sentAt, seen, entries: shared, order }));

  keepLateJoiners(state, files, now);
  const shared = part({ all: same ? state.shared : {}, files, held: before.shared, me });
  const tombs = {};
  for (const [id, tomb] of Object.entries(state.tombs)) {
    if (own(state.shared, id)?.closed) tombs[id] = tomb;
  }
  for (const [id, by] of Object.entries(shared.theirs)) {
    if (state.shared[id].closed) tombs[id] = { t: state.shared[id].t, by };
  }
  state.tombs = tombs;
  const open = shared.mine.filter(([, entry]) => !entry.closed);
  const closed = shared.mine.filter((item) => item[1].closed && untold(tombs, item, files, me, at))
    .sort(([, a], [, b]) => b.t - a.t).slice(0, MOST_CLOSED);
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
    tabs: same ? [] : state.tabs.map((tab) =>
      [tab.url, tab.title, rank.get(tab), tab.pinned ? 1 : 0, windows.indexOf(tab.win) + 1]),
    recent: same ? byUse.slice(0, RECENT).map((tab) => tab.id).filter(Boolean) : [],
    shared: [
      ...open.map(([id, { t, url, title, pinned, win }]) => [id, t, url, title, pinned ? 1 : 0, win]),
      ...closed.map(([id, { t }]) => [id, t]),
    ],
    order: same && order.ids.length && keeps(before.order === order.t, ordering, me) ? order : null,
    notes,
  };

  // Neither a title that changes by itself, such as an unread count, nor which
  // tab was used last is worth writing at once. The latter is, now and then.
  const digest = JSON.stringify({
    ...data, sentAt: 0, seen: 0, recent: 0, mode: state.mode.t, order: data.order,
    shared: data.shared.slice(0, open.length).toSorted(([a], [b]) => (a < b ? -1 : 1)),
    notes: notes.map(([id, { t }]) => [id, t]),
    tabs: data.tabs.map(([url, title, , pinned, win]) => [url, pinned, win, Boolean(title)]),
  });
  // Going from page to page can wait a little, if need be; the rest cannot.
  const urgent = JSON.stringify([
    state.mode.t, order.t, name, open.map(([id, { pinned, win }]) => [id, pinned, win]).sort(),
    notes.map(([id, { t }]) => [id, t]), data.tabs.map(([, , , pinned, win]) => [pinned, win]),
  ]);
  const last = byUse[0]?.url;
  const heard = closings(files);
  const telling = closed.some(([id, { t }]) => own(before.shared, id) !== t);
  const hearing = Object.entries(heard).some(([id, list]) => {
    const known = new Set(own(before.heard, id));
    return list.some((closing) => !known.has(closing));
  });
  if (digest === before.digest && !telling && !hearing &&
      (last === before.last || Math.abs(now - before.at) < LAST_USED_MS)) return null;
  const times = (items) => Object.fromEntries(items.map(([id, { t }]) => [id, t]));
  return {
    data,
    urgent: urgent !== before.urgent || telling,
    sent: {
      digest, urgent, last, heard, at, shared: times([...open, ...closed]), notes: times(notes),
      order: data.order ? order.t : null,
    },
  };
}

// Turns what another computer wrote into what is kept of it in `state.others`.
export function parse(data, now = Date.now()) {
  if (data?.format > FORMAT) throw new SyncError("newer");
  if (!(data?.format >= 1) || !isTime(data.mode?.t, now) || !Number.isFinite(data.sentAt) ||
      !["same", "separate"].includes(data.mode.value) ||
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

// With the same tabs everywhere, a file does not list the tabs of its computer.
// Fills them in from the shared set, the ones used last there first.
export function fillIn(state) {
  for (const other of Object.values(state.others)) {
    if (other.mode.value !== "same") continue;
    const known = other.mode.t === state.mode.t;
    if (!known && other.tabs.length) continue; // filled in while it was
    const entries = known ? state.shared : Object.assign({}, ...Object.values(state.others)
      .filter(({ mode }) => mode.t === other.mode.t).map(({ shared }) => shared));
    const ids = new Set([...other.recent.filter((id) => own(entries, id)), ...Object.keys(entries)]);
    other.tabs = [...ids].map((id) => entries[id]).filter((entry) => !entry.closed && isSyncable(entry.url))
      .map(({ url, title, pinned, win }, i, { length }) => ({ url, title, pinned, win, used: length - i }));
  }
}
