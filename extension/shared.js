// The rules of "same tabs everywhere", as plain functions on plain data.
//
// `shared` maps an entry id to { url, title, pinned, t, closed? }. Every
// computer holds a full copy and the entry with the latest `t` wins. A tab is
// closed elsewhere only because its entry says `closed`, never because
// something is missing.
//
// `links` maps a browser tab id to the entry it shows:
//   id       the entry
//   url      the entry's address when this tab last agreed with it
//   seen     the address the tab really shows, which differs after a redirect
//   pinned   as `url`, for pinning
//   waiting  the tab has not loaded its page yet
//   closing  when its window was closed; it may be the browser quitting
//   gone     the tab was missing once, with no word yet that it was closed

export const KEEP_CLOSED_MS = 30 * 24 * 60 * 60 * 1000;

const later = (a, b) =>
  a.t !== b.t ? a.t > b.t : JSON.stringify(a) > JSON.stringify(b);

function clean(entry, isSyncable) {
  if (!entry || !isSyncable(entry.url) || !Number.isFinite(entry.t)) return null;
  const { url, title, pinned, t, closed } = entry;
  const result = { url, title: String(title || ""), pinned: Boolean(pinned), t };
  if (closed) result.closed = true;
  return result;
}

export function change(entry, changes, now) {
  Object.assign(entry, changes, { t: Math.max(now, entry.t + 1) });
}

export function close(shared, id, now) {
  if (shared[id] && !shared[id].closed) change(shared[id], { closed: true }, now);
}

export function merge(shared, copies, now, isSyncable) {
  // Open in any copy, this computer's own included.
  const open = new Set(Object.keys(shared).filter((id) => !shared[id].closed));
  for (const copy of copies) {
    for (const [id, raw] of Object.entries(copy)) {
      const entry = clean(raw, isSyncable);
      if (!entry) continue;
      if (!entry.closed) open.add(id);
      if (!Object.hasOwn(shared, id) || later(entry, shared[id])) shared[id] = entry;
    }
  }
  // Forgetting a closed tab too early would bring it back from an old copy.
  for (const [id, entry] of Object.entries(shared)) {
    if (entry.closed && entry.t < now - KEEP_CLOSED_MS && !open.has(id)) {
      delete shared[id];
    }
  }
}

// Brings `shared` and `links` up to date with the tabs that are open here.
// `previous` lists the links from before a browser restart, which gives tabs
// new ids. `joinedAt` is set the first time a computer joins a shared set.
// Returns ids of waiting tabs made redundant by a real one.
export function observe({ shared, links, previous, tabs, now, joinedAt, newId }) {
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
    if (!link || !tab.url || tab.loading) continue;
    const entry = shared[link.id];
    if (link.waiting && !tab.waiting) {
      // It has just loaded. Wherever a redirect led is this computer's own
      // business: a sign-in page here must not replace the page elsewhere.
      link.waiting = false;
      link.seen = tab.url;
    } else if (tab.url !== link.seen) {
      change(entry, { url: tab.url, title: tab.title }, now);
      delete entry.closed;
      link.url = link.seen = tab.url;
    } else if (!entry.title && tab.title && link.seen === entry.url) {
      change(entry, { title: tab.title }, now);
    }
    if (tab.pinned !== link.pinned) {
      change(entry, { pinned: tab.pinned }, now);
      link.pinned = tab.pinned;
    }
  }

  const linked = new Set(Object.values(links).map((link) => link.id));
  const free = (id) => shared[id] && !shared[id].closed && !linked.has(id);
  for (const tab of tabs) {
    if (links[tab.id] || !tab.url) continue;
    const linkTo = (id) => {
      const entry = shared[id];
      links[tab.id] = {
        id, url: entry.url, seen: tab.url, pinned: tab.pinned, waiting: tab.waiting,
      };
      linked.add(id);
    };

    const before = previous.findIndex((old) => old.seen === tab.url && free(old.id));
    if (before >= 0) {
      linkTo(previous.splice(before, 1)[0].id);
      continue;
    }
    const match = Object.keys(shared).find((id) => shared[id].url === tab.url && free(id));
    if (match) {
      linkTo(match);
      continue;
    }
    // Restored by the browser after a crash, or opened by hand, while the same
    // page was still waiting to load.
    const twin = !tab.waiting && Object.keys(links).find(
      (id) => links[id].waiting && links[id].seen === tab.url && present.has(id));
    if (twin) {
      const { id } = links[twin];
      delete links[twin];
      linkTo(id);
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
      do id = `${n++}:${tab.url}`; while (Object.hasOwn(shared, id));
    }
    shared[id] = { url: tab.url, title: tab.title, pinned: tab.pinned, t: joinedAt || now };
    linkTo(id);
  }
  return redundant;
}

// What has to happen to the tabs here to match `shared`.
export function plan({ shared, links }) {
  const actions = { open: [], close: [], navigate: [], pin: [] };
  const linked = new Set();
  for (const [key, link] of Object.entries(links)) {
    linked.add(link.id);
    if (link.gone || link.closing) continue;
    const tabId = Number(key);
    const entry = shared[link.id];
    if (entry.closed) {
      actions.close.push(tabId);
      continue;
    }
    if (entry.url !== link.url) actions.navigate.push({ tabId, entry });
    if (entry.pinned !== link.pinned) actions.pin.push({ tabId, entry });
  }
  for (const [id, entry] of Object.entries(shared)) {
    if (!entry.closed && !linked.has(id)) actions.open.push({ id, entry });
  }
  return actions;
}
