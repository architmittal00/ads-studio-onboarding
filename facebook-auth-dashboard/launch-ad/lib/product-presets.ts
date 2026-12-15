// Product sets: the shapes and the recommendation rules, free of any server code so the browser can use them too.

export interface ProductRow {
  id: string;
  /** the id Meta's product breakdown used for this row (a catalog row's `id` is its item id, which can differ) */
  key?: string;
  retailerId: string;
  name: string;
  image: string;
  price: string;
  availability: string;
  url: string;
  spend: number;
  impressions: number;
  clicks: number;
  purchases: number;
  revenue: number;
  roas: number;
  ctr: number;
  /** purchases per click, in percent */
  cvr: number;
  /** false = Meta listed it in the product breakdown but it is not a product of the chosen catalog (an ad post id, a dynamic-creative asset); absent when no catalog was checked */
  inCatalog?: boolean;
}

export type PresetKey = 'best_sellers' | 'most_spent' | 'highest_converting' | 'best_roas';

export const PRESETS: { key: PresetKey; label: string; about: string }[] = [
  { key: 'best_sellers', label: 'Best sellers', about: 'Most purchases in the period' },
  { key: 'most_spent', label: 'Most spent', about: 'The products Meta put the most budget behind' },
  { key: 'highest_converting', label: 'Highest converting', about: 'Most purchases per click (products with enough clicks to trust)' },
  { key: 'best_roas', label: 'Best ROAS', about: 'Most revenue per rupee spent (products with enough spend and purchases to trust)' },
];

/** Minimum evidence before a product can be called "highest converting" / "best ROAS": a product with 1 click and 1 purchase is not a winner. */
export const MIN_CLICKS = 30;
export const MIN_SPEND_SHARE = 0.005; // of the catalog's product spend
export const MIN_PURCHASES_FOR_ROAS = 3;

/** The products a recommendation suggests, best first. `count` is how many to take. */
export function recommend(rows: ProductRow[], preset: PresetKey, count: number): ProductRow[] {
  const n = Math.max(1, Math.min(500, Math.floor(count) || 20));
  const totalSpend = rows.reduce((s, r) => s + r.spend, 0);
  const enoughSpend = (r: ProductRow) => r.spend >= totalSpend * MIN_SPEND_SHARE;
  const by: Record<PresetKey, { keep: (r: ProductRow) => boolean; sort: (a: ProductRow, b: ProductRow) => number }> = {
    best_sellers: { keep: (r) => r.purchases > 0, sort: (a, b) => b.purchases - a.purchases || b.revenue - a.revenue },
    most_spent: { keep: (r) => r.spend > 0, sort: (a, b) => b.spend - a.spend },
    highest_converting: { keep: (r) => r.clicks >= MIN_CLICKS && r.purchases > 0, sort: (a, b) => b.cvr - a.cvr || b.purchases - a.purchases },
    best_roas: { keep: (r) => enoughSpend(r) && r.purchases >= MIN_PURCHASES_FOR_ROAS && r.revenue > 0, sort: (a, b) => b.roas - a.roas || b.revenue - a.revenue },
  };
  const rule = by[preset];
  if (!rule) return [];
  return rows.filter(rule.keep).sort(rule.sort).slice(0, n);
}

