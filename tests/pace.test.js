// Chrome's budget for changes by extensions, as its source has it, against ours.
import assert from "node:assert/strict";
import { test } from "node:test";
import { spacing, spend } from "../extension/pace.js";

function useAllDay(changes) {
  let budget = null;
  let sent = -Infinity;
  let waiting = null; // since when, and whether it is urgent
  let chrome = 100;
  let emptied = false;
  let longest = 0;
  for (let now = 0; now < 10 * 3_600_000; now += 1_000) {
    const change = changes(now / 1_000);
    if (change) waiting = { since: waiting?.since ?? now, urgent: waiting?.urgent || change === "urgent", at: waiting?.at };
    if (change === "urgent") waiting.at ??= now;
    if (now % 100_000 === 0) chrome = Math.min(100, chrome + 1);
    if (!waiting || now - sent < spacing(budget, waiting.urgent, now)) continue;
    if (waiting.at !== undefined) longest = Math.max(longest, now - waiting.at);
    budget = spend(budget, now);
    sent = now;
    waiting = null;
    chrome--;
    emptied ||= chrome <= 0;
  }
  return { emptied, longest };
}

test("a day of browsing never uses up Chrome's budget, and tabs opened or closed go at once", () => {
  const { emptied, longest } = useAllDay((second) =>
    (second % 240 === 0 ? "urgent" : second % 7 === 0 && "page"));
  assert.equal(emptied, false);
  assert.ok(longest <= 3_000, `${longest} ms`);
});

test("even without a pause, Chrome's budget is not used up", () => {
  assert.equal(useAllDay(() => "urgent").emptied, false);
});

test("a clock that was set back does not stop anything", () => {
  assert.equal(spacing({ left: 80, at: 9e12 }, true, 0), 3_000);
  assert.deepEqual(spend({ left: 80, at: 9e12 }, 5), { left: 79, at: 5 });
});
