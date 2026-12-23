// The rules of Mirrored mode, as plain functions on plain data.
//
// `shared` maps an entry id to { url, title, pinned, win, t, closed? }. Every
// computer knows all entries, and the version with the latest `t` wins. A tab is
// only closed on other computers if its entry says `closed`, never because
// something is missing.
//
// `win` is the name of the tab's window, which is the same on every computer.
// `windows` maps local window ids to these names.
//
// `links` maps a local tab id to the entry it shows:
//   id        the entry's id
//   url       the entry's address when this tab last matched it
//   seen      the address the tab actually shows, which differs after a redirect
//   pinned    like `url`, for the pinned state
//   win       like `url`, for the window
//   fresh     the page hasn't loaded yet, so it may still redirect
//   active    whether the user was looking at this tab
//   changed   when this tab last changed the entry's address
//   incoming  the current address came from another computer
//   closing   when its window was closed, possibly because the browser is quitting
//   missing   the tab was missing once, but no close event has arrived yet
//   keptOpen  closed elsewhere, but the page asked the user before closing

export const KEEP_CLOSED_MS = 30 * 24 * 60 * 60 * 1000;
const ECHO_MS = 60 * 1000;
// How many closed tabs keep their address so that they can be reopened.
export const REOPENABLE = 500;

// The latest change wins, so a time in the far future would always win. Such times
// are rejected, but small differences between clocks are fine. The release date is
// the lower limit, so that a computer whose clock was reset still accepts changes
// from the others.
const RELEASED = Date.UTC(2026, 11);
const TOO_FAR_MS = 10 * 365 * 24 * 60 * 60 * 1000;
export const isTime = (t, now) =>
  Number.isFinite(t) && t >= 0 && t <= Math.max(now, RELEASED) + TOO_FAR_MS;

// Corrects local changes made while the clock was far ahead. The other computers
// would reject them otherwise.
export function fixTimes({ mode, order, shared, notes }, now) {
  for (const item of [mode, order, ...Object.values(shared), ...Object.values(notes)]) {
    if (!isTime(item.t, now)) item.t = now;
  }
}

// If two versions have the same time, all computers must pick the same winner.
// Fields are sorted because chrome.storage doesn't preserve their order.
export const asText = (entry) => JSON.stringify(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : 1)));

const later = (a, b) => {
  if (a.t !== b.t) return a.t > b.t;
  if (a.closed || b.closed) return Boolean(a.closed && !b.closed);
  // Computers that joined independently may name their windows differently, and one
  // name must win for all tabs in a window. Older versions don't store a name.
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

// `links` shows which closed tabs still have to be closed here.
export function merge(shared, copies, now, isSyncable, links = {}) {
  // Entries that are open in any copy, including this computer's own.
  const open = new Set(Object.keys(shared).filter((id) => !shared[id].closed));
  for (const copy of copies) {
    for (const [id, raw] of Object.entries(copy)) {
      const entry = clean(raw, isSyncable, now);
      if (!entry) continue;
      if (!entry.closed) open.add(id);
      const mine = Object.hasOwn(shared, id) ? shared[id] : null;
      if (mine && !later(entry, mine)) continue;
      // Closed tabs arrive without their address, so keep the one stored here.
      shared[id] = entry.url || !mine ? entry : { ...mine, t: entry.t, closed: true };
    }
  }
  for (const { id } of Object.values(links)) open.add(id);
  // Forgetting a closed tab too early would let an old copy bring it back.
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
  const linkTo = (tab, id, fresh = tab.waiting || tab.unloaded) => {
    links[tab.id] = {
      id, url: shared[id].url, seen: tab.url, pinned: tab.pinned, active: tab.active, fresh,
    };
    linked.add(id);
  };
  // Finds the entry this tab showed before a restart, or else one with the same
  // address.
  const find = (tab) => {
    const before = previous.findIndex((old) => old.seen === tab.url && free(old.id));
    if (before >= 0) return previous.splice(before, 1)[0];
    const id = Object.keys(shared).find((id) => shared[id].url === tab.url && free(id));
    return id && { id };
  };
  return { linkTo, find, free };
}

// Matches tabs that the browser restores after a start before their pages can
// redirect. Doesn't change any shared data.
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

// Matches restored tabs whose pages redirected before they could be recognised. If
// the other tabs of a window are back in their old positions, the remaining ones are
// matched by position. `restored` lists the tabs that were open right after the
// browser started.
export function relinkByPosition({ shared, links, previous, tabs, restored }) {
  const { linkTo, free } = linker({ shared, links, previous });
  const windows = new Map(); // old window id -> current window id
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

// What to keep of a link while the browser is closed.
export const remember = ({ id, seen, place }) => ({ id, seen, place });

// Names the local windows. A new window, for example after a restart, takes the name
// that most of its tabs have, or else gets a new one.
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
      // One page in common doesn't make two windows the same.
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
    // Computers may name their windows independently, after an update or when
    // joining at the same time. Each window is named after the lowest id of its
    // entries, so matching windows get the same name. If the tabs of one window are
    // spread over several on another computer, the higher names win, which are those
    // of the separate windows.
    const first = own.map((tab) => links[tab.id]?.id).filter((key) => key && !shared[key].win).sort()
      .find((key) => !taken.has(key));
    windows[id] = first || newId();
    taken.add(windows[id]);
  }
}

