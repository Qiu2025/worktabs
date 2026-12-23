import assert from "node:assert/strict";
import { test } from "node:test";
import "./chrome.js";
import {
  close, isTime, fixTimes, KEEP_CLOSED_MS, merge, observe, plan, relink, relinkByPosition, remember, REOPENABLE, windowNamed,
} from "../extension/shared.js";

const { parse } = await import("../extension/files.js");

const isSyncable = (url) => /^https?:/.test(url);
const EPOCH = 1000;
let clock = 5000;
let ids = 0;

const tab = (id, url, more = {}) =>
  ({ id, url, title: url, pinned: false, loading: false, waiting: false, active: true, ...more });

// One computer. `tabs` are the tabs in its browser.
function computer(tabs = []) {
  const self = { shared: {}, links: {}, windows: {}, previous: [], tabs, joined: false };
  let nextTab = 100;
  self.sync = (...others) => {
    clock += 10;
    const copies = others.map((other) => structuredClone(other.shared ?? other));
    merge(self.shared, copies, clock, isSyncable);
    const redundant = observe({
      ...self, now: clock, joinedAt: self.joined ? 0 : EPOCH, newId: () => `id${ids++}`,
    });
    self.joined = true;
    self.previous = [];
    self.tabs = self.tabs.filter((t) => !redundant.includes(t.id));
    const actions = plan(self);
    for (const { id, entry } of actions.open) {
      const opened = tab(nextTab++, entry.url, { waiting: true, pinned: entry.pinned });
      self.tabs.push(opened);
      self.links[opened.id] = {
        id, url: entry.url, seen: entry.url, pinned: entry.pinned, fresh: true,
      };
    }
    for (const id of actions.close) {
      delete self.links[id];
      self.tabs = self.tabs.filter((t) => t.id !== id);
    }
    for (const { tabId, entry } of actions.navigate) {
      Object.assign(self.tabs.find((t) => t.id === tabId), { url: entry.url, waiting: true });
      Object.assign(self.links[tabId], { url: entry.url, seen: entry.url, fresh: true, incoming: true });
    }
    for (const { tabId, entry } of actions.pin) {
      self.tabs.find((t) => t.id === tabId).pinned = entry.pinned;
      self.links[tabId].pinned = entry.pinned;
    }
    return actions;
  };
  self.userCloses = (url) => {
    const target = self.tabs.find((t) => t.url === url);
    close(self.shared, self.links[target.id].id, ++clock);
    delete self.links[target.id];
    self.tabs = self.tabs.filter((t) => t !== target);
  };
  self.at = (url) => self.tabs.find((t) => t.url === url);
  self.urls = () => self.tabs.map((t) => t.url).sort();
  return self;
}

const A = "https://a.example.com/";
const B = "https://b.example.com/";
const C = "https://c.example.com/";
const D = "https://d.example.com/";

function joined() {
  const one = computer([tab(1, A), tab(2, B)]);
  const two = computer([tab(1, B), tab(2, C)]);
  one.sync();
  two.sync(one);
  one.sync(two);
  return [one, two];
}

test("joining opens the tabs of both computers once", () => {
  const [one, two] = joined();
  assert.deepEqual(one.urls(), [A, B, C]);
  assert.deepEqual(two.urls(), [A, B, C]);
});

test("computers that join at the same time don't duplicate a page", () => {
  const one = computer([tab(1, A), tab(2, A)]);
  const two = computer([tab(1, A)]);
  one.sync();
  two.sync();
  one.sync(two);
  two.sync(one);
  assert.deepEqual(one.urls(), [A, A]);
  assert.deepEqual(two.urls(), [A, A]);
});

test("joining late doesn't undo later navigation", () => {
  const one = computer([tab(1, A)]);
  one.sync();
  one.at(A).url = D;
  one.sync();
  const two = computer([tab(1, A)]);
  two.sync();
  one.sync(two);
  two.sync(one);
  assert.ok(one.urls().includes(D));
  assert.deepEqual(one.urls(), two.urls());
});

test("closing, navigating and pinning reach the other computer", () => {
  const [one, two] = joined();
  one.userCloses(A);
  one.at(B).url = D;
  one.at(C).pinned = true;
  one.sync();
  two.sync(one);
  assert.deepEqual(two.urls(), [C, D]);
  assert.equal(two.at(C).pinned, true);
});

test("missing data and missing tabs never close anything", () => {
  const [one, two] = joined();
  one.sync({});
  one.sync();
  assert.deepEqual(one.urls(), [A, B, C]);
  one.tabs = [];
  one.sync();
  one.sync();
  assert.deepEqual(one.urls(), [A, B, C]);
  assert.deepEqual(two.sync(one).close, []);
});

