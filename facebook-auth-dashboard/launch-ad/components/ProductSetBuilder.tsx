'use client';
import { Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { apiGet, apiPost } from '@/launch-ad/lib/client-api';
import { useAsync } from '@/launch-ad/lib/hooks';
import { PRESETS, recommend, type PresetKey, type ProductRow } from '@/launch-ad/lib/product-presets';
import type { Catalog } from '@/launch-ad/lib/catalog-perf';
import type { AdAccount } from '@/launch-ad/lib/types';
import { track } from '@/lib/analytics';
import type { Range } from './PageHeader';
import { Loading, SearchSelect } from './ui';

interface BrowseProduct { id: string; retailerId: string; name: string; image: string; price: string; availability: string }
interface Picked { name: string; image: string }
type Source = 'performance' | 'catalog';

const COUNTS = [10, 20, 30, 50];

/** Create Product Set: pick products (by a recommendation, from how they performed, or from the whole catalog) and save them as a product set to use in catalog ads. */
export default function ProductSetBuilder({ account, range, money, onCreateAd }: { account: AdAccount; range: Range; money: (n: number) => string; onCreateAd: (catalogId: string, productSetId: string) => void }) {
  const catalogs = useAsync<Catalog[]>(`catalogs-${account.id}`, () => apiGet('catalogs', { account: account.id }));
  const [catalogId, setCatalogId] = useState('');
  const [source, setSource] = useState<Source>('performance');
  const [picked, setPicked] = useState<Map<string, Picked>>(new Map());
  const [preset, setPreset] = useState<PresetKey | ''>('');
  const [count, setCount] = useState(20);
  const [q, setQ] = useState('');
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [made, setMade] = useState<{ id: string; name: string; count: number } | null>(null);

  useEffect(() => { setCatalogId(''); setPicked(new Map()); setPreset(''); setMade(null); }, [account.id]);
  useEffect(() => { if (!catalogId && catalogs.data?.length) setCatalogId(catalogs.data[0].id); }, [catalogs.data, catalogId]);
  useEffect(() => { setPicked(new Map()); setPreset(''); setMade(null); setError(''); }, [catalogId]);

  const perf = useAsync<{ rows: ProductRow[]; unmatched: number }>(catalogId ? `prodperf-${account.id}-${catalogId}-${range.since}-${range.until}` : null, () => apiGet('product-performance', { account: account.id, catalog: catalogId, since: range.since, until: range.until }));

  const rows = perf.data?.rows || [];
  const applyPreset = (key: PresetKey, n = count) => {
    const top = recommend(rows, key, n);
    setPreset(key); setMade(null); setError('');
    setPicked(new Map(top.filter((r) => r.retailerId).map((r) => [r.retailerId, { name: r.name, image: r.image }])));
    track('product_set_preset', { preset: key, count: top.length });
  };
  const toggle = (id: string, p: Picked) => {
    if (!id) return;
    setPreset(''); setMade(null);
    setPicked((m) => { const next = new Map(m); if (next.has(id)) next.delete(id); else next.set(id, p); return next; });
  };

  const suggested = useMemo(() => {
    const label = PRESETS.find((p) => p.key === preset)?.label;
    return label ? `${label} · ${range.since} to ${range.until} · ${picked.size} products` : picked.size ? `Custom set · ${picked.size} products` : '';
  }, [preset, range.since, range.until, picked.size]);
  const shownName = nameTouched ? name : suggested;

  const create = async () => {
    setSaving(true); setError('');
    try {
      const r = await apiPost<{ id: string; name: string; count: number }>('create-product-set', { catalog: catalogId, name: shownName, retailerIds: [...picked.keys()] });
      setMade(r);
      track('product_set_created', { count: r.count, preset: preset || 'manual' });
    } catch (e) {
      setError((e as Error).message || 'Could not create the product set.');
    } finally { setSaving(false); }
  };

  if (catalogs.loading) return <div className="card"><Loading /></div>;
  if (catalogs.error) return <div className="notice bad">{catalogs.error}</div>;
  if (!catalogs.data?.length) return <div className="notice warn">No catalogs found for this ad account. Create one in Commerce Manager, or connect your store through the Facebook &amp; Instagram app.</div>;

  const filtered = rows.filter((r) => !q.trim() || `${r.name} ${r.retailerId}`.toLowerCase().includes(q.trim().toLowerCase()));

  return (
    <>
      <div className="cat-sets-head">
        <div style={{ width: 'min(460px, 100%)' }}>
          <span className="label">Catalog</span>
          <SearchSelect
            value={catalogId}
            onChange={setCatalogId}
            ariaLabel="Catalog"
            noun="catalogs"
            placeholder="Select a catalog..."
            searchPlaceholder="Search catalogs by name or ID"
            options={catalogs.data.map((c) => ({ key: c.id, label: c.name, meta: [c.product_count != null ? `${c.product_count.toLocaleString('en-IN')} products` : '', c.relevance === 'USED' ? 'Used in this ad account' : ''].filter(Boolean).join(' · ') }))}
          />
        </div>
      </div>
      <p className="note">Build a product set from the products that did best, or pick products yourself. Results are for the date range above; the set is saved to the catalog and can be used in any catalog ad.</p>

      <h3 style={{ margin: '18px 0 8px' }}>Our recommendations</h3>
      <div className="ps-presets" style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))' }}>
        {PRESETS.map((p) => (
          <button key={p.key} type="button" className={preset === p.key ? 'card ps-preset on' : 'card ps-preset'} style={{ textAlign: 'left', cursor: 'pointer', outline: preset === p.key ? '2px solid var(--purple)' : undefined }} disabled={perf.loading || !rows.length} onClick={() => { setSource('performance'); applyPreset(p.key); }}>
            <b>{p.label}</b>
            <div className="hint" style={{ margin: '4px 0 0' }}>{p.about}</div>
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '10px 0', flexWrap: 'wrap' }}>
        <span className="label" style={{ margin: 0 }}>How many products</span>
        {COUNTS.map((n) => (
          <button key={n} type="button" className={count === n ? 'btn-primary sm' : 'btn-link'} onClick={() => { setCount(n); if (preset) applyPreset(preset, n); }}>{n}</button>
        ))}
      </div>
      {perf.loading ? <Loading /> : perf.error ? <div className="notice bad">{perf.error}</div> : !rows.length ? (
        <div className="notice warn">No product-level results for this catalog in the selected range: there were no catalog ad results with products in it. Pick a longer range, or choose products from the whole catalog below.</div>
      ) : null}

      <h3 style={{ margin: '18px 0 8px' }}>Or choose the products yourself</h3>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
        <button type="button" className={source === 'performance' ? 'btn-primary sm' : 'btn-link'} onClick={() => setSource('performance')}>Products with results{rows.length ? ` (${rows.length})` : ''}</button>
        <button type="button" className={source === 'catalog' ? 'btn-primary sm' : 'btn-link'} onClick={() => setSource('catalog')}>All products in the catalog</button>
        <div className="cat-search" style={{ margin: 0, flex: 1, minWidth: 200, maxWidth: 360 }}><Search size={14} /><input className="input" placeholder="Search products…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      </div>

      {source === 'performance' ? (
        <div className="cat-table-wrap">
          <table className="cat-table">
            <thead><tr><th /><th className="ad">Product</th><th className="num">Spend</th><th className="num">Purchases</th><th className="num">ROAS</th><th className="num">CTR</th><th className="num">Conv. rate</th></tr></thead>
            <tbody>
              {filtered.map((r) => (
                <tr key={r.id}>
                  <td><input type="checkbox" aria-label={`Select ${r.name}`} checked={picked.has(r.retailerId)} disabled={!r.retailerId} onChange={() => toggle(r.retailerId, { name: r.name, image: r.image })} /></td>
                  <td className="ad"><div className="ad-cell"><span className="set-product"><span className="img" style={{ backgroundImage: r.image ? `url("${r.image}")` : undefined, width: 40, height: 40, display: 'inline-block' }} /></span><div style={{ minWidth: 0 }}><div className="nm">{r.name}</div><div className="sub">{r.retailerId}{r.price ? ` · ${r.price}` : ''}{/out of stock/i.test(r.availability) ? ' · Out of stock' : ''}</div></div></div></td>
                  <td className="num">{money(r.spend)}</td>
                  <td className="num">{r.purchases.toLocaleString('en-IN')}</td>
                  <td className="num">{r.roas.toFixed(2)}</td>
                  <td className="num">{r.ctr.toFixed(2)}%</td>
                  <td className="num">{r.cvr.toFixed(2)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!filtered.length && !perf.loading ? <div className="note" style={{ padding: 14 }}>{rows.length ? `No products match “${q}”.` : 'No products with results in this range.'}</div> : null}
          {perf.data?.unmatched ? <div className="hint" style={{ padding: '8px 14px' }}>{perf.data.unmatched.toLocaleString('en-IN')} other items in the results are not products of this catalog and are not shown.</div> : null}
        </div>
      ) : (
        <CatalogBrowser catalogId={catalogId} q={q} picked={picked} onToggle={toggle} />
      )}

      <div className="card" style={{ marginTop: 16, position: 'sticky', bottom: 8, display: 'grid', gap: 10 }}>
        {made ? (
          <>
            <div className="notice good"><b>{made.name}</b> was created with {made.count.toLocaleString('en-IN')} products (ID {made.id}). It is ready to use in a catalog ad.</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn-primary" onClick={() => onCreateAd(catalogId, made.id)}>Create a catalog ad with this set</button>
              <button type="button" className="btn-link" onClick={() => { setMade(null); setPicked(new Map()); setPreset(''); setNameTouched(false); setName(''); }}>Make another</button>
            </div>
          </>
        ) : (
          <>
            <div><b>{picked.size.toLocaleString('en-IN')}</b> {picked.size === 1 ? 'product' : 'products'} selected{picked.size ? <button type="button" className="btn-link" style={{ marginLeft: 10 }} onClick={() => { setPicked(new Map()); setPreset(''); }}>Clear</button> : null}</div>
            <div>
              <span className="label">Product set name</span>
              <input className="input" value={shownName} maxLength={100} placeholder="e.g. Best sellers · December" onChange={(e) => { setName(e.target.value); setNameTouched(true); }} />
            </div>
            {error ? <div className="notice bad">{error}</div> : null}
            <div><button type="button" className="btn-primary" disabled={saving || !picked.size || !shownName.trim() || !catalogId} onClick={create}>{saving ? 'Creating…' : 'Create product set'}</button></div>
          </>
        )}
      </div>
    </>
  );
}

/** The whole catalog, 50 products at a time, searched by name (the catalog may hold a million products). */
function CatalogBrowser({ catalogId, q, picked, onToggle }: { catalogId: string; q: string; picked: Map<string, Picked>; onToggle: (id: string, p: Picked) => void }) {
  const [term, setTerm] = useState(q);
  useEffect(() => { const t = setTimeout(() => setTerm(q), 350); return () => clearTimeout(t); }, [q]);
  const [list, setList] = useState<BrowseProduct[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = async (after?: string) => {
    setLoading(true); setError('');
    try {
      const r = await apiGet<{ products: BrowseProduct[]; next: string | null; total: number | null }>('catalog-products', { catalog: catalogId, q: term.trim() || undefined, after });
      setList((cur) => (after ? [...cur, ...r.products] : r.products)); setNext(r.next); setTotal(r.total);
    } catch (e) { setError((e as Error).message); } finally { setLoading(false); }
  };
  useEffect(() => { if (catalogId) load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [catalogId, term]);

  return (
    <div className="cat-table-wrap">
      <table className="cat-table">
        <thead><tr><th /><th className="ad">Product</th><th className="num">Price</th><th>Availability</th></tr></thead>
        <tbody>
          {list.map((p) => (
            <tr key={p.id}>
              <td><input type="checkbox" aria-label={`Select ${p.name}`} checked={picked.has(p.retailerId)} disabled={!p.retailerId} onChange={() => onToggle(p.retailerId, { name: p.name, image: p.image })} /></td>
              <td className="ad"><div className="ad-cell"><span className="set-product"><span className="img" style={{ backgroundImage: p.image ? `url("${p.image}")` : undefined, width: 40, height: 40, display: 'inline-block' }} /></span><div style={{ minWidth: 0 }}><div className="nm">{p.name}</div><div className="sub">{p.retailerId}</div></div></div></td>
              <td className="num">{p.price || '–'}</td>
              <td>{p.availability || '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {error ? <div className="notice bad" style={{ margin: 10 }}>{error}</div> : null}
      {loading ? <Loading /> : null}
      {!loading && !list.length && !error ? <div className="note" style={{ padding: 14 }}>No products found.</div> : null}
      {!loading && next ? <div style={{ padding: 10 }}><button type="button" className="btn-link" onClick={() => load(next)}>Load more{total != null ? ` (${list.length.toLocaleString('en-IN')} of ${total.toLocaleString('en-IN')})` : ''}</button></div> : null}
    </div>
  );
}
