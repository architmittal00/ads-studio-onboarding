import { useEffect, useMemo, useState } from "react";
import styles from "@/styles/Home.module.css";
import { track } from "@/lib/analytics";
import { PRESETS, recommend } from "@/launch-ad/lib/product-presets";

// Explore's "Product" level: how each catalog product did for the view's account and date range, with row picking and
// "Create product set". Product data comes from Meta's product_id breakdown (see launch-ad/lib/product-sets.ts), so it
// has its own fetch instead of going through the campaign/ad set/ad pipeline.

const COUNTS = [10, 20, 30, 50];
const COLUMNS = [
  { key: "spend", label: "Spend", money: true },
  { key: "purchases", label: "Purchases" },
  { key: "revenue", label: "Revenue", money: true },
  { key: "roas", label: "ROAS", suffix: "x" },
  { key: "ctr", label: "CTR", suffix: "%" },
  { key: "cvr", label: "Conv. rate", suffix: "%" },
];

// Catalog lookups take several seconds (they walk the business's catalogs), so each account's list is kept for the session.
const catalogMemo = new Map();

async function call(action, { method = "GET", params = {}, body } = {}) {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v));
  const res = await fetch(`/api/launch-ad/meta/${action}${qs.toString() ? `?${qs}` : ""}`, {
    method,
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const raw = await res.text();
  let json;
  try { json = JSON.parse(raw); } catch { json = { error: { message: `Request failed (${res.status})` } }; }
  if (!res.ok || json.error) throw new Error(json.error?.message || `Request failed (${res.status})`);
  return json.data;
}

export default function ProductLevelPanel({ accountId, accountName, currency, since, until, canRun }) {
  const [catalogs, setCatalogs] = useState({ loading: true, list: [], error: "" });
  const [catalogId, setCatalogId] = useState("");
  const [perf, setPerf] = useState({ loading: false, rows: [], unmatched: 0, error: "" });
  const [picked, setPicked] = useState(() => new Set());
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState({ key: "spend", dir: "desc" });
  const [count, setCount] = useState(20);
  const [preset, setPreset] = useState("");
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [made, setMade] = useState(null);

  const money = useMemo(() => {
    let f;
    try { f = new Intl.NumberFormat("en-IN", { style: "currency", currency: currency || "INR", maximumFractionDigits: 0 }); } catch { f = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }); }
    return (n) => f.format(n || 0);
  }, [currency]);

  useEffect(() => {
    if (!accountId) return;
    let live = true;
    setCatalogs({ loading: true, list: [], error: "" });
    setCatalogId("");
    const known = catalogMemo.get(accountId);
    (known ? Promise.resolve(known) : call("catalogs", { params: { account: accountId } }).then((l) => { catalogMemo.set(accountId, l); return l; }))
      .then((list) => { if (live) { setCatalogs({ loading: false, list: list || [], error: "" }); if (list?.length) setCatalogId(list[0].id); } })
      .catch((e) => live && setCatalogs({ loading: false, list: [], error: e.message }));
    return () => { live = false; };
  }, [accountId]);

  useEffect(() => {
    setPicked(new Set()); setPreset(""); setMade(null); setSaveError("");
    if (!catalogId || !canRun) { setPerf({ loading: false, rows: [], unmatched: 0, error: "" }); return; }
    let live = true;
    setPerf((p) => ({ ...p, loading: true, error: "" }));
    call("product-performance", { params: { account: accountId, catalog: catalogId, since, until } })
      .then((d) => live && setPerf({ loading: false, rows: d?.rows || [], unmatched: d?.unmatched || 0, error: "" }))
      .catch((e) => live && setPerf({ loading: false, rows: [], unmatched: 0, error: e.message }));
    return () => { live = false; };
  }, [accountId, catalogId, since, until, canRun]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q ? perf.rows.filter((r) => `${r.name} ${r.retailerId}`.toLowerCase().includes(q)) : perf.rows.slice();
    const dir = sort.dir === "asc" ? 1 : -1;
    return list.sort((a, b) => (sort.key === "name" ? String(a.name).localeCompare(String(b.name)) : (a[sort.key] - b[sort.key])) * dir);
  }, [perf.rows, search, sort]);

  const totals = useMemo(() => {
    const t = perf.rows.reduce((s, r) => ({ spend: s.spend + r.spend, purchases: s.purchases + r.purchases, revenue: s.revenue + r.revenue }), { spend: 0, purchases: 0, revenue: 0 });
    return { ...t, roas: t.spend > 0 ? Math.round((t.revenue / t.spend) * 100) / 100 : 0 };
  }, [perf.rows]);

  const toggle = (id) => { if (!id) return; setPreset(""); setMade(null); setPicked((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; }); };
  const allShownPicked = shown.length > 0 && shown.every((r) => picked.has(r.retailerId));
  const toggleAll = () => { setPreset(""); setMade(null); setPicked((s) => { const n = new Set(s); shown.forEach((r) => (allShownPicked ? n.delete(r.retailerId) : n.add(r.retailerId))); return n; }); };
  const applyPreset = (key, n = count) => {
    const top = recommend(perf.rows, key, n);
    setPreset(key); setMade(null); setSaveError("");
    setPicked(new Set(top.map((r) => r.retailerId).filter(Boolean)));
    track("product_set_preset", { preset: key, count: top.length, source: "explore" });
  };
  const sortBy = (key) => setSort((s) => (s.key === key ? { key, dir: s.dir === "desc" ? "asc" : "desc" } : { key, dir: "desc" }));

  const suggested = preset ? `${PRESETS.find((p) => p.key === preset)?.label} · ${since} to ${until} · ${picked.size} products` : picked.size ? `Custom set · ${picked.size} products` : "";
  const shownName = nameTouched ? name : suggested;

  const create = async () => {
    setSaving(true); setSaveError("");
    try {
      const r = await call("create-product-set", { method: "POST", body: { catalog: catalogId, name: shownName, retailerIds: [...picked] } });
      setMade(r);
      track("product_set_created", { count: r.count, preset: preset || "manual", source: "explore" });
    } catch (e) { setSaveError(e.message); } finally { setSaving(false); }
  };

  if (!accountId) return <section className={styles.card}>Pick an ad account to see product-level results.</section>;
  if (catalogs.loading) return <section className={styles.card}>Looking up this account's catalogs… this can take 10–15 seconds the first time.</section>;
  if (catalogs.error) return <div className={styles.error}>Error: {catalogs.error}</div>;
  if (!catalogs.list.length) return <section className={styles.card}>No catalogs found for {accountName || "this ad account"}. Product-level results need a catalog connected to the account.</section>;

  const cell = { padding: "8px 10px", textAlign: "right", whiteSpace: "nowrap" };
  return (
    <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
        <strong>Products</strong>
        <select className={styles.select} value={catalogId} onChange={(e) => setCatalogId(e.target.value)} aria-label="Catalog">
          {catalogs.list.map((c) => <option key={c.id} value={c.id}>{c.name}{c.product_count != null ? ` (${c.product_count.toLocaleString("en-IN")} products)` : ""}</option>)}
        </select>
        <input className={styles.select} placeholder="Search products" value={search} onChange={(e) => setSearch(e.target.value)} style={{ minWidth: 200 }} />
        <span className={styles.muted}>{since} to {until}</span>
      </div>

      {!canRun && <div className={styles.muted}>Pick a valid date range to see product results.</div>}
      {perf.loading && <div className={styles.muted}>Loading product results…</div>}
      {perf.error && <div className={styles.error}>Error: {perf.error}</div>}

      {!perf.loading && !perf.error && canRun && perf.rows.length === 0 && (
        <div className={styles.muted}>No catalog product has results in this date range. Product-level data only exists for catalog (dynamic product) ads. Try a longer range.</div>
      )}

      {perf.rows.length > 0 && (
        <>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <span className={styles.muted}>Pick for me</span>
            {PRESETS.map((p) => (
              <button key={p.key} type="button" title={p.about} className={preset === p.key ? styles.btnPrimary : styles.btnSecondary} onClick={() => applyPreset(p.key)}>{p.label}</button>
            ))}
            <select className={styles.select} value={count} onChange={(e) => { const n = Number(e.target.value); setCount(n); if (preset) applyPreset(preset, n); }} aria-label="How many products">
              {COUNTS.map((n) => <option key={n} value={n}>Top {n}</option>)}
            </select>
          </div>

          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: "right", borderBottom: "1px solid var(--border)" }}>
                  <th style={{ ...cell, textAlign: "left", width: 28 }}><input type="checkbox" checked={allShownPicked} onChange={toggleAll} aria-label="Select all shown" /></th>
                  <th style={{ ...cell, textAlign: "left", cursor: "pointer" }} onClick={() => sortBy("name")}>Product{sort.key === "name" ? (sort.dir === "desc" ? " ↓" : " ↑") : ""}</th>
                  {COLUMNS.map((c) => (
                    <th key={c.key} style={{ ...cell, cursor: "pointer" }} onClick={() => sortBy(c.key)}>{c.label}{sort.key === c.key ? (sort.dir === "desc" ? " ↓" : " ↑") : ""}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id} style={{ borderBottom: "1px solid var(--border)", background: picked.has(r.retailerId) ? "var(--purple-soft, rgba(124,58,237,0.08))" : undefined }}>
                    <td style={{ ...cell, textAlign: "left" }}><input type="checkbox" checked={picked.has(r.retailerId)} onChange={() => toggle(r.retailerId)} aria-label={`Select ${r.name}`} /></td>
                    <td style={{ ...cell, textAlign: "left", whiteSpace: "normal" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        {r.image ? <img src={r.image} alt="" width={36} height={36} style={{ borderRadius: 6, objectFit: "cover", flexShrink: 0 }} /> : <span style={{ width: 36, height: 36, flexShrink: 0 }} />}
                        <span style={{ minWidth: 0 }}>{r.name}<span className={styles.muted} style={{ display: "block", fontSize: 11 }}>{r.retailerId}</span></span>
                      </div>
                    </td>
                    {COLUMNS.map((c) => (
                      <td key={c.key} style={cell}>{c.money ? money(r[c.key]) : `${Number(r[c.key]).toLocaleString("en-IN")}${c.suffix || ""}`}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr style={{ fontWeight: 700 }}>
                  <td style={cell} />
                  <td style={{ ...cell, textAlign: "left" }}>Total ({perf.rows.length} products)</td>
                  <td style={cell}>{money(totals.spend)}</td>
                  <td style={cell}>{totals.purchases.toLocaleString("en-IN")}</td>
                  <td style={cell}>{money(totals.revenue)}</td>
                  <td style={cell}>{totals.roas}x</td>
                  <td style={cell} /><td style={cell} />
                </tr>
              </tfoot>
            </table>
          </div>
          {perf.unmatched > 0 && <div className={styles.muted} style={{ fontSize: 12 }}>{perf.unmatched} product ids in Meta's results are not in this catalog and are left out.</div>}

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", borderTop: "1px solid var(--border)", paddingTop: 12 }}>
            <strong>{picked.size} selected</strong>
            <input className={styles.select} style={{ minWidth: 260, flex: "1 1 260px" }} placeholder="Product set name" value={shownName} onChange={(e) => { setName(e.target.value); setNameTouched(true); }} disabled={!picked.size} />
            <button type="button" className={styles.btnPrimary} disabled={!picked.size || !shownName.trim() || saving} onClick={create}>{saving ? "Creating…" : "Create product set"}</button>
            {picked.size > 0 && <button type="button" className={styles.btnSecondary} onClick={() => { setPicked(new Set()); setPreset(""); }}>Clear</button>}
          </div>
          {saveError && <div className={styles.error}>Error: {saveError}</div>}
          {made && (
            <div style={{ fontSize: 13 }}>
              Created “{made.name}” with {made.count} products. Use it from <a href="/catalog-ads" style={{ color: "var(--purple)", fontWeight: 700 }}>Catalog Ads</a> when you add a catalog ad.
            </div>
          )}
        </>
      )}
    </section>
  );
}
