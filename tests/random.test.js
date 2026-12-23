// Simulates random use of 2 to 4 computers and checks that no tab is lost or
// duplicated, and that all computers end up in the same state and then stay idle.
// The sync rules are the real ones, but the surrounding parts of background.js
// (the steps of a sync, browser events) are simulated here, so keep them in step.
//
// To look for rare problems:  RUNS=30000 SEED=1 node tests/random.test.js
import assert from "node:assert/strict";
import { test } from "node:test";
import { Cloud } from "./cloud.js";
import "./chrome.js";
import { arrange, moves, sorted } from "../extension/order.js";
import { close, fixTimes, KEEP_CLOSED_MS, merge, observe, plan, relink, remember, windowNamed } from "../extension/shared.js";

const { compose, fillIn, parse } = await import("../extension/files.js");

const RUNS = Number(process.env.RUNS || 1500);
const SEED = Number(process.env.SEED || 1);
const STEPS = 60;

const prng = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};
const isSyncable = (url) => /^https?:/.test(url);
const copy = structuredClone;
// Storage returns fields in a different order than they were written.
function stored(value) {
  if (Array.isArray(value)) return value.map(stored);
  if (!value || typeof value !== "object") return value;
  const result = {};
  for (const key of Object.keys(value).sort()) result[key] = stored(value[key]);
  return result;
}
// Everything except the other computers' data, which is only replaced as a whole.
const but = (change, { others, ...state }) => ({ ...change(state), others });
const EPOCH0 = 1.7e12;

