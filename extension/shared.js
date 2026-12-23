// The rules of "same tabs everywhere", as plain functions on plain data.
//
// `shared` maps an entry id to { url, title, pinned, win, t, closed? }. Every
// computer knows all of them, and the entry with the latest `t` wins. A tab is
// closed elsewhere only because its entry says `closed`, never because
// something is missing.
//
// `win` names the window the tab is in, the same on every computer. `windows`
// maps the browser's own id of a window here to that name.
//
// `links` maps a browser tab id to the entry it shows:
//   id       the entry
//   url      the entry's address when this tab last agreed with it
//   seen     the address the tab really shows, which differs after a redirect
//   pinned   as `url`, for pinning
//   win      as `url`, for the window
//   fresh    the tab has not shown yet where its page leads
//   active   it was the tab being looked at
//   changed  when this tab last gave the entry a new address
//   arrived  the address it has came from another computer since then
//   closing  when its window was closed; it may be the browser quitting
//   gone     the tab was missing once, with no word yet that it was closed
//   kept     closed elsewhere, but its page asked the user before leaving

export const KEEP_CLOSED_MS = 30 * 24 * 60 * 60 * 1000;
const ECHO_MS = 60 * 1000;
// Of so many closed tabs the address is kept, to open them again.
export const REOPENABLE = 500;

// The latest change wins, so one from the end of time would win for ever. Such a
// time is not taken over, but one a little off is, as clocks are. A clock that
// stands at the beginning of time does not make all others wrong.
const RELEASED = Date.UTC(2026, 11);
const TOO_FAR_MS = 10 * 365 * 24 * 60 * 60 * 1000;
export const isTime = (t, now) =>
  Number.isFinite(t) && t >= 0 && t <= Math.max(now, RELEASED) + TOO_FAR_MS;

// Changes made here while the clock was that far ahead happened by now at least.
// The others would never take them over otherwise.
export function mendTimes({ mode, order, shared, notes }, now) {
  for (const item of [mode, order, ...Object.values(shared), ...Object.values(notes)]) {
    if (!isTime(item.t, now)) item.t = now;
  }
}

// Whether one of two copies with the same time wins must not depend on where it
// is. chrome.storage returns the fields in another order than they were set.
export const asText = (entry) => JSON.stringify(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : 1)));

const later = (a, b) => {
  if (a.t !== b.t) return a.t > b.t;
  if (a.closed || b.closed) return Boolean(a.closed && !b.closed);
  // Computers that joined apart name their windows apart; one name must win for
  // all the tabs in it. An older version gives none.
  if (a.win !== b.win) return (a.win || "") > (b.win || "");
  return asText(a) > asText(b);
};

function clean(entry, isSyncable, now) {
  if (!entry || !isTime(entry.t, now)) return null;
  if (!isSyncable(entry.url) && !(entry.closed && entry.url === "")) return null;
  const { url, title, pinned, win, t, closed } = entry;
  const result = { url, title: String(title || ""), pinned: Boolean(pinned), t };
  if (win && typeof win === "string") result.win = win;
  if (closed) result.closed = true;
  return result;
}

export function change(entry, changes, now) {
  Object.assign(entry, changes, { t: Math.max(now, entry.t + 1) });
}

export function close(shared, id, now) {
  if (shared[id] && !shared[id].closed) change(shared[id], { closed: true }, now);
}

// `links` tells which closed tabs still have to be closed here.
export function merge(shared, copies, now, isSyncable, links = {}) {
  // Open in any copy, this computer's own included.
  const open = new Set(Object.keys(shared).filter((id) => !shared[id].closed));
  for (const copy of copies) {
    for (const [id, raw] of Object.entries(copy)) {
      const entry = clean(raw, isSyncable, now);
      if (!entry) continue;
      if (!entry.closed) open.add(id);
      const mine = Object.hasOwn(shared, id) ? shared[id] : null;
      if (mine && !later(entry, mine)) continue;
      // That a tab was closed comes without its address, which is known here.
      shared[id] = entry.url || !mine ? entry : { ...mine, t: entry.t, closed: true };
    }
  }
  for (const { id } of Object.values(links)) open.add(id);
  // Forgetting a closed tab too early would bring it back from an old copy.
  for (const [id, entry] of Object.entries(shared)) {
    if (entry.closed && entry.t < now - KEEP_CLOSED_MS && !open.has(id)) {
      delete shared[id];
    }
  }
  Object.values(shared).filter((entry) => entry.closed && entry.url).sort((a, b) => b.t - a.t)
    .slice(REOPENABLE).forEach((entry) => Object.assign(entry, { url: "", title: "" }));
}

