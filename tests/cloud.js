// A small imitation of Chrome sync. Like the real one, a browser new to it takes
// what is there, and what was there first wins over a change made meanwhile.
export class Cloud {
  items = {};
  writes = 0;
  down = false;

  // `local` is what a browser holds and `base` what it held after the last
  // exchange. Only names that match are carried. Returns the new `base` and what
  // has to change in the browser.
  exchange(local, base, match = () => true) {
    const { items } = this;
    if (base || !Object.keys(items).length) {
      for (const name of new Set([...Object.keys(local), ...Object.keys(base || {})])) {
        if (local[name] === base?.[name] || items[name] !== base?.[name]) continue;
        this.writes++;
        if (name in local) items[name] = local[name];
        else delete items[name];
      }
    }
    const next = { ...base };
    const set = {};
    const remove = [];
    for (const name of new Set([...Object.keys(local), ...Object.keys(items), ...Object.keys(next)])) {
      if (base && !match(name)) continue;
      if (name in items) next[name] = items[name];
      else delete next[name];
      if (name in items && local[name] !== items[name]) set[name] = items[name];
      if (!(name in items) && name in local) remove.push(name);
    }
    return { base: next, set, remove };
  }
}
