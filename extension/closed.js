// In Separate mode, tabs closed on this computer are kept here and stored only on
// its disk. This includes windows that didn't come back after a shutdown. They stay
// until they are reopened or expire.
import { KEEP_CLOSED_MS } from "./shared.js";

export const MAX_CLOSED = 2_000;

// Closed tabs with the same time and window were closed together.
export const windowOf = (session, windowId) => `${session} ${windowId}`;

// `before` lists the tabs from the last sync and `tabs` the current ones. Tab ids
// change after a restart, so then only the address can be compared. Returns the new
// list, which has each address once and leaves out open tabs, and whether anything
// was added.
export function keepClosed(closed, { before, tabs, session, restarted, now, newId }) {
  const open = new Set(tabs.map(({ url }) => url));
  const ids = new Set(tabs.map(({ id }) => id));
  const gone = new Map(before.filter(({ url, tab }) => !open.has(url) && (restarted || !ids.has(tab)))
    .map((tab) => [tab.url, tab]));
  const kept = Object.entries(closed)
    .filter(([, { url, t }]) => !open.has(url) && !gone.has(url) && Math.abs(now - t) < KEEP_CLOSED_MS);
  const added = [...gone.values()].map(({ url, title, pinned, used, win }) => [newId(), {
    url, title, pinned, used, closed: true, t: now, win: windowOf(restarted ? `before ${now}` : session, win),
  }]);
  return {
    closed: Object.fromEntries([...added, ...kept.sort(([, a], [, b]) => b.t - a.t)].slice(0, MAX_CLOSED)),
    lost: added.length > 0,
  };
}
