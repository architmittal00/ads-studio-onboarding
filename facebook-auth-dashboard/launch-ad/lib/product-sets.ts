// Product-level data and custom product sets for catalog ads: how each product did (Meta's product_id breakdown), a browsable product list,
// ready-made recommendations (best sellers, highest converting, ...) and creating a product set from chosen products.
import { graph, GraphError } from './graph';

/* eslint-disable @typescript-eslint/no-explicit-any */

import { recommend, type PresetKey, type ProductRow } from './product-presets';

const PURCHASE = ['omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase'];
const pick = (list?: { action_type: string; value: string }[]) => {
  for (const t of PURCHASE) { const hit = list?.find((x) => x.action_type === t); if (hit) return Number(hit.value) || 0; }
  return 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Meta rows (one per product_id, maybe several) -> one row per product id with summed numbers. The value Meta returns is "<id>, <name>"; the id before the comma is used. */
export function mergeProductInsights(rows: any[]): Map<string, { name: string; spend: number; impressions: number; clicks: number; purchases: number; revenue: number }> {
  const out = new Map<string, { name: string; spend: number; impressions: number; clicks: number; purchases: number; revenue: number }>();
  for (const r of rows || []) {
    // Meta writes the breakdown value as "<product id>, <product name>" (the name can be blank): the id is the part before the comma.
    const id = String(r?.product_id ?? '').split(',')[0].trim();
    if (!id || /\s/.test(id) || id.length > 120) continue;
    const value = String(r?.product_id ?? '');
    const cur = out.get(id) || { name: '', spend: 0, impressions: 0, clicks: 0, purchases: 0, revenue: 0 };
    if (!cur.name && value.includes(',')) cur.name = value.slice(value.indexOf(',') + 1).trim();
    cur.spend += Number(r.spend) || 0;
    cur.impressions += Number(r.impressions) || 0;
    cur.clicks += Number(r.inline_link_clicks ?? r.clicks) || 0;
    cur.purchases += pick(r.actions);
    cur.revenue += pick(r.action_values);
    out.set(id, cur);
  }
  return out;
}

export function withRatios(p: Omit<ProductRow, 'roas' | 'ctr' | 'cvr'>): ProductRow {
  return {
    ...p,
    spend: round2(p.spend),
    revenue: round2(p.revenue),
    roas: p.spend > 0 ? round2(p.revenue / p.spend) : 0,
    ctr: p.impressions > 0 ? round2((p.clicks / p.impressions) * 100) : 0,
    cvr: p.clicks > 0 ? round2((p.purchases / p.clicks) * 100) : 0,
  };
}

const FIELDS = 'id,retailer_id,name,image_url,price,sale_price,availability,url';
const toInfo = (p: any) => ({
  id: String(p.id),
  retailerId: String(p.retailer_id || ''),
  name: String(p.name || p.retailer_id || p.id),
  image: String(p.image_url || ''),
  price: String(p.sale_price && p.sale_price !== p.price ? p.sale_price : p.price || ''),
  availability: String(p.availability || ''),
  url: String(p.url || ''),
});

/** Per-product results for the ad account in the date range, read straight from Meta's product_id breakdown (the value carries the product's name, so no catalog is needed).
 *  With a catalog the ids are also matched to its products (by retailer id, then by item id): matched rows get their image/price and `inCatalog: true`, the rest (ad post ids,
 *  dynamic-creative assets that Meta lists in the same breakdown) get `inCatalog: false`. `all` keeps those rows; without it only catalog products are returned. */
export async function productPerformance(token: string, a: { account: string; catalog?: string; since: string; until: string; all?: boolean; auto?: boolean }): Promise<{ rows: ProductRow[]; unmatched: number; sample: string[]; notes: string[]; catalog?: { id: string; name: string } | null }> {
  // `auto`: no catalog given, find the one the account's ads use while the insights are loading (instead of the caller asking for it first and then for the results).
  const usedP = a.auto && !a.catalog ? usedCatalog(token, a.account).catch(() => null) : null;
  const rows = await graph.list<any>(`${a.account}/insights`, token, {
    level: 'account',
    breakdowns: 'product_id',
    time_range: { since: a.since, until: a.until },
    fields: 'spend,impressions,inline_link_clicks,clicks,actions,action_values',
    limit: 500,
  }, 10);
  const merged = mergeProductInsights(rows);
  const ids = [...merged.keys()];
  const chosen = a.catalog ? { id: a.catalog, name: a.catalog } : usedP ? await usedP : null;
  const catalogId = chosen?.id;
  const found = new Map<string, any>(); // breakdown id -> catalog product
  const notes: string[] = []; // why ids could not be matched, shown to whoever is debugging an empty list
  if (catalogId) {
    const catalog = catalogId;
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += 40) chunks.push(ids.slice(i, i + 40));
    await Promise.all(chunks.map(async (chunk) => {
      try {
        const res = await graph.get<{ data: any[] }>(`${catalog}/products`, token, { fields: FIELDS, filter: { retailer_id: { is_any: chunk } }, limit: 100 });
        for (const p of res.data || []) if (chunk.includes(String(p.retailer_id))) found.set(String(p.retailer_id), p);
      } catch (e) { notes.push(`retailer lookup: ${(e as Error).message}`.slice(0, 200)); }
    }));
    const numeric = ids.filter((i) => !found.has(i) && /^\d{6,17}$/.test(i));
    for (let i = 0; i < numeric.length; i += 40) {
      const chunk = numeric.slice(i, i + 40);
      try {
        const res = await graph.get<Record<string, any>>('', token, { ids: chunk.join(','), fields: `${FIELDS},product_catalog{id}` });
        for (const [id, p] of Object.entries(res || {})) if (p && String(p.product_catalog?.id || catalog) === catalog) found.set(id, p);
      } catch (e) { notes.push(`item lookup: ${(e as Error).message}`.slice(0, 200)); }
    }
  }
  const out: ProductRow[] = [];
  for (const [id, m] of merged) {
    const p = found.get(id);
    const { name, ...nums } = m;
    if (p) out.push({ ...withRatios({ ...toInfo(p), ...nums }), inCatalog: true, key: id });
    else if (!catalogId) out.push(withRatios({ key: id, id, retailerId: id, name: name || id, image: '', price: '', availability: '', url: '', ...nums }));
    else if (a.all) out.push({ ...withRatios({ key: id, id, retailerId: '', name: name || id, image: '', price: '', availability: '', url: '', ...nums }), inCatalog: false });
  }
  out.sort((x, y) => y.spend - x.spend);
  return { rows: out, unmatched: catalogId ? merged.size - found.size : 0, sample: ids.filter((i) => !found.has(i)).slice(0, 5), notes, catalog: chosen ? { id: chosen.id, name: chosen.name } : null };
}

