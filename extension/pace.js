// Decides how often to write. Chrome gives all extensions a shared budget of 100
// changes, plus one more every 100 seconds. When it runs out, Chrome only syncs
// every 100 seconds for as long as changes keep coming, and that includes downloads.
// So this tracks the budget and reserves part of it for urgent changes. Each write
// includes all pending changes, so the others rarely wait for the full interval.
const MOST = 100;
const REFILL_MS = 100_000;
const SAVED = 60; // reserved for urgent changes
const LAST = 10; // never used up

const left = (budget, now) => (budget && budget.at <= now
  ? Math.min(MOST, budget.left + (now - budget.at) / REFILL_MS) : budget?.left ?? MOST);

export const spacing = (budget, urgent, now) => (urgent
  ? left(budget, now) > LAST ? 3_000 : REFILL_MS
  : left(budget, now) > SAVED ? 15_000 : 3 * REFILL_MS);

export const spend = (budget, now) => ({ left: Math.max(0, left(budget, now) - 1), at: now });