function world(count, skews) {
  let clock = EPOCH0;
  let n = 0;
  let quiet = false;
  const cloud = new Cloud();
  const tabsOf = new Map(); // lineage -> { closed }: one for each tab a user opened
  const opened = { pool: 0 };
  const w0 = { modes: 0 };
  const lineage = (url) => url?.match(/\/(u\d+)/)?.[1];

  const computers = Array.from({ length: count }, (_, i) => {
    const c = {
      i, name: `c${i}`, skew: skews[i], online: true, running: true, readyAt: 0, session: 0, tabs: [],
      state: { mode: { value: "separate", t: 0 }, joined: false, shared: {}, order: { ids: [], t: 0 }, links: {}, windows: {},
        previous: [], session: 0, others: {}, notes: {}, tombstones: {}, tabs: [], sent: null },
      store: {}, base: undefined, late: [], nextTab: 1, nextWindow: 1,
    };
    c.now = () => clock + c.skew;
    c.firstRound = () => { if (c.running) c.reconcile(); };
    c.settled = () => {
      // Tabs opened and lost before the first sync were never known to any computer.
      if (!c.reconcile()) for (const t of c.tabs) if (lineage(t.url) && !c.known?.has(t.url)) tabsOf.get(lineage(t.url)).closed = true;
      c.known = new Set(c.tabs.map((t) => t.url));
    };
    c.tab = (url, more = {}) => {
      const t = { id: c.nextTab++, url, title: url, pinned: false, loading: false,
        waiting: false, active: true, windowId: c.tabs[0]?.windowId ?? c.nextWindow++, ...more };
      c.tabs.push(t);
      return t;
    };
    c.setMode = (mode) => Object.assign(c.state,
      { mode: copy(mode), joined: false, tombstones: {}, shared: {}, order: { ids: [], t: 0 }, links: {}, windows: {}, previous: [] });
    // Picks the most recently opened window, the one before it and so on, or a new
    // one.
    c.window = (k) => [...new Set(c.tabs.map((t) => t.windowId)), c.nextWindow++].at(-1 - (k % 4)) ?? c.tabs[0]?.windowId;

    // reconcile() and apply(). `kill` stops the worker after that many actions.
    c.reconcile = (kill = Infinity) => {
      let saved = but(copy, c.state);
      const { state } = c;
      if (state.session !== c.session) {
        state.previous.push(...Object.values(state.links).map(remember));
        state.links = {};
        state.windows = {};
        state.session = c.session;
      }
      if (!c.tabs.length) return false;
      const view = () => c.tabs.map((t) => ({ ...t, url: isSyncable(t.url) ? t.url : null }));
      if (clock < c.readyAt) {
        if (state.mode.value === "mirrored") relink({ ...state, tabs: view() });
        return false;
      }
      fixTimes(state, c.now());
      for (const other of Object.values(state.others)) {
        if (other.mode.t > state.mode.t) c.setMode(other.mode);
      }
      const list = () => {
        state.tabs = c.tabs.filter((t) => isSyncable(t.url)).map((t) =>
          ({ id: state.links[t.id]?.id, url: t.url, title: t.title, pinned: t.pinned, used: t.id, win: t.windowId }));
        fillIn(state);
      };
      if (state.mode.value !== "mirrored") {
        list();
        return true;
      }
      const { shared, links } = state;
      const now = c.now();
      for (const [tabId, link] of Object.entries(links)) {
        if (link.closing && now - link.closing >= 10_000) {
          close(shared, link.id, now);
          delete links[tabId];
        }
      }
      const joined = Object.values(state.others)
        .filter((o) => o.mode.value === "mirrored" && o.mode.t === state.mode.t);
      merge(shared, joined.map((o) => o.shared), now, isSyncable, links);
      const seen = view();
      const redundant = observe({ shared, links, previous: state.previous, windows: state.windows, tabs: seen, now,
        joinedAt: state.joined || now - state.mode.t > KEEP_CLOSED_MS ? 0 : state.mode.t, newId: () => `id${n++}` });
      state.joined = true;
      state.previous = [];
      const windows = () => {
        const map = new Map();
        for (const t of c.tabs) if (state.links[t.id] && !shared[state.links[t.id].id].closed) {
          if (!map.has(t.windowId)) map.set(t.windowId, []);
          map.get(t.windowId).push({ id: state.links[t.id].id, pinned: t.pinned, tabId: t.id });
        }
        return map;
      };
      const updateOrder = () => {
        const ids = arrange(state.order.ids, [...windows().values()], (id) => shared[id] && !shared[id].closed);
        if (ids.join() !== state.order.ids.join()) state.order = { ids, t: Math.max(now, state.order.t + 1) };
      };
      const latest = joined.map((o) => o.order)
        .reduce((a, b) => (b.t > a.t || (b.t === a.t && b.ids.join() > a.ids.join()) ? b : a), state.order);
      if (latest !== state.order) state.order = copy(latest); else updateOrder();

      const actions = plan(state);
      if (actions.open.length) saved = but(copy, state);
      let left = kill;
      const step = () => left-- > 0;
      const target = (win) => {
        const known = windowNamed(win, state.windows, view());
        if (known === null) state.windows[c.nextWindow] = win;
        return known ?? c.nextWindow++;
      };
      for (const { id, entry } of actions.open) {
        if (!step()) break;
        const t = c.tab(entry.url, { waiting: true, title: entry.title, pinned: entry.pinned, windowId: target(entry.win) });
        state.links[t.id] = { id, url: entry.url, seen: entry.url, pinned: entry.pinned, win: entry.win, fresh: true };
      }
      const gone = [...redundant, ...actions.close];
      if (gone.length && gone.length >= seen.length && !actions.open.length) c.tab("chrome://newtab");
      for (const id of gone) {
        if (!step()) break;
        delete state.links[id];
        c.tabs = c.tabs.filter((t) => t.id !== id);
      }
      for (const { tabId, entry } of actions.navigate) {
        if (!step()) break;
        Object.assign(c.tabs.find((t) => t.id === tabId), { url: entry.url, title: entry.title, waiting: true });
        Object.assign(state.links[tabId], { url: entry.url, seen: entry.url, fresh: true, incoming: true });
      }
      for (const { tabId, entry } of actions.pin) {
        if (!step()) break;
        c.tabs.find((t) => t.id === tabId).pinned = entry.pinned;
        state.links[tabId].pinned = entry.pinned;
      }
      for (const { tabId, entry } of actions.move) {
        if (!step()) break;
        const windowId = target(entry.win);
        const t = c.tabs.find((x) => x.id === tabId);
        c.tabs = [...c.tabs.filter((x) => x !== t), Object.assign(t, { windowId })];
        state.links[tabId].win = entry.win;
      }
      c.tabs.sort((a, b) => b.pinned - a.pinned); // as a browser stores them
      for (const [w, window] of windows()) {
        const wanted = sorted(state.order.ids, window).map((id) => window.find((x) => x.id === id).tabId);
        const mine = c.tabs.filter((t) => t.windowId === w);
        for (const [tabId, index] of moves(mine.map((t) => t.id), wanted)) {
          mine.splice(index, 0, ...mine.splice(mine.findIndex((t) => t.id === tabId), 1));
          if (quiet) c.busy = "moves";
        }
        c.tabs = [...c.tabs.filter((t) => t.windowId !== w), ...mine];
      }
      updateOrder();
      const did = actions.open.length + gone.length + actions.navigate.length + actions.pin.length + actions.move.length;
      if (quiet && did) c.busy = actions;
      if (left < 0) {
        c.state = saved; // nothing was stored
        return false;
      }
      list();
      return true;
    };

    // Chrome sync: transfers all files, or only one.
    c.start = (only) => {
      c.state = but(stored, c.state);
      if (!c.online) return;
      const { base, set, remove } = cloud.exchange(c.store, c.base, only && ((name) => name === only));
      c.base = base;
      Object.assign(c.store, set);
      for (const name of remove) delete c.store[name];
    };
    // runSync(). `lost` stops the worker just before it writes.
    c.finish = (lost = false, kill) => {
      if (!c.reconcile()) return;
      const { state } = c;
      if (state.sent && c.store[c.name] !== state.sent.text) state.sent.digest = null;
      state.others = Object.fromEntries(Object.entries(c.store).filter(([k]) => k !== c.name).map(([k, text]) =>
        [k, state.others[k]?.text === text ? state.others[k] : { ...parse(JSON.parse(text)), text }]));
      if (!c.reconcile(kill)) return;
      const outgoing = compose(c.state, { computerId: c.name, name: c.name }, c.now());
      if (!outgoing) return;
      const text = JSON.stringify(outgoing.data);
      c.state.sent = { ...copy(outgoing.sent), text };
      if (!lost) c.store[c.name] = text;
      if (quiet) c.wrote = outgoing.data;
    };
    c.tab("chrome://newtab");
    return c;
  });

  const pick = (list, k) => list[k % list.length];
  const removed = (c, t, windowClosing) => {
    const link = c.state.links[t.id];
    if (link && c.state.session === c.session) {
      if (windowClosing) link.closing = c.now();
      else {
        close(c.state.shared, link.id, c.now());
        delete c.state.links[t.id];
      }
    }
    c.tabs = c.tabs.filter((x) => x !== t);
  };
  const userClosed = (t) => {
    const lin = lineage(t.url);
    if (lin) tabsOf.get(lin).closed = true;
  };

  const ops = {
    open(c, a, b) {
      if (!c.running) return;
      if (b % 6 === 0) {
        opened.pool++;
        c.tab(`https://pool.example/${a % 2}`, { windowId: c.window(b) });
      } else {
        const lin = `u${n++}`;
        tabsOf.set(lin, {});
        c.tab(`https://x.example/${lin}`, { windowId: c.window(b) });
      }
    },
    close(c, a) {
      if (c.tabs.length < 2) return;
      const t = pick(c.tabs, a);
      userClosed(t);
      removed(c, t, false);
    },
    navigate(c, a) {
      const t = c.tabs.length && pick(c.tabs, a);
      if (!t || t.waiting || (clock < c.readyAt)) return;
      const lin = lineage(t.url);
      if (lin) Object.assign(t, { url: `https://x.example/${lin}/v${n++}`, active: true });
    },
    look(c, a, b) { // loads a waiting tab, which may redirect
      const t = c.tabs.length && pick(c.tabs, a);
      if (!t?.waiting || (clock < c.readyAt)) return;
      t.waiting = false;
      if (b % 3 === 0 && lineage(t.url)) t.url = `https://login.example/${lineage(t.url)}/${c.name}`;
    },
    pin(c, a) { if (c.tabs.length) { const t = pick(c.tabs, a); t.pinned = !t.pinned; } },
    selfMove(c, a) {
      const t = c.tabs.length && pick(c.tabs, a);
      if (t && !t.waiting && clock >= c.readyAt && lineage(t.url)) Object.assign(t, { url: `https://login.example/${lineage(t.url)}/${n++}`, active: false });
    },
    closeWindow(c, a) {
      const windows = [...new Set(c.tabs.map((t) => t.windowId))];
      if (windows.length < 2) return;
      for (const t of c.tabs.filter((x) => x.windowId === pick(windows, a))) {
        userClosed(t);
        removed(c, t, true);
      }
    },
    quit(c, a) {
      if (!c.running) return;
      c.settled(); // changes are noticed within 3 seconds
      c.left = c.tabs;
      if (a % 2) { // orderly: the events arrive; otherwise it is a crash
        for (const t of c.tabs) removed(c, t, true);
        for (const [id, l] of Object.entries(c.state.links)) if (l.closing) {
          c.state.previous.push(remember(l));
          delete c.state.links[id];
        }
      }
      c.tabs = [];
      c.running = false;
      c.readyAt = Infinity;
    },
    launch(c, a) {
      if (c.running) return;
      c.running = true;
      c.session++;
      c.readyAt = clock + 5000;
      c.nextTab += 1000;
      const mirrored = c.state.mode.value === "mirrored";
      // With separate tabs, the browser alone decides what it restores.
      const restore = mirrored ? a % 3 : 1;
      const shift = (c.nextWindow += 10);
      c.nextWindow *= 2;
      const again = (t) => c.tab(t.url, { ...t, id: c.nextTab++, windowId: t.windowId + shift });
      if (restore === 1) {
        c.left.forEach(again);
        c.reconcile();
        if (a % 2 && c.tabs[0] && lineage(c.tabs[0].url)) { // it now redirects
          c.tabs[0].url = `https://login.example/${lineage(c.tabs[0].url)}/${n++}`;
          c.tabs[0].waiting = false;
        }
      } else if (restore === 2) {
        c.late = c.left.filter((t) => !/pool|login/.test(t.url)).map((t) => ({ ...t, windowId: t.windowId + shift }));
      }
      if (!c.tabs.length) c.tab("chrome://newtab");
    },
    late(c) {
      if (!c.running || clock < c.readyAt + 5000) return;
      for (const t of c.late) {
        // Skip tabs that were loaded, closed or moved since, because those count as
        // new.
        if (c.tabs.some((x) => x.url === t.url && x.waiting)) c.tab(t.url, { ...t, id: c.nextTab++ });
      }
      c.late = [];
      c.settled();
    },
    mode(c, a) {
      if (!c.running || clock < c.readyAt) return;
      c.start();
      c.finish();
      const value = a % 3 ? "mirrored" : "separate";
      if (c.state.mode.value !== value) (w0.modes++, c.setMode)({ value, t: Math.max(c.now(), c.state.mode.t + 1) });
      c.start();
      c.finish();
    },
    network(c) { c.online = !c.online; },
    start(c, a) { if (c.running) c.start(a % 4 ? undefined : computers[a % count].name); },
    finish(c, a) { if (c.running) c.finish(a % 7 === 0); },
    sync(c) { if (c.running) { c.start(); c.finish(); c.start(); } },
    // Disconnects or is removed, and then connects again as a new computer.
    leave(c, a) {
      if (!c.running || a % 3 || clock < c.readyAt) return;
      c.finish();
      c.settled();
      delete c.store[c.name];
      c.start();
      c.name = `c${c.i}-${n++}`;
      c.state = { ...c.state, mode: { value: "separate", t: 0 }, joined: false, shared: {}, order: { ids: [], t: 0 },
        links: {}, windows: {}, previous: [], others: {}, tombstones: {}, sent: null };
      for (const t of c.tabs) t.waiting = false;
      w0.modes += 2;
      w0.left = true;
    },
    // Someone deletes all Chrome sync data of the account.
    wipe(c, a) { if (a % 4 === 0) cloud.items = {}; },
    kill(c, a) { if (c.running) { c.start(); c.finish(false, a % 3); } },
    move(c, a, b) {
      if (c.tabs.length) c.tabs.splice(b % c.tabs.length, 0, ...c.tabs.splice(a % c.tabs.length, 1));
    },
    toWindow(c, a, b) {
      if (c.tabs.length) pick(c.tabs, a).windowId = c.window(b);
    },
    wait(c, a) { clock += [500, 3000, 12_000, 60_000][a % 4]; },
    day(c, a) { if (a % 2 === 0) clock += 25 * 3_600_000; },
    month(c, a) {
      if (a % 4) return;
      clock += KEEP_CLOSED_MS + 3_600_000;
      w0.months = true;
    },
  };

  function settle() {
    for (const c of computers) {
      c.online = true;
      if (!c.running) ops.launch(c, 1);
    }
    clock += 60_000;
    for (const c of computers) ops.late(c);
    for (let k = 0; k < 12; k++) for (const c of computers) { clock += 1000; if (k === 6) clock += 121_000; ops.sync(c); }
    quiet = true;
    for (let k = 0; k < 2; k++) for (const c of computers) { clock += 1000; ops.sync(c); }
  }

  function check() {
    for (const c of computers) {
      if (c.busy) return `not quiet: ${c.name} still acts ${JSON.stringify(c.busy)}`;
      if (c.wrote) return `not quiet: ${c.name} still writes ${JSON.stringify(c.wrote)}`;
    }
    const live = (c) => Object.entries(c.state.shared).filter(([, e]) => !e.closed);
    const [first] = computers;
    for (const c of computers) {
      if (c.state.mode.t !== first.state.mode.t) return "modes differ";
      if (c.state.mode.value !== "mirrored") continue;
      const a = JSON.stringify(live(first).sort());
      const b = JSON.stringify(live(c).sort());
      if (a !== b) return `sets differ: ${first.name} ${a} ${c.name} ${b}`;
      const shown = c.tabs.filter((t) => isSyncable(t.url)).length;
      if (shown !== live(c).length) return `${c.name} shows ${shown} of ${live(c).length}`;
      for (const lin of new Set(c.tabs.map((t) => lineage(t.url)).filter(Boolean))) {
        const copies = c.tabs.filter((t) => lineage(t.url) === lin);
        // Choosing the mode again uses the tabs each computer shows at that time.
        // Closed tabs are forgotten after a month, so a computer that was away
        // longer brings them back, next to any that a restarted browser restored.
        if (copies.length > 1 && w0.modes < 2 && !w0.months) return `doubled on ${c.name}: ${copies.map((t) => t.url)}`;
      }
      const pool = c.tabs.filter((t) => t.url.includes("pool")).length;
      // Computers that left and joined again independently bring their own copies.
      if (pool > opened.pool && !w0.left) return `pool pages multiplied: ${pool} of ${opened.pool}`;
      const windowOf = new Map();
      for (const t of c.tabs) {
        const link = c.state.links[t.id];
        if (link && isSyncable(t.url)) {
          const { win } = c.state.shared[link.id];
          if (!win) return `no window: ${c.name} ${t.url}`;
          if ((windowOf.get(win) ?? t.windowId) !== t.windowId) return `a window is spread over two on ${c.name}`;
          if (![...windowOf].every(([w, id]) => (w === win) === (id === t.windowId))) return `two windows are one on ${c.name}`;
          windowOf.set(win, t.windowId);
        }
        const entry = link && c.state.shared[link.id];
        if (entry && isSyncable(t.url) && t.url !== entry.url && !(t.url + entry.url).includes("login")) {
          return `${c.name} shows ${t.url}, the set has ${entry.url}`;
        }
      }
    }
    for (const [lin, { closed }] of tabsOf) {
      const at = computers.filter((c) => c.tabs.some((t) => lineage(t.url) === lin)).length;
      if (!closed && !at) return `lost: ${lin}`;
    }
    return null;
  }
  return { computers, ops, settle, check, tick: () => { clock++; } };
}