const host = (url) => new URL(url).host;
const page = (url) => url.replace(/[?#].*/, "");

function linker({ shared, links, previous }) {
  const linked = new Set(Object.values(links).map((link) => link.id));
  const free = (id) => shared[id] && !shared[id].closed && !linked.has(id);
  const linkTo = (tab, id, fresh = tab.waiting || tab.asleep) => {
    links[tab.id] = {
      id, url: shared[id].url, seen: tab.url, pinned: tab.pinned, active: tab.active, fresh,
    };
    linked.add(id);
  };
  // The entry a tab showed before a restart, or else one with its address.
  const find = (tab) => {
    const before = previous.findIndex((old) => old.seen === tab.url && free(old.id));
    if (before >= 0) return previous.splice(before, 1)[0];
    const id = Object.keys(shared).find((id) => shared[id].url === tab.url && free(id));
    return id && { id };
  };
  return { linkTo, find, free };
}

// Recognises the tabs a starting browser brings back, before their pages have
// time to lead elsewhere. Changes nothing that is shared.
export function relink({ shared, links, previous, tabs }) {
  const { linkTo, find } = linker({ shared, links, previous });
  for (const tab of tabs) {
    if (!tab.url) continue;
    const link = links[tab.id];
    if (link) link.seen = tab.url;
    else {
      const found = find(tab);
      if (!found) continue;
      linkTo(tab, found.id, true);
      links[tab.id].old = found.place;
    }
  }
}

// Recognises restored tabs whose page led elsewhere before anyone could look: in
// a window whose other tabs all came back to their old places, so did they.
// `restored` holds the tabs that were there when the browser had just started.
export function relinkByPlace({ shared, links, previous, tabs, restored }) {
  const { linkTo, free } = linker({ shared, links, previous });
  const windows = new Map(); // old window id -> the one it is now
  for (const tab of tabs) {
    const { old } = links[tab.id] || {};
    if (old?.index === tab.index) windows.set(old.windowId, tab.windowId);
  }
  for (const [oldId, windowId] of windows) {
    const missing = previous.filter(({ id, place }) => place?.windowId === oldId && free(id));
    const found = missing.map(({ place }) => tabs.find((tab) =>
      tab.windowId === windowId && tab.index === place.index && tab.url && !tab.waiting &&
      !links[tab.id] && restored.includes(tab.id)));
    if (found.every(Boolean)) missing.forEach(({ id }, i) => linkTo(found[i], id, true));
  }
}

// What to keep of a link while its tab is away with the browser.
export const remember = ({ id, seen, place }) => ({ id, seen, place });

// Names the windows here. One that is new gets the name most of its tabs have,
// such as after a restart, or else a new one.
function nameWindows({ shared, links, tabs, windows, joining, newId }) {
  const inside = Map.groupBy(tabs.filter((tab) => tab.url || links[tab.id]), (tab) => String(tab.windowId));
  const entryOf = (tab) => shared[links[tab.id]?.id];
  for (const id of Object.keys(windows)) {
    if (!inside.get(id)?.some(entryOf)) delete windows[id];
  }
  const votes = [];
  for (const [id, own] of inside) {
    if (windows[id]) continue;
    for (const [win, { length }] of Map.groupBy(own, (tab) => entryOf(tab)?.win)) {
      // One page in common does not make two windows the same.
      if (win && (!joining || length * 2 >= own.length)) votes.push({ id, win, length });
    }
  }
  const taken = new Set(Object.values(windows));
  for (const { id, win } of votes.sort((a, b) => b.length - a.length)) {
    if (windows[id] || taken.has(win)) continue;
    windows[id] = win;
    taken.add(win);
  }
  for (const { win } of Object.values(shared)) taken.add(win);
  for (const [id, own] of inside) {
    if (windows[id] || !own.some(entryOf)) continue;
    // Computers may name their windows apart, after an update or when joining at
    // the same time. Named after the lowest of its entries, windows that are alike
    // get the same name, and where one computer has several windows for what is in
    // one on another, the higher names win, and those are of the several.
    const first = own.map((tab) => links[tab.id]?.id).filter((key) => key && !shared[key].win).sort()
      .find((key) => !taken.has(key));
    windows[id] = first || newId();
    taken.add(windows[id]);
  }
}

// The browser's id of the window with that name, if there is one. A browser
// that has just started shows one empty window; it is taken.
export function windowNamed(win, windows, tabs) {
  const known = Object.keys(windows).find((id) => windows[id] === win);
  if (known) return Number(known);
  const [id, ...more] = new Set(tabs.map((tab) => tab.windowId));
  if (id === undefined || more.length || windows[id] || tabs.some((tab) => tab.url)) return null;
  windows[id] = win;
  return id;
}

// Brings `shared` and `links` up to date with the tabs that are open here.
// `previous` lists the links from before a browser restart, which gives tabs
// new ids. `joinedAt` is set the first time a computer joins a shared set, and
// `joinId` gives the same short id for the same address on every computer.
// `touched` holds the tabs looked at since the last time, and `userHere` says
// whether anyone is at this computer.
// Returns ids of waiting tabs made redundant by another.
export function observe({
  shared, links, previous, windows, tabs, now, joinedAt, newId, joinId = (url) => url,
  touched = new Set(), userHere = true,
}) {
  const redundant = [];
  const present = new Map(tabs.map((tab) => [String(tab.id), tab]));
  for (const [tabId, link] of Object.entries(links)) {
    if (!shared[link.id]) delete links[tabId];
    else if (present.has(tabId)) delete link.gone;
    else if (link.closing) continue;
    else if (link.gone) delete links[tabId];
    else link.gone = true;
  }

  for (const tab of tabs) {
    const link = links[tab.id];
    if (link) link.place = { windowId: tab.windowId, index: tab.index };
    if (!link || tab.loading) continue;
    const entry = shared[link.id];
    if (!tab.url) {
      // A page that is not synced is this computer's own. Leave it alone.
      if (entry.closed || entry.url !== link.url) delete links[tab.id];
      continue;
    }
    if (tab.asleep) {
      // Unloaded by the browser. Waking up may lead to a sign-in page too.
      link.fresh = true;
    } else if (link.fresh && !tab.waiting) {
      // Wherever a redirect led is this computer's own business: a sign-in page
      // here must not replace the page elsewhere.
      link.fresh = false;
      link.seen = tab.url;
    } else if (tab.url !== link.seen) {
      // The same goes for a page that moves by itself, such as one that signs
      // the user out, and for the next step of signing in at another site.
      const byUser = userHere && (tab.active || link.active || touched.has(tab.id));
      const away = link.seen !== link.url && host(tab.url) === host(link.seen) &&
        host(tab.url) !== host(link.url);
      // Some pages add something to their address each time they load. Open on two
      // computers, they would make each other load for ever. Nobody goes back and
      // forth between computers that fast.
      const echo = link.arrived && now - link.changed < ECHO_MS && page(tab.url) === page(link.url);
      if (byUser && !away && !echo) {
        change(entry, { url: tab.url, title: tab.title }, now);
        delete entry.closed;
        delete link.kept;
        link.url = tab.url;
        link.changed = now;
        link.arrived = false;
      }
      link.seen = tab.url;
    } else if (!entry.title && tab.title && link.seen === entry.url) {
      change(entry, { title: tab.title }, now);
    }
    link.active = tab.active;
    if (tab.pinned !== link.pinned) {
      change(entry, { pinned: tab.pinned }, now);
      link.pinned = tab.pinned;
    }
  }

  const { linkTo, find } = linker({ shared, links, previous });
  for (const tab of tabs) {
    if (links[tab.id] || !tab.url) continue;
    const match = find(tab);
    if (match) {
      linkTo(tab, match.id);
      continue;
    }
    // Restored by the browser after a crash, or opened by hand, while the same
    // page was still waiting to load.
    const twin = Object.keys(links).find((id) =>
      links[id].seen === tab.url && present.get(id)?.waiting && !shared[links[id].id].closed);
    if (twin) {
      const { id } = links[twin];
      delete links[twin];
      linkTo(tab, id);
      // By hand, it is wanted here. A window the browser brings back is whole.
      if (windows[tab.windowId]) links[tab.id].win = shared[id].win;
      redundant.push(Number(twin));
      continue;
    }
    if (tab.loading) continue;

    // Computers that join at the same moment give the same page the same id, so
    // it does not open twice. Its time is that of the shared set itself, so
    // joining never undoes a change made since.
    let id = newId();
    if (joinedAt) {
      let n = 0;
      do id = `${n++}:${joinId(tab.url)}`; while (Object.hasOwn(shared, id));
    }
    shared[id] = { url: tab.url, title: tab.title, pinned: tab.pinned, t: joinedAt || now };
    linkTo(tab, id);
  }

  nameWindows({ shared, links, tabs, windows, joining: Boolean(joinedAt), newId });
  for (const tab of tabs) {
    const link = links[tab.id];
    const win = windows[tab.windowId];
    if (!link || !win || shared[link.id].closed) continue;
    shared[link.id].win ||= win;
    link.win ||= win;
    if (link.win !== win) {
      change(shared[link.id], { win }, now);
      link.win = win;
    }
  }
  return redundant;
}

// What has to happen to the tabs here to match `shared`.
export function plan({ shared, links }) {
  const actions = { open: [], close: [], navigate: [], pin: [], move: [] };
  const linked = new Set();
  for (const [key, link] of Object.entries(links)) {
    linked.add(link.id);
    if (link.gone || link.closing) continue;
    const tabId = Number(key);
    const entry = shared[link.id];
    if (entry.closed) {
      if (!link.kept) actions.close.push(tabId);
      continue;
    }
    if (entry.url !== link.url) actions.navigate.push({ tabId, entry });
    if (entry.pinned !== link.pinned) actions.pin.push({ tabId, entry });
    if (entry.win !== link.win) actions.move.push({ tabId, entry });
  }
  for (const [id, entry] of Object.entries(shared)) {
    if (!entry.closed && !linked.has(id)) actions.open.push({ id, entry });
  }
  return actions;
}
