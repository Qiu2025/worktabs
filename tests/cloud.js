// A small mock of Chrome sync. As in the real service, a new browser receives the
// existing data, and if two browsers change the same item, the first change wins.
export class Cloud {
  items = {};
  writes = 0;
  down = false;

  // `local` is the browser's current data, and `base` is its data after the last
  // exchange. Only names that match are synced. Returns the new `base` and the
  // changes to apply in the browser.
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