function run({ count, skews, script }) {
  const w = world(count, skews);
  try {
    for (const [op, c, a, b] of script) {
      w.tick();
      // The first sync runs within seconds of a start or an interrupted sync.
      if (["navigate", "look", "selfMove"].includes(op)) w.computers[c].firstRound();
      w.ops[op](w.computers[c], a, b);
    }
    w.settle();
    return w.check();
  } catch (error) {
    return `crash: ${error.stack}`;
  }
}

const WEIGHTS = { open: 8, close: 5, navigate: 5, look: 5, pin: 2, selfMove: 3, move: 4, toWindow: 4, closeWindow: 2,
  quit: 3, launch: 5, late: 3, mode: 3, network: 3, start: 6, finish: 8, sync: 12, kill: 2, leave: 1, wipe: 1, wait: 8, day: 1, month: 1 };
const BAG = Object.entries(WEIGHTS).flatMap(([op, w]) => Array(w).fill(op));

function generate(seed) {
  const r = prng(seed);
  const int = (n) => Math.floor(r() * n);
  const count = 2 + int(3);
  const skews = Array.from({ length: count }, () => (int(3) ? 0 : (int(21) - 10) * 60_000));
  const script = [["open", 0, 0, 1], ["open", 1, 0, 1], ["mode", 0, 1, 0]];
  for (let i = 0; i < STEPS; i++) script.push([BAG[int(BAG.length)], int(count), int(1000), int(1000)]);
  return { count, skews, script };
}