// Returns the id of the local window with that name, or null. A browser that has
// just started may show a single empty window, which is then used.
export function windowNamed(win, windows, tabs) {
  const known = Object.keys(windows).find((id) => windows[id] === win);
  if (known) return Number(known);
  const [id, ...more] = new Set(tabs.map((tab) => tab.windowId));
  if (id === undefined || more.length || windows[id] || tabs.some((tab) => tab.url)) return null;
  windows[id] = win;
  return id;
}

// Updates `shared` and `links` from the tabs that are open here. `previous` lists
// the links from before a browser restart, because tab ids change. `joinedAt` is set
// the first time a computer joins a shared set, and `joinId` returns the same short
// id for an address on every computer. `viewed` lists the tabs viewed since the
// last call, and `userActive` says whether the user is active. Returns the ids of
// waiting tabs that are no longer needed because another tab shows the same page.
export function observe({
  shared, links, previous, windows, tabs, now, joinedAt, newId, joinId = (url) => url,
  viewed = new Set(), userActive = true,
}) {
  const redundant = [];
  const present = new Map(tabs.map((tab) => [String(tab.id), tab]));
  for (const [tabId, link] of Object.entries(links)) {
    if (!shared[link.id]) delete links[tabId];
    else if (present.has(tabId)) delete link.missing;
    else if (link.closing) continue;
    else if (link.missing) delete links[tabId];
    else link.missing = true;
  }

  for (const tab of tabs) {
    const link = links[tab.id];
    if (link) link.place = { windowId: tab.windowId, index: tab.index };
    if (!link || tab.loading) continue;
    const entry = shared[link.id];
    if (!tab.url) {
      // The tab now shows a page that isn't synced, so leave it alone.
      if (entry.closed || entry.url !== link.url) delete links[tab.id];
      continue;
    }
    if (tab.unloaded) {
      // Unloaded by the browser. When it reloads, it may redirect to a sign-in page.
      link.fresh = true;
    } else if (link.fresh && !tab.waiting) {
      // Redirects are not shared: a sign-in page here must not replace the page on
      // other computers.
      link.fresh = false;
      link.seen = tab.url;
    } else if (tab.url !== link.seen) {
      // The same applies to pages that navigate by themselves, for example when they
      // sign the user out, and to further steps of signing in on another site.
      const byUser = userActive && (tab.active || link.active || viewed.has(tab.id));
      const away = link.seen !== link.url && host(tab.url) === host(link.seen) &&
        host(tab.url) !== host(link.url);
      // Some pages change their address on every load. If one is open on two
      // computers, they would keep reloading each other. Ignore changes that follow
      // an incoming one too quickly to be the user's.
      const echo = link.incoming && now - link.changed < ECHO_MS && page(tab.url) === page(link.url);
      if (byUser && !away && !echo) {
        change(entry, { url: tab.url, title: tab.title }, now);
        delete entry.closed;
        delete link.keptOpen;
        link.url = tab.url;
        link.changed = now;
        link.incoming = false;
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
    // The same page was still waiting to load when the browser restored it after a
    // crash or the user opened it.
    const twin = Object.keys(links).find((id) =>
      links[id].seen === tab.url && present.get(id)?.waiting && !shared[links[id].id].closed);
    if (twin) {
      const { id } = links[twin];
      delete links[twin];
      linkTo(tab, id);
      // If the user opened it, keep it in this window. If the browser restored the
      // window, all of its tabs belong together.
      if (windows[tab.windowId]) links[tab.id].win = shared[id].win;
      redundant.push(Number(twin));
      continue;
    }
    if (tab.loading) continue;

    // Computers that join at the same time give the same page the same id, so that
    // it doesn't open twice. Its time is that of the shared set, so joining never
    // overrides later changes.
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

// Returns the changes needed to make the local tabs match `shared`.
export function plan({ shared, links }) {
  const actions = { open: [], close: [], navigate: [], pin: [], move: [] };
  const linked = new Set();
  for (const [key, link] of Object.entries(links)) {
    linked.add(link.id);
    if (link.missing || link.closing) continue;
    const tabId = Number(key);
    const entry = shared[link.id];
    if (entry.closed) {
      if (!link.keptOpen) actions.close.push(tabId);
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
