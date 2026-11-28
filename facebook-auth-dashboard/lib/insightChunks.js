// How a long daily / weekly insights query is cut into date pieces that are read side by side (used by
// pages/api/fb/explore-insights.js), and a small limiter so a very wide query doesn't send every call at once.
//
// The cost of one Meta insights call grows with its rows (days x entities x breakdown values), and a big call is read
// page after page, one page at a time. So the heavier the rows, the shorter the date piece should be: an ad-level read
// is cut into 15-day pieces, a campaign-level one into 28-day pieces, an account-level one hardly at all. The pieces
// are made as even as possible (30 days -> 15 + 15, not 28 + 2) so no one call is the slow one.

const DAY_MS = 86400000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

// Longest date piece per call, by the level the rows are read at.
export const MAX_DAYS_BY_LEVEL = { account: 90, campaign: 28, adset: 21, ad: 15 };
const MIN_DAYS = 7;

/** Inclusive number of days between two YYYY-MM-DD strings. */
export function dayCount(since, until) {
  return Math.round((Date.parse(`${until}T00:00:00Z`) - Date.parse(`${since}T00:00:00Z`)) / DAY_MS) + 1;
}

/**
 * [{ since, until }] pieces, oldest first. `level` is the level the rows are read at, `hasBreakdown` halves the piece length
 * (each day has many more rows), `timeIncrement` is "1" (daily) or "7" (weekly). Weekly buckets are counted from each call's
 * own `since`, so every piece except the last is a whole number of weeks, which keeps the week boundaries where one call
 * would have put them. `maxPieces` caps the number of pieces.
 */
export function planChunks(since, until, { level = "campaign", hasBreakdown = false, timeIncrement = "1", maxPieces = Infinity } = {}) {
  const days = dayCount(since, until);
  let max = MAX_DAYS_BY_LEVEL[level] ?? 28;
  if (hasBreakdown) max = Math.max(MIN_DAYS, Math.floor(max / 2));
  if (days <= max) return [{ since, until }];

  // `maxPieces` keeps a very wide query (many accounts x a long range) from turning into hundreds of calls: it is the share of
  // the whole query's call budget (see CALL_BUDGET) that this account may use.
  const pieces = Math.max(1, Math.min(Math.ceil(days / max), maxPieces));
  if (pieces === 1) return [{ since, until }];
  const sizes = [];
  if (timeIncrement === "7") {
    const week = Math.max(7, Math.floor(days / pieces / 7) * 7); // whole weeks, the last piece takes what is left
    for (let i = 0; i < pieces - 1; i++) sizes.push(week);
    sizes.push(days - week * (pieces - 1));
  } else {
    const base = Math.floor(days / pieces);
    const extra = days % pieces; // the first `extra` pieces get one more day
    for (let i = 0; i < pieces; i++) sizes.push(base + (i < extra ? 1 : 0));
  }
  const out = [];
  let startMs = Date.parse(`${since}T00:00:00Z`);
  for (const size of sizes) {
    out.push({ since: isoDay(startMs), until: isoDay(startMs + (size - 1) * DAY_MS) });
    startMs += size * DAY_MS;
  }
  return out;
}

/**
 * limit(fn) starts fn right away while fewer than `max` are running, otherwise once one finishes; it returns fn's promise.
 * Calls start in the order they were made.
 */
export function createLimiter(max) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= max || queue.length === 0) return;
    active++;
    const { fn, resolve, reject } = queue.shift();
    Promise.resolve()
      .then(fn)
      .then(resolve, reject)
      .finally(() => {
        active--;
        next();
      });
  };
  return (fn) =>
    new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      next();
    });
}

// Meta calls in flight at once for one query (accounts x date pieces), so a year of daily data across ten accounts is read
// sixteen at a time instead of all together.
export const MAX_PARALLEL_CALLS = 16;

// The most calls one query may make in total, shared out between the accounts: four rounds of MAX_PARALLEL_CALLS, which
// keeps the slowest case inside the route's 60 s limit. Fewer accounts means more, shorter pieces each.
export const CALL_BUDGET = 64;
export const maxPiecesPerAccount = (accountCount) => Math.max(1, Math.floor(CALL_BUDGET / Math.max(1, accountCount)));