function shrink(test) {
  const kind = (r) => r?.split(":")[0].replace(/c\d/, "");
  const want = kind(run(test));
  let { script } = test;
  for (let size = script.length >> 1; size >= 1; size = size === 1 ? 0 : size >> 1) {
    for (let again = true; again;) {
      again = false;
      for (let i = 0; i + size <= script.length;) {
        const next = [...script.slice(0, i), ...script.slice(i + size)];
        if (kind(run({ ...test, script: next })) === want) { script = next; again = true; } else i++;
      }
    }
  }
  const flat = { ...test, script, skews: test.skews.map(() => 0) };
  return kind(run(flat)) === want ? flat : { ...test, script };
}

test(`${RUNS} random runs`, () => {
  for (let seed = SEED; seed < SEED + RUNS; seed++) {
    const wrong = run(generate(seed));
    if (!wrong) continue;
    const small = shrink(generate(seed));
    const steps = small.script.map(([op, c, a, b]) => `  c${c} ${op} ${a} ${b}`).join("\n");
    assert.fail(`seed ${seed}: ${run(small)}\n  ${small.count} computers, skews ${small.skews}\n${steps}`);
  }
});

// All other computers already know that it was closed and no longer announce it.
test("a page closed elsewhere days ago stays open on a computer that joins", () => {
  const w = world(3, [0, 0, 0]);
  const [a, b, late] = w.computers;
  const go = (name, c, ...values) => { w.tick(); w.ops[name](c, ...values); };
  const has = (c) => c.tabs.some((tab) => tab.url === "https://pool.example/0");
  go("open", a, 0, 0);
  go("mode", a, 1);
  for (const c of [b, a, b]) go("sync", c);
  assert.ok(has(b));
  go("close", a, 1);
  for (const c of [a, b, a]) go("sync", c);
  assert.ok(!has(a) && !has(b));
  go("day", a, 0);
  go("open", a, 0, 1); // the next change leaves it out
  for (const c of [a, b, a, b]) go("sync", c);
  assert.ok(!Object.values(a.store).some((text) => text.includes("pool")));
  go("open", late, 0, 0);
  for (const c of [late, a, b, late, a, b, late]) go("sync", c);
  assert.deepEqual([has(a), has(b), has(late)], [true, true, true]);
});

// The last change is then in the future for all computers, so their next changes get
// the same time.
test("computers that reorder tabs at the mirrored time agree, even if another clock is ahead", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const r = prng(seed);
    const int = (n) => Math.floor(r() * n);
    const w = world(3, [5 * 3_600_000, 0, 0]);
    const [a, b, c] = w.computers;
    const go = (name, computer, ...values) => { w.tick(); w.ops[name](computer, ...values); };
    const all = (times) => { for (let i = 0; i < times; i++) for (const computer of w.computers) go("sync", computer); };
    for (let i = 0; i < 4; i++) go("open", a, 0, 1);
    go("mode", a, 1);
    all(4);
    go("move", a, int(4), int(4));
    all(3);
    for (const computer of [b, c]) go("move", computer, int(5), int(5));
    for (const computer of [b, c]) go("finish", computer);
    all(6);
    const [first, ...others] = w.computers.map(({ tabs }) => tabs.map(({ url }) => url).filter(isSyncable).join(" "));
    for (const other of others) assert.equal(other, first, `seed ${seed}`);
  }
});