/** A page of the catalog's products for browsing / picking, optionally by words of the name. */
export async function catalogProducts(token: string, a: { catalog: string; q?: string; after?: string }): Promise<{ products: ReturnType<typeof toInfo>[]; next: string | null; total: number | null }> {
  const q = String(a.q || '').trim().slice(0, 80);
  const res = await graph.get<{ data: any[]; paging?: { cursors?: { after?: string }; next?: string }; summary?: { total_count?: number } }>(`${a.catalog}/products`, token, {
    fields: FIELDS,
    limit: 50,
    summary: true,
    ...(q ? { filter: { name: { i_contains: q } } } : {}),
    ...(a.after ? { after: a.after } : {}),
  });
  return { products: (res.data || []).map(toInfo), next: res.paging?.next ? res.paging?.cursors?.after || null : null, total: res.summary?.total_count ?? null };
}

/** Validates and builds the Meta request for a product set made of chosen products (by retailer id). */
export function productSetRequest(a: { name?: string; retailerIds?: string[] }): { name: string; filter: { retailer_id: { is_any: string[] } } } {
  const name = String(a.name || '').trim();
  if (!name) throw new GraphError({ message: 'Give the product set a name.' });
  if (name.length > 100) throw new GraphError({ message: 'The product set name can be at most 100 characters.' });
  const ids = [...new Set((a.retailerIds || []).map((x) => String(x || '').trim()).filter(Boolean))];
  if (!ids.length) throw new GraphError({ message: 'Choose at least one product.' });
  if (ids.length > 5000) throw new GraphError({ message: 'A product set made of chosen products can hold at most 5,000 products.' });
  return { name, filter: { retailer_id: { is_any: ids } } };
}