test("navigating overrides an older close, and closing overrides older navigation", () => {
  const [one, two] = joined();
  one.userCloses(A);
  two.at(A).url = D;
  two.sync();
  one.sync(two);
  two.sync(one);
  assert.deepEqual(one.urls(), [B, C, D]);
  assert.deepEqual(two.urls(), [B, C, D]);

  two.at(D).url = A;
  two.sync();
  one.userCloses(D);
  one.sync(two);
  two.sync(one);
  assert.deepEqual(one.urls(), [B, C]);
  assert.deepEqual(two.urls(), [B, C]);
});

test("a redirect on one computer isn't shared", () => {
  const [one, two] = joined();
  const opened = two.at(A);
  Object.assign(opened, { url: "https://login.example.com/", waiting: false });
  two.sync(one);
  one.sync(two);
  assert.deepEqual(one.urls(), [A, B, C]);
});

test("a page that changes its address on every load doesn't cause a loop", () => {
  const [one, two] = joined();
  const load = (self, url) => {
    // It loads the incoming address and changes it a moment later.
    const shown = self.tabs.find((t) => t.url.startsWith(A));
    shown.waiting = false;
    self.sync();
    shown.url = url;
    self.sync();
  };
  load(one, `${A}?n=1`);
  two.sync(one);
  load(two, `${A}?n=2`);
  one.sync(two);
  assert.ok(one.at(`${A}?n=2`));
  load(one, `${A}?n=3`);
  assert.deepEqual(two.sync(one).navigate, []);
  assert.deepEqual(one.sync(two).navigate, []);
  // Navigating to a different page still counts.
  one.at(`${A}?n=3`).url = `${A}next`;
  one.sync();
  two.sync(one);
  assert.ok(two.at(`${A}next`));
  // So does a change much later.
  load(two, `${A}next?n=4`);
  one.sync(two);
  clock += 61_000;
  load(one, `${A}next?n=5`);
  two.sync(one);
  assert.ok(two.at(`${A}next?n=5`));
});

test("a restart keeps the tabs, whether or not they were restored or redirected", () => {
  const [one, two] = joined();
  Object.assign(two.at(A), { url: D, waiting: false });
  two.sync(one);
  two.previous = Object.values(two.links).map(({ id, seen }) => ({ id, seen }));
  two.links = {};
  two.tabs = [tab(51, D), tab(52, B)]; // C was not restored
  two.sync(one);
  assert.deepEqual(two.urls(), [B, C, D]);
  assert.deepEqual(one.sync(two).open, []);
  assert.deepEqual(one.urls(), [A, B, C]);
});

test("a restored tab that redirected is matched by its position if the others match", () => {
  const known = (tabs, restored = [70, 71, 72]) => {
    const [one] = joined();
    one.tabs = one.tabs.map((t, index) => ({ ...t, windowId: 1, index }));
    one.sync();
    one.previous = Object.values(one.links).map(remember);
    one.links = {};
    one.tabs = tabs.map((url, index) => tab(70 + index, url, { windowId: 2, index }));
    relink(one);
    relinkByPosition({ ...one, restored });
    return one.tabs.map((t) => one.links[t.id] && one.shared[one.links[t.id].id].url);
  };
  assert.deepEqual(known([A, D, C]), [A, B, C]);
  assert.deepEqual(known([A, D, C], [70, 72]), [A, undefined, C]); // opened later
  assert.deepEqual(known([A, D]), [A, undefined]); // not everything was restored
  assert.deepEqual(known([D]), [undefined]); // could also be a new tab
  assert.deepEqual(known([D, A]), [undefined, A]);
});

test("a tab the browser restores late replaces the one waiting for it", () => {
  const [one] = joined();
  one.tabs.push(tab(60, C));
  one.sync();
  assert.deepEqual(one.urls(), [A, B, C]);
  assert.equal(one.at(C).id, 60);
});

test("a tab whose window is closing is neither closed nor reopened yet", () => {
  const [one, two] = joined();
  const { id } = one.at(A);
  one.links[id].closing = clock;
  one.tabs = one.tabs.filter((t) => t.id !== id);
  assert.deepEqual(one.sync().open, []);
  assert.deepEqual(two.sync(one).close, []);
});

