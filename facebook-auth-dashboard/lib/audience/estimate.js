// Audience size estimates from the sketches built in audience-builder/ (see its README and export.py for the file format).
//
// A sketch keeps the K smallest hashes of a group's person keys plus theta, the (K+1)th smallest hash (none when the group holds
// every person). Because every sketch uses the same hash, a group's members below the smallest theta of the sketches involved are
// a uniform sample of every group, so any "any of / all of / not" combination can be counted on that sample and scaled by 1/theta.
//
// Where the data allows it the answer is exact instead: no category -> the exact table of filter combinations (cells), one category
// -> the exact table of category x filter combinations (cube). Only several categories at once need the sketches.

const TWO64 = 1n << 64n;
const FILTERS = ["gender", "high_value_shopper", "prepaid_affinity", "frequent_shoppers", "rto_risk"];
// the order of the filter columns in cells.json / cube.json rows (after lvl, cat for the cube)
const CELL_ORDER = ["gender", "high_value_shopper", "prepaid_affinity", "rto_risk", "frequent_shoppers"];
const CUBE_ORDER = ["gender", "high_value_shopper", "prepaid_affinity", "rto_risk", "frequent_shoppers"];

/** {n, theta, hashes(base64)} -> {n, theta(BigInt), hashes(BigUint64Array), set(Set<bigint>)} */
export function decodeSketch(s) {
  const bytes = Uint8Array.from(Buffer.from(String(s.hashes || ""), "base64"));
  const hashes = new BigUint64Array(bytes.buffer, 0, Math.floor(bytes.byteLength / 8));
  return { n: Number(s.n), theta: s.theta == null ? TWO64 : BigInt(s.theta), hashes, set: new Set(hashes) };
}

