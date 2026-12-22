// How often to write. Chrome sends the changes of all extensions within a budget:
// a hundred times, and one more every 100 seconds. Once that is used up, it sends
// and even fetches only every 100 seconds, for as long as changes keep coming. So
// this keeps count, and saves some for what somebody may be waiting for. Every
// write takes all changes along, so the others are seldom as late as they may be.
const MOST = 100;
const REFILL_MS = 100_000;
const SAVED = 60; // for what is urgent
const LAST = 10; // not to be used up by anything

const left = (budget, now) => (budget && budget.at <= now
  ? Math.min(MOST, budget.left + (now - budget.at) / REFILL_MS) : budget?.left ?? MOST);

export const spacing = (budget, urgent, now) => (urgent
  ? left(budget, now) > LAST ? 3_000 : REFILL_MS
  : left(budget, now) > SAVED ? 15_000 : 3 * REFILL_MS);

export const spend = (budget, now) => ({ left: Math.max(0, left(budget, now) - 1), at: now });
