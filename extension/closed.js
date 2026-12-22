// With separate tabs, what was closed on this computer is kept here, on its disk
// only. That includes the windows that did not come back after a shutdown, however
// long ago it was noticed: they stay until they are opened again or too old.
import { KEEP_CLOSED_MS } from "./shared.js";

const MOST = 2_000;

// Closed tabs with the same time and window are one window, or part of it.
export const windowOf = (session, windowId) => `${session} ${windowId}`;

// `before` are the tabs of the last time and `tabs` those of now. After a restart
// they have new ids, so only the address tells. Returns the new list, in which each
// address is once and nothing that is open, and whether a restart lost something.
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
    closed: Object.fromEntries([...added, ...kept.sort(([, a], [, b]) => b.t - a.t)].slice(0, MOST)),
    lost: restarted && added.length > 0,
  };
}
