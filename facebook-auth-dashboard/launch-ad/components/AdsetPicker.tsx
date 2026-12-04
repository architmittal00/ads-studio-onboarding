'use client';
import { useMemo, useState } from 'react';
import { apiGet } from '@/launch-ad/lib/client-api';
import { currencySymbol } from '@/launch-ad/lib/constants';
import { useAsync } from '@/launch-ad/lib/hooks';
import type { AdAccount, AdsetLite } from '@/launch-ad/lib/types';
import { adsetBudget } from './DestinationTree';
import { statusLabel } from './Pickers';
import { Loading } from './ui';

export type LiteAdset = AdsetLite & { spend7?: number };

const SHOWN = 200; // rows drawn at once: type to narrow a bigger list
const RUNNING = new Set(['ACTIVE', 'IN_PROCESS', 'WITH_ISSUES']);
const RANK: Record<string, number> = { ACTIVE: 0, WITH_ISSUES: 1, IN_PROCESS: 0, CAMPAIGN_PAUSED: 2, ADSET_PAUSED: 2, PAUSED: 3 };

/**
 * Bulk Launch Ads: the account's ad sets as one flat list, loaded once (the page starts the load ahead of time) and searched
 * in the browser by ad set or campaign name. Several can be ticked: every ad is added to each.
 */
export default function AdsetPicker({ account, value, onChange }: { account: AdAccount; value: LiteAdset[]; onChange: (v: LiteAdset[]) => void }) {
  const res = useAsync<LiteAdset[]>(`adsets-lite-${account.id}`, () => apiGet('adsets-lite', { account: account.id }));
  const [q, setQ] = useState('');
  const [runningOnly, setRunningOnly] = useState(false);
  const sym = currencySymbol(account.currency);

  // Ad sets of a catalog can't take these ads (they need a catalog ad), so they are left out and counted.
  const all = useMemo(() => (res.data || []).filter((a) => !a.promoted_object?.product_set_id), [res.data]);
  const catalogHidden = (res.data?.length || 0) - all.length;
  const matches = useMemo(() => {
    const s = q.trim().toLowerCase();
    return all
      .filter((a) => (!runningOnly || RUNNING.has(a.effective_status || a.status || '')) && (!s || a.name.toLowerCase().includes(s) || (a.campaign?.name || '').toLowerCase().includes(s) || a.id.includes(s)))
      .sort((x, y) => (RANK[x.effective_status || x.status || ''] ?? 4) - (RANK[y.effective_status || y.status || ''] ?? 4) || (y.spend7 || 0) - (x.spend7 || 0));
  }, [all, q, runningOnly]);
  const shown = matches.slice(0, SHOWN);
  const ticked = new Set(value.map((a) => a.id));
  const toggle = (a: LiteAdset) => onChange(ticked.has(a.id) ? value.filter((x) => x.id !== a.id) : [...value, a]);
  const allShownTicked = shown.length > 0 && shown.every((a) => ticked.has(a.id));
  const tickShown = () => onChange(allShownTicked ? value.filter((x) => !shown.some((a) => a.id === x.id)) : [...value, ...shown.filter((a) => !ticked.has(a.id))]);

  return (
    <div className="card tree">
      <div className="tree-head">
        <input className="input" placeholder="Search ad sets or campaigns by name…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        <div className="tree-filter">
          <span>{res.data ? `${matches.length.toLocaleString('en-IN')} of ${all.length.toLocaleString('en-IN')} ad sets · running first, then by 7-day spend` : ''}</span>
          <span style={{ display: 'inline-flex', gap: 12, alignItems: 'center' }}>
            <label className="bulk-auto-ai"><input type="checkbox" checked={runningOnly} onChange={(e) => setRunningOnly(e.target.checked)} /> Running only</label>
            {shown.length ? <button type="button" className="btn-link" onClick={tickShown}>{allShownTicked ? 'Untick' : 'Tick'} the {shown.length} shown</button> : null}
          </span>
        </div>
      </div>
      <div className="tree-scroll">
        {res.loading ? <Loading /> : res.error ? <div className="notice bad">{res.error}</div> : !shown.length ? (
          <div className="note" style={{ padding: '10px 4px' }}>{q.trim() ? `No ad sets match “${q.trim()}”.` : 'No active or paused ad sets in this ad account.'}</div>
        ) : shown.map((a) => {
          const on = ticked.has(a.id);
          const meta = [a.campaign?.name, adsetBudget(a, account.currency), statusLabel(a.effective_status || a.status), a.spend7 ? `${sym}${a.spend7.toLocaleString('en-IN', { maximumFractionDigits: 0 })} spent (7d)` : 'No spend (7d)'].filter(Boolean).join(' · ');
          return (
            <button key={a.id} type="button" className={`tree-row ${on ? 'on' : ''}`} onClick={() => toggle(a)} aria-pressed={on}>
              <span className="radio sq" aria-hidden />
              <span className="t-name" title={a.name}>{a.name}</span>
              <span className="t-meta" title={meta}>{meta}</span>
            </button>
          );
        })}
        {matches.length > SHOWN ? <div className="hint" style={{ padding: '8px 11px' }}>Showing the first {SHOWN} of {matches.length.toLocaleString('en-IN')}. Type to narrow the list.</div> : null}
        {catalogHidden ? <div className="hint" style={{ padding: '2px 11px 8px' }}>{catalogHidden.toLocaleString('en-IN')} catalog ad {catalogHidden === 1 ? 'set is' : 'sets are'} hidden: they only take catalog ads.</div> : null}
      </div>
      {value.length ? (
        <div className="tree-filter" style={{ borderTop: '1px solid var(--la-line, rgba(128,128,128,.25))', paddingTop: 10 }}>
          <span><b>{value.length}</b> {value.length === 1 ? 'ad set' : 'ad sets'} ticked · each ad is added to every one</span>
          <button type="button" className="btn-link" onClick={() => onChange([])}>Clear</button>
        </div>
      ) : null}
    </div>
  );
}
