// The order of shared tabs: one list of entry ids for all computers, and the
// latest change wins. It says nothing about windows, so only the order inside
// each window is compared with the list.
//
// A window is a list of { id, pinned } from left to right. Pinned tabs always
// come first in a browser, so they are ordered among themselves.

const parts = (window) => [
  window.filter((tab) => tab.pinned).map((tab) => tab.id),
  window.filter((tab) => !tab.pinned).map((tab) => tab.id),
];

// The list after what the user did here: tabs opened, moved or closed.
export function arrange(ids, windows, isOpen) {
  const list = ids.filter(isOpen);
  for (const part of windows.flatMap(parts)) {
    const known = new Set(list);
    // The places these tabs hold stay theirs; the tabs trade them.
    const inWindow = new Set(part);
    const here = part.filter((id) => known.has(id));
    let next = 0;
    for (let i = 0; i < list.length; i++) {
      if (inWindow.has(list[i])) list[i] = here[next++];
    }
    // A new tab goes next to its neighbour.
    part.forEach((id, i) => {
      if (known.has(id)) return;
      const after = i > 0 ? list.indexOf(part[i - 1]) + 1
        : here.length ? list.indexOf(here[0]) : list.length;
      list.splice(after, 0, id);
    });
  }
  return list;
}

// The ids of the windows in which someone moved a tab between two looks at the same
// tabs. Those that went to another window or were pinned do not count.
export function movedWindows(before, after) {
  const place = ({ id, windowId, pinned }) => `${id} ${windowId} ${pinned}`;
  const inBoth = (some, others) => {
    const known = new Set(others.map(place));
    return some.map(place).filter((one) => known.has(one)).join();
  };
  const inside = (tabs, id) => tabs.filter((tab) => tab.windowId === id).sort((a, b) => a.index - b.index);
  return [...new Set(after.map((tab) => tab.windowId))].filter((id) => {
    const [then, now] = [inside(before, id), inside(after, id)];
    return inBoth(then, now) !== inBoth(now, then);
  });
}

// How a window has to look to match the list.
export function sorted(ids, window) {
  const place = new Map(ids.map((id, i) => [id, i]));
  const at = (id) => place.get(id) ?? Infinity;
  return parts(window).flatMap((part) => part.sort((a, b) => at(a) - at(b) || 0));
}

// The moves, as [item, new index], that put `wanted` in the places its items
// hold in `all`, while the other items keep theirs.
export function moves(all, wanted) {
  const some = new Set(wanted);
  const left = [...wanted];
  const target = all.map((item) => (some.has(item) ? left.shift() : item));
  const current = [...all];
  const result = [];
  target.forEach((item, i) => {
    if (current[i] === item) return;
    current.splice(current.indexOf(item), 1);
    current.splice(i, 0, item);
    result.push([item, i]);
  });
  return result;
}
