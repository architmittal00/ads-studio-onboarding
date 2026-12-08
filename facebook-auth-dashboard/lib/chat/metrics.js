// The metric registry: ONE place that says what each metric is. Everything that used to keep its own list (what words ask for a metric, the label and format
// of a headline number, which metrics a ranking, a breakdown, a trend or a grid may use) reads from here, so a new metric is added once.
// kind: how a value is shown ("num" | "money" | "x" | "pct"); dir: 1 higher is better, -1 lower is better, 0 neither.
// Flags: lookup (ranking by it), breakdown, trend, grid (heatmap / grid), why (a "why did it change" metric), delivery (impressions family), stat (can be a headline card number).

// Carts that never became purchases: the question is about a RATE of cohorts, not the count of carts.
export const CART_LEAK_RE = /add(s|ed|ing)?[- ]to[- ]cart[^.?!]{0,60}\b(not|without|but|never|don['’]?t|doesn['’]?t|fail(s|ed)?|no)\b[^.?!]{0,30}\b(buy\w*|bought|purchas\w*|convert\w*|check ?out)\b|cart[- ]?abandon\w*|abandon\w*[- ]carts?|\batc\b[^.?!]{0,12}\b(to|→|->|vs|versus)\b[^.?!]{0,12}\b(purchase|conversion|buy)|cart[- ]to[- ]purchase|cart ?(?:→|->) ?purchase|carts? (?:turn|convert)\w* (?:in)?to purchases?|carts?\b[^.?!]{0,25}\b(don['’]?t|do not|never|not)\b[^.?!]{0,15}\b(convert|buy|purchase)/i;

// The ORDER matters only for ties when a question names two metrics at the same place.
export const METRICS = [
  { id: "frequency", label: "Frequency", kind: "num", dir: -1, ask: /\bfrequen|how often (do )?(people|they)|seeing (my |our )?ads (too )?(often|repeatedly)|too often|repeat(ed)? (view|impression)/i, lookup: true, delivery: true, stat: true },
  { id: "impressions", label: "Impressions", kind: "num", dir: 0, ask: /\bimpressions?\b|\bdeliver(y|ed|ing)\b/i, lookup: true, delivery: true, stat: true },
  { id: "reach", label: "People reached", kind: "num", dir: 0, ask: /\breach\b|people reached|unique (people|users)/i, lookup: true, delivery: true, stat: true },
  { id: "ctr", label: "CTR", kind: "pct", dir: 1, ask: /\bctr\b|click[- ]?through/i, lookup: true, breakdown: true, trend: true, grid: true, why: true, stat: true },
  { id: "cpm", label: "CPM", kind: "money", dir: -1, ask: /\bcpm\b|cost of reach|cost per (1,?000|thousand) impressions/i, lookup: true, breakdown: true, trend: true, grid: true, why: true, stat: true },
  { id: "roas", label: "ROAS", kind: "x", dir: 1, ask: /\broas\b|return on (ad )?spend/i, lookup: true, breakdown: true, trend: true, grid: true, why: true, stat: true },
  { id: "cost_per_purchase", label: "Cost per purchase", kind: "money", dir: -1, aliases: ["cpa"], ask: /\bcpa\b|cost per (purchase|acquisition|order|result|sale)|\bcac\b/i, lookup: true, breakdown: true, trend: true, grid: true, why: true, stat: true },
  { id: "aov", label: "AOV", kind: "money", dir: 1, ask: /\baov\b|average order value|order value|basket size/i, trend: true, why: true, stat: true },
  { id: "spend", label: "Spend", kind: "money", dir: 0, ask: /\b(ad )?spend\b|\bspent\b/i, lookup: true, breakdown: true, trend: true, grid: true, why: true, stat: true },
  { id: "purchases", label: "Purchases", kind: "num", dir: 1, ask: /\bpurchases?\b|\borders\b|\bconversions?\b/i, lookup: true, breakdown: true, trend: true, grid: true, why: true, stat: true },
  { id: "revenue", label: "Revenue", kind: "money", dir: 1, ask: /\brevenue\b|purchase value/i, lookup: true, why: true, stat: true },
  { id: "cart_to_purchase", label: "Cart → purchase", kind: "pct", dir: 1, ask: CART_LEAK_RE, needs: ["add_to_cart", "purchases"], derive: (m) => (Number(m.add_to_cart) > 0 ? (Number(m.purchases) / Number(m.add_to_cart)) * 100 : null), rank: true },
  { id: "cvr", label: "Conversion rate", kind: "pct", dir: 1, ask: /conversion rate|\bcvr\b|click[- ]to[- ]purchase/i, why: true },
  // shown on cards and in tables but never asked for by name in a ranking
  { id: "cpc", label: "CPC", kind: "money", dir: -1 },
  { id: "cvr_rate", kind: "pct", dir: 1 },
];

const by = (flag) => METRICS.filter((m) => m[flag]).map((m) => m.id);
export const LOOKUP_METRICS = by("lookup");
export const BREAKDOWN_METRICS = by("breakdown");
export const TREND_METRICS = by("trend");
export const GRID_METRICS = by("grid");
/** The metrics a "why did it change" question may be about (a cost-per-purchase question may also say "cpa"). */
export const WHY_METRICS = METRICS.filter((m) => m.why).flatMap((m) => [m.id, ...(m.aliases || [])]);
/** What a ranking of items may be by: every ranking metric, plus the derived ratios. */
export const RANK_METRICS = METRICS.filter((m) => m.lookup || m.rank).map((m) => m.id);
export const DELIVERY_METRICS = new Set(by("delivery"));
export const metricById = (id) => METRICS.find((m) => m.id === id || m.aliases?.includes(id)) || null;
/** The id a metric word stands for ("cpa" -> cost_per_purchase). */
export const canonicalMetric = (id) => metricById(id)?.id || id;
/** What every headline card needs to show a metric: its label, format and direction. Only metrics that may be a headline number. */
export const STAT_SPEC = Object.fromEntries(METRICS.filter((m) => m.stat).map((m) => [m.id, { label: m.label, kind: m.kind, dir: m.dir }]));
export const FMT = Object.fromEntries(METRICS.map((m) => [m.id, m.kind]));
export const LABEL = Object.fromEntries(METRICS.filter((m) => m.label && m.id !== "cvr").map((m) => [m.id, m.label]));
/** [id, regex] pairs: which words ask for which metric. */
export const ASK_PATTERNS = METRICS.filter((m) => m.ask).map((m) => [m.id, m.ask]);