/** Builds a sketch from raw unsigned 64-bit hashes (tests, and anything that does not come from BigQuery). */
export function sketchOf(hashList, k) {
  const sorted = [...new Set(hashList)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const n = sorted.length;
  const kept = n > k ? sorted.slice(0, k) : sorted;
  const hashes = BigUint64Array.from(kept);
  return { n, theta: n > k ? sorted[k] : TWO64, hashes, set: new Set(hashes) };
}

// An expression is {op:"leaf", sketch} | {op:"and"|"or", of:[...]} | {op:"not", of:expr}
export const leaf = (sketch) => ({ op: "leaf", sketch });
export const and = (...of) => ({ op: "and", of });
export const or = (...of) => ({ op: "or", of });
export const not = (of) => ({ op: "not", of });

function leaves(expr, out = []) {
  if (expr.op === "leaf") out.push(expr.sketch);
  else if (expr.op === "not") leaves(expr.of, out);
  else for (const e of expr.of) leaves(e, out);
  return out;
}
function holds(expr, h) {
  switch (expr.op) {
    case "leaf": return expr.sketch.set.has(h);
    case "not": return !holds(expr.of, h);
    case "and": return expr.of.every((e) => holds(e, h));
    default: return expr.of.some((e) => holds(e, h));
  }
}

/** How many people satisfy the expression: {estimate, low, high (about 95%), exact, sample} */
export function estimateExpression(expr) {
  const all = leaves(expr);
  const theta = all.reduce((m, s) => (s.theta < m ? s.theta : m), TWO64);
  const seen = new Set();
  let count = 0;
  for (const s of all) for (const h of s.hashes) {
    if (h >= theta || seen.has(h)) continue;
    seen.add(h);
    if (holds(expr, h)) count++;
  }
  if (theta === TWO64) return { estimate: count, low: count, high: count, exact: true, sample: count };
  const p = Number(theta) / Number(TWO64);
  const sd = Math.sqrt(count * (1 - p));
  const scale = (x) => Math.round(x / p);
  return { estimate: scale(count), low: scale(Math.max(count - 1.96 * sd, 0)), high: scale(count === 0 ? 3 : count + 1.96 * sd), exact: false, sample: count };
}

/** Which values of each filter are chosen, ignoring filters that are empty or allow every value. */
export function activeFilters(selection, manifest) {
  const out = {};
  for (const f of FILTERS) {
    const known = Object.keys(manifest.filters[f].values);
    const chosen = [...new Set((selection?.[f] || []).map(String))].filter((v) => known.includes(v));
    if (chosen.length && chosen.length < known.length) out[f] = chosen;
  }
  return out;
}

const cellMatches = (cells, active, order) => cells.reduce((sum, row) => (order.every((f, i) => !active[f] || active[f].includes(row[i])) ? sum + row[row.length - 1] : sum), 0);

/**
 * The audience size for a selection: {gender?: ["1"], rto_risk?: ["low","med"], ..., categories?: [{lvl:"l2", cat:"skin_care"}]}.
 * data = { manifest, cells, cube, loadSketch(id) -> raw sketch json }.
 * -> { estimate, low, high, exact, method, total }
 */
export async function estimateAudience(selection, data) {
  const { manifest } = data;
  const active = activeFilters(selection, manifest);
  const cats = [...new Map((selection?.categories || []).map((c) => [`${c.lvl}/${c.cat}`, c])).values()];
  const base = { total: manifest.total };
  if (!cats.length) {
    const n = Object.keys(active).length ? cellMatches(data.cells, active, CELL_ORDER) : manifest.total;
    return { ...base, estimate: n, low: n, high: n, exact: true, method: "exact table of filter combinations" };
  }
  if (cats.length === 1) {
    const { lvl, cat } = cats[0];
    const rows = data.cube.filter((r) => r[0] === lvl && r[1] === cat).map((r) => r.slice(2));
    const n = cellMatches(rows, active, CUBE_ORDER);
    return { ...base, estimate: n, low: n, high: n, exact: true, method: "exact table of category and filter combinations" };
  }
  const pick = (pred) => {
    const m = manifest.sketches.find(pred);
    if (!m) throw new Error("No sketch for that choice");
    return m.id;
  };
  const cache = new Map();
  const sketch = async (id) => { if (!cache.has(id)) cache.set(id, decodeSketch(await data.loadSketch(id))); return cache.get(id); };
  const parts = [or(...(await Promise.all(cats.map(async (c) => leaf(await sketch(pick((m) => m.kind === "category" && m.lvl === c.lvl && m.cat === c.cat)))))))];
  for (const [f, values] of Object.entries(active)) {
    parts.push(or(...(await Promise.all(values.map(async (v) => leaf(await sketch(pick((m) => m.kind === "flag" && m.dim === f && m.val === v))))))));
  }
  const r = estimateExpression(parts.length === 1 ? parts[0] : and(...parts));
  if (r.exact) return { ...base, ...r, method: "all of the people (sketches hold everyone)" };
  // The sketch sample gets thin for narrow audiences (a few hundred people in the sample means a 10-20% error). Then the exact
  // per-category counts are used instead: how much the chosen categories overlap is measured on the wide union (no filters, a big
  // sample), and that overlap is applied to the exact "category x filters" counts. The answer always lies between the largest
  // single category and the sum of them.
  if (r.sample >= RATIO_BELOW_SAMPLE) return { ...base, ...r, method: "estimate from sketches" };
  const per = cats.map((c) => {
    const rows = data.cube.filter((x) => x[0] === c.lvl && x[1] === c.cat).map((x) => x.slice(2));
    const m = manifest.sketches.find((x) => x.kind === "category" && x.lvl === c.lvl && x.cat === c.cat);
    return { all: m.n, filtered: cellMatches(rows, active, CUBE_ORDER) };
  });
  const union = estimateExpression(parts[0]); // the chosen categories alone
  const sumAll = per.reduce((a, x) => a + x.all, 0);
  const sumFiltered = per.reduce((a, x) => a + x.filtered, 0);
  const maxFiltered = per.reduce((a, x) => Math.max(a, x.filtered), 0);
  const overlap = sumAll > 0 ? Math.min(1, union.estimate / sumAll) : 1;
  const est = Math.min(sumFiltered, Math.max(maxFiltered, Math.round(overlap * sumFiltered)));
  return { ...base, estimate: est, low: maxFiltered, high: sumFiltered, exact: false, sample: r.sample, method: "estimate from exact category counts and measured overlap" };
}
const RATIO_BELOW_SAMPLE = 1000;