test("closed tabs are only forgotten once no old copy has them open", () => {
  const [one, two] = joined();
  const old = structuredClone(two.shared);
  one.userCloses(A);
  clock += KEEP_CLOSED_MS + 1;
  one.sync(old);
  assert.deepEqual(one.urls(), [B, C]);
  two.sync(one);
  one.sync(two);
  two.sync(one);
  assert.deepEqual(one.urls(), [B, C]);
  assert.equal(Object.values(one.shared).filter((e) => e.closed).length, 0);
});

test("addresses that aren't web pages are ignored", () => {
  const one = computer([tab(1, A)]);
  one.sync({ x: { url: "javascript:alert(1)", t: 9e9 }, y: null, z: { url: B, t: "1" } });
  assert.deepEqual(one.urls(), [A]);
});

test("a tab that reloads as a sign-in page doesn't share it", () => {
  const [one, two] = joined();
  one.at(A).unloaded = true;
  one.sync(two);
  Object.assign(one.at(A), { url: "https://login.example.com/", unloaded: false });
  one.sync(two);
  two.sync(one);
  assert.deepEqual(two.urls(), [A, B, C]);
  one.at("https://login.example.com/").url = D;
  one.sync(two);
  two.sync(one);
  assert.deepEqual(two.urls(), [B, C, D]);
});

test("only the latest closed tabs keep their address, but all of them stay closed", () => {
  const [one, two] = joined();
  for (let i = 0; i < REOPENABLE + 50; i++) {
    one.shared[`old${i}`] = { url: `${A}${i}`, title: "", pinned: false, t: clock - 1000 + i, closed: true };
  }
  one.sync();
  two.sync(one);
  one.sync(two);
  for (const { shared } of [one, two]) {
    const closed = Object.values(shared).filter((entry) => entry.closed);
    assert.equal(closed.length, REOPENABLE + 50);
    assert.equal(closed.filter((entry) => entry.url).length, REOPENABLE);
    assert.equal(shared.old0.url, "");
  }
  assert.deepEqual(two.urls(), [A, B, C]);
});

test("data from before windows had names doesn't remove the names and receives them", () => {
  const url = "https://example.com/";
  const named = { url, title: "A", pinned: false, t: 5, win: "w" };
  const { win, ...old } = named;
  for (const [mine, theirs] of [[named, old], [old, named]]) {
    const shared = { a: { ...mine } };
    merge(shared, [{ a: { ...theirs } }], 10, isSyncable);
    assert.deepEqual(shared.a, named);
  }
});

test("a browser that starts empty uses its window for the first incoming one", () => {
  const blank = [{ id: 1, windowId: 7, url: null }];
  const windows = {};
  assert.equal(windowNamed("a", windows, blank), 7);
  assert.equal(windowNamed("a", windows, blank), 7);
  assert.equal(windowNamed("b", windows, blank), null);
  assert.equal(windowNamed("b", {}, [{ id: 1, windowId: 7, url: "https://example.com/" }]), null);
});

const page = (id, windowId, name) => tab(id, `https://example.com/${name}`, { windowId });

test("one page in common doesn't merge two windows when a computer joins", () => {
  const one = computer([page(1, 1, "mail"), page(2, 1, "report"), page(3, 1, "budget")]);
  one.sync();
  const two = computer([page(1, 5, "mail"), page(2, 5, "hotel"), page(3, 5, "train"), page(4, 6, "report"), page(5, 6, "budget")]);
  const actions = two.sync(one);
  const name = Object.values(one.shared)[0].win;
  assert.equal(two.windows[6], name);
  assert.notEqual(two.windows[5], name);
  assert.deepEqual(actions.move.map(({ tabId, entry }) => [tabId, entry.win]), [[1, name]]);
  assert.deepEqual(one.sync(two).move, []);
});

test("windows stay separate when computers that hadn't named them sync", () => {
  for (let run = 0; run < 200; run++) {
    const names = ["a1", "a2", "b1", "b2", "c1", "c2"];
    const keys = names.map(() => Math.random().toString(36).slice(2));
    const make = (windowOf) => {
      const self = computer(names.map((name, i) => page(i + 1, windowOf(name), name)));
      self.joined = true;
      names.forEach((name, i) => {
        const url = `https://example.com/${name}`;
        self.shared[keys[i]] = { url, title: url, pinned: false, t: 5 };
        self.links[i + 1] = { id: keys[i], url, seen: url, pinned: false };
      });
      return self;
    };
    const several = make((name) => name.charCodeAt(0));
    const heap = make(() => 1);
    for (const self of [several, heap]) self.sync();
    several.sync(heap);
    heap.sync(several);
    assert.deepEqual(several.sync(heap).move, []);
    const windows = Object.values(heap.shared).map(({ win }) => win);
    assert.equal(new Set(windows).size, 3);
    assert.deepEqual([windows[0], windows[2], windows[4]], [windows[1], windows[3], windows[5]]);
    assert.deepEqual(Object.values(several.shared).map(({ win }) => win), windows);
  }
});