export async function createProductSet(token: string, a: { catalog: string; name?: string; retailerIds?: string[] }): Promise<{ id: string; name: string; count: number }> {
  const req = productSetRequest(a);
  const res = await graph.post<{ id: string }>(`${a.catalog}/product_sets`, token, { name: req.name, filter: req.filter });
  return { id: String(res.id), name: req.name, count: req.filter.retailer_id.is_any.length };
}

/** The catalog the ad account's campaigns use most (promoted_object.product_catalog_id), found with one call: the catalog a "which products did best" answer reads, without walking the business's catalogs. */
export async function usedCatalog(token: string, account: string): Promise<{ id: string; name: string; product_count: number | null } | null> {
  const camps = await graph.list<any>(`${account}/campaigns`, token, { fields: 'promoted_object', limit: 200 }, 3);
  const count = new Map<string, number>();
  for (const c of camps) { const id = c.promoted_object?.product_catalog_id; if (id) count.set(String(id), (count.get(String(id)) || 0) + 1); }
  const best = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!best) return null;
  const info = await graph.get<any>(best, token, { fields: 'id,name,product_count' });
  return { id: String(info.id || best), name: String(info.name || best), product_count: info.product_count ?? null };
}

const REPORT_SORTS = new Set(['spend', 'purchases', 'revenue', 'roas', 'ctr', 'cvr', 'clicks', 'impressions']);

/** What the chat reads: the account's catalog products ranked (by a recommendation preset or a metric), compact, with their retailer ids so a product set can be made from them. */
export async function productReport(token: string, a: { account: string; catalog?: string; since: string; until: string; preset?: string; by?: string; limit?: number }) {
  const catalog = a.catalog ? { id: a.catalog, name: a.catalog, product_count: null } : await usedCatalog(token, a.account);
  if (!catalog) return { catalog: null, rows: [], note: 'No catalog is used by this ad account\'s campaigns, so there are no catalog products to rank. Product-level data only exists for catalog (dynamic product) ads.' };
  const { rows, unmatched } = await productPerformance(token, { account: a.account, catalog: catalog.id, since: a.since, until: a.until });
  const limit = Math.max(1, Math.min(50, Math.floor(Number(a.limit)) || 20));
  const preset = ['best_sellers', 'most_spent', 'highest_converting', 'best_roas'].includes(String(a.preset)) ? (a.preset as PresetKey) : null;
  const by = REPORT_SORTS.has(String(a.by)) ? String(a.by) : 'spend';
  const picked = preset ? recommend(rows, preset, limit) : [...rows].sort((x, y) => (y as any)[by] - (x as any)[by]).slice(0, limit);
  const slim = picked.map((r) => ({ retailerId: r.retailerId, name: r.name, spend: r.spend, purchases: r.purchases, revenue: r.revenue, roas: r.roas, ctr_pct: r.ctr, conv_rate_pct: r.cvr, clicks: r.clicks }));
  const total = rows.reduce((s, r) => ({ spend: s.spend + r.spend, purchases: s.purchases + r.purchases, revenue: s.revenue + r.revenue }), { spend: 0, purchases: 0, revenue: 0 });
  return {
    catalog: { id: catalog.id, name: catalog.name },
    since: a.since, until: a.until,
    ranked_by: preset ? `${preset} (the same rule as the Create Product Set tab)` : by,
    products_with_results: rows.length,
    other_rows_in_meta_results: unmatched,
    totals_all_products: { spend: Math.round(total.spend * 100) / 100, purchases: total.purchases, revenue: Math.round(total.revenue * 100) / 100, roas: total.spend > 0 ? Math.round((total.revenue / total.spend) * 100) / 100 : 0 },
    rows: slim,
    note: preset && slim.length < limit ? `Only ${slim.length} products had enough results for this recommendation.` : undefined,
  };
}