const YEAR = 366 * 24 * 60 * 60 * 1000;
const NEVER = [1.7e308, 8.64e15, Infinity, -1, NaN, "5", null];

test("fake closed entries don't remove the address of tabs that were really closed", () => {
  const shared = {};
  for (let i = 0; i < 100; i++) shared[`real${i}`] = { url: `${A}${i}`, title: "", pinned: false, t: 5 };
  const closing = (t) => ({ url: "", title: "", pinned: false, t, closed: true });
  const copy = Object.fromEntries([
    ...Object.keys(shared).map((id) => [id, closing(6)]),
    ...Array.from({ length: REOPENABLE }, (_, i) => [`fake${i}`, closing(7)]),
  ]);
  merge(shared, [copy], 10, isSyncable);
  assert.equal(Object.values(shared).filter((entry) => entry.closed && entry.url).length, 100);
});

test("impossible times are rejected, but slightly wrong ones still count", () => {
  const now = Date.now();
  const shared = { a: { url: A, title: "", pinned: false, t: now } };
  for (const t of NEVER) merge(shared, [{ a: { url: B, t }, b: { url: B, t } }], now, isSyncable);
  assert.deepEqual(Object.keys(shared), ["a"]);
  assert.equal(shared.a.url, A);
  merge(shared, [{ a: { url: B, t: now + YEAR } }], now, isSyncable);
  assert.equal(shared.a.url, B);
  // The next change still wins, even at the very limit.
  for (let t = now + 9 * YEAR; isTime(t, now); t += YEAR / 12) assert.ok(isTime(t + 1, now + 1));
  // A computer whose clock was reset still accepts changes from the others.
  assert.ok(isTime(now, 0));
});

test("times from a clock that was far ahead don't block later changes", () => {
  const now = Date.now();
  const entry = { url: A, title: "", pinned: false, t: now + 50 * YEAR, closed: true };
  const kept = { ...entry, t: now - 5 };
  const state = {
    mode: { value: "mirrored", t: 1.7e308 }, order: { ids: ["a"], t: now + 50 * YEAR },
    shared: { a: entry, b: kept }, notes: { n: { text: "x", at: 1, t: 1.7e308 } },
  };
  fixTimes(state, now);
  assert.deepEqual([state.mode.t, state.order.t, state.shared.a.t, state.shared.b.t, state.notes.n.t],
    [now, now, now, now - 5, now]);
  assert.ok(state.shared.a.closed && state.mode.value === "mirrored");
});

test("files are read, and invalid parts are skipped", () => {
  const now = Date.now();
  const file = {
    format: 3, name: "Desktop", mode: { value: "mirrored", t: 5 }, sentAt: 6, seen: {}, tabs: [], recent: ["a"],
    shared: [["a", 5, A, "A", 1, "w"], ["b", 5]], order: { ids: ["a"], t: 5 }, notes: [["n", { text: "x", at: 1, t: 1 }]],
  };
  const read = parse(file, now);
  assert.deepEqual(read.shared.a, { url: A, title: "A", pinned: true, t: 5, win: "w" });
  assert.equal(read.shared.b.closed, true);
  assert.deepEqual(read.order, { ids: ["a"], t: 5 });
  assert.equal(read.notes.n.text, "x");
  assert.deepEqual(parse({ ...file, pad: "xyz" }, now), read);
  assert.throws(() => parse({ ...file, format: 2 }, now), { code: "unreadable" });
  assert.throws(() => parse({ ...file, format: 4 }, now), { code: "newer" });

  assert.deepEqual(Object.keys(parse({ ...file, shared: [...file.shared, ["c", 5, "file:///c"]] }, now).shared), ["a", "b"]);
  for (const t of NEVER) {
    assert.deepEqual(parse({ ...file, order: { ids: ["a"], t } }, now).order, { ids: [], t: 0 });
    // The whole file depends on its mode, so this is reported as an error instead.
    assert.throws(() => parse({ ...file, mode: { value: "mirrored", t } }, now), { code: "unreadable" });
  }
  // If the clock was wrong when a file was written, `sentAt` keeps that time.
  assert.equal(parse({ ...file, sentAt: now + 50 * YEAR }, now).name, "Desktop");
});
