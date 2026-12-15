import { useEffect, useMemo, useState } from "react";
import styles from "@/styles/Home.module.css";
import Loader from "@/components/Loader";
import { track } from "@/lib/analytics";
import { formatMetricValue, aggregateRowMetrics, NAME_METRIC_KEYS } from "@/lib/insightsMetrics";

// Explore's "Product" level: the view's own metrics for each catalog product (Meta's product_id breakdown, via
// /api/fb/product-insights), with row picking and "Create product set". The catalog is found in the background to tell real
// products from the other rows Meta lists (ad post ids, creative assets), to add images, and to know where a set is created.

// Catalog lookups take several seconds (they walk the business's catalogs), so each account's list is kept for the session.
const catalogMemo = new Map();

async function call(path, { method = "GET", params = {}, body } = {}) {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v));
  const res = await fetch(`${path}${qs.toString() ? `?${qs}` : ""}`, {
    method,
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const raw = await res.text();
  let json;
  try { json = JSON.parse(raw); } catch { json = { error: { message: `Request failed (${res.status})` } }; }
  if (!res.ok || json.error) throw new Error(json.error?.message || json.error || `Request failed (${res.status})`);
  return json;
}
const launchAd = (action, opts) => call(`/api/launch-ad/meta/${action}`, opts).then((j) => j.data);

export default function ProductLevelPanel({ accountId, accountName, currency, since, until, canRun, refreshKey = 0, metricKeys = [], customMetrics = [], customEvents = [], effectiveCatalog = [] }) {
  const [catalogs, setCatalogs] = useState({ loading: true, list: [], error: "" });
  const [catalogId, setCatalogId] = useState("");
  const [data, setData] = useState({ loading: false, products: [], error: "" });
  const [matched, setMatched] = useState({ loading: false, byId: new Map(), done: false, error: "" });
  const [showOther, setShowOther] = useState(false);
  const [picked, setPicked] = useState(() => new Set());
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState({ key: "spend", dir: "desc" });
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [made, setMade] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);

  const keys = useMemo(() => metricKeys.filter((k) => { const m = effectiveCatalog.find((x) => x.key === k); return m && m.format !== "text" && !NAME_METRIC_KEYS.has(k); }), [metricKeys, effectiveCatalog]);
  const keysSig = JSON.stringify([keys, customMetrics, customEvents]);

  useEffect(() => {
    if (!accountId) return;
    let live = true;
    setCatalogs({ loading: true, list: [], error: "" });
    setCatalogId("");
    const known = catalogMemo.get(accountId);
    (known ? Promise.resolve(known) : launchAd("catalogs", { params: { account: accountId } }).then((l) => { catalogMemo.set(accountId, l); return l; }))
      .then((list) => { if (live) { setCatalogs({ loading: false, list: list || [], error: "" }); if (list?.length) setCatalogId(list[0].id); } })
      .catch((e) => live && setCatalogs({ loading: false, list: [], error: e.message }));
    return () => { live = false; };
  }, [accountId]);

  useEffect(() => {
    setPicked(new Set()); setMade(null); setSaveError("");
    if (!accountId || !canRun || !keys.length) { setData({ loading: false, products: [], error: "" }); return; }
    let live = true;
    setData((p) => ({ ...p, loading: true, error: "" }));
    call("/api/fb/product-insights", { method: "POST", body: { accountId, since, until, metricKeys: keys, customMetrics, customEvents } })
      .then((d) => live && setData({ loading: false, products: d.products || [], error: "" }))
      .catch((e) => live && setData({ loading: false, products: [], error: e.message }));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId, since, until, canRun, refreshKey, keysSig]);

  useEffect(() => {
    setMade(null); // the selection survives a catalog change; what is created is the part of it that this catalog has
    if (!accountId || !catalogId || !canRun) { setMatched({ loading: false, byId: new Map(), done: false, error: "" }); return; }
    let live = true;
    setMatched((p) => ({ ...p, loading: true, done: false, error: "" }));
    launchAd("product-performance", { params: { account: accountId, catalog: catalogId, all: "1", since, until } })
      .then((d) => live && setMatched({ loading: false, byId: new Map((d?.rows || []).map((r) => [r.key || r.id, r])), done: true, error: "" }))
      .catch((e) => live && setMatched({ loading: false, byId: new Map(), done: false, error: e.message }));
    return () => { live = false; };
  }, [accountId, catalogId, since, until, canRun, refreshKey]);

  const money = (n) => formatMetricValue(n, "currency", currency || "INR", { compact: false });
  const cols = useMemo(() => keys.map((k) => effectiveCatalog.find((m) => m.key === k)), [keys, effectiveCatalog]);

  // Each product with what the catalog check found: its catalog row (image, retailer id) or `inCatalog: false`.
  const all = useMemo(() => data.products.map((p) => {
    const m = matched.byId.get(p.id);
    return { ...p, name: m?.inCatalog && m.name ? m.name : p.name, image: m?.image || "", retailerId: m?.inCatalog ? m.retailerId : "", inCatalog: matched.done ? !!m?.inCatalog : undefined };
  }), [data.products, matched]);
  const productRows = useMemo(() => all.filter((r) => r.inCatalog), [all]);
  const otherCount = matched.done ? all.length - productRows.length : 0;
  const rows = matched.done && !showOther ? productRows : all;

  const sortKey = cols.some((c) => c.key === sort.key) || sort.key === "name" ? sort.key : cols[0]?.key;
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q ? rows.filter((r) => `${r.name} ${r.id}`.toLowerCase().includes(q)) : rows.slice();
    const dir = sort.dir === "asc" ? 1 : -1;
    return list.sort((a, b) => {
      if (sortKey === "name") return String(a.name).localeCompare(String(b.name)) * dir;
      const x = a.metrics?.[sortKey], y = b.metrics?.[sortKey];
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      return (x - y) * dir;
    });
  }, [rows, search, sort.dir, sortKey]);

  const totals = useMemo(() => aggregateRowMetrics(shown.flatMap((r) => (r.raws || []).map((row) => ({ row, customEvents }))), keys, customMetrics), [shown, keys, customMetrics, customEvents]);

  const selectable = shown.filter((r) => r.inCatalog);
  const toggle = (id) => { if (!id) return; setMade(null); setPicked((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; }); };
  const allShownPicked = selectable.length > 0 && selectable.every((r) => picked.has(r.retailerId));
  const toggleAll = () => { setMade(null); setPicked((s) => { const n = new Set(s); selectable.forEach((r) => (allShownPicked ? n.delete(r.retailerId) : n.add(r.retailerId))); return n; }); };
  const sortBy = (key) => setSort((s) => (s.key === key ? { key, dir: s.dir === "desc" ? "asc" : "desc" } : { key, dir: "desc" }));
  const usableIds = useMemo(() => productRows.filter((r) => picked.has(r.retailerId)).map((r) => r.retailerId), [productRows, picked]);

  const suggested = picked.size ? `Product set · ${since} to ${until} · ${picked.size} products` : "";
  const shownName = nameTouched ? name : suggested;

  const create = async () => {
    setSaving(true); setSaveError("");
    try {
      const r = await launchAd("create-product-set", { method: "POST", body: { catalog: catalogId, name: shownName, retailerIds: usableIds } });
      setMade(r);
      track("product_set_created", { count: r.count, preset: "manual", source: "explore" });
    } catch (e) { setSaveError(e.message); } finally { setSaving(false); }
  };

  if (!accountId) return <section className={styles.card}>Pick an ad account to see product-level results.</section>;

  const cell = { padding: "8px 10px", textAlign: "right", whiteSpace: "nowrap" };
  // The header and the totals row stay in view while the rows scroll (opaque, so rows don't show through).
  const headCell = { position: "sticky", top: 0, zIndex: 2, background: "var(--bg)", boxShadow: "inset 0 -1px 0 var(--border)" };
  const footCell = { position: "sticky", bottom: 0, zIndex: 2, background: "var(--bg)", boxShadow: "inset 0 1px 0 var(--border)" };
  const arrow = (key) => (sortKey === key ? (sort.dir === "desc" ? " ↓" : " ↑") : "");

  return (
    <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
        <strong>Products</strong>
        <input className={styles.select} placeholder="Search products" value={search} onChange={(e) => setSearch(e.target.value)} style={{ minWidth: 200 }} />
        <span className={styles.muted}>{since} to {until}</span>
        {data.loading && data.products.length > 0 && <Loader inline timer label="Refreshing…" />}
        {!data.loading && matched.loading && <Loader inline label="Checking which rows are catalog products…" />}
      </div>

      {!canRun && <div className={styles.muted}>Pick a valid date range to see product results.</div>}
      {canRun && !keys.length && <div className={styles.muted}>Pick at least one metric in Query &amp; Filters to see product results.</div>}
      {data.loading && data.products.length === 0 && <Loader timer label="Loading product results…" />}
      {data.error && <div className={styles.error}>Error: {data.error}</div>}
      {catalogs.error && <div className={styles.muted} style={{ fontSize: 12 }}>Couldn't look up catalogs: {catalogs.error}</div>}

      {!data.loading && !data.error && canRun && keys.length > 0 && all.length === 0 && (
        <div className={styles.muted}>No product has results in this date range. Product-level data only exists for catalog (dynamic product) ads. Try a longer range.</div>
      )}

      {all.length > 0 && (
        <>
          <div style={{ overflow: "auto", maxHeight: "65vh" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: "right" }}>
                  <th style={{ ...cell, ...headCell, textAlign: "left", width: 28 }}><input type="checkbox" checked={allShownPicked} disabled={!selectable.length} onChange={toggleAll} aria-label="Select all shown" /></th>
                  <th style={{ ...cell, ...headCell, textAlign: "left", cursor: "pointer" }} onClick={() => sortBy("name")}>Product{arrow("name")}</th>
                  {cols.map((c) => <th key={c.key} style={{ ...cell, ...headCell, cursor: "pointer" }} onClick={() => sortBy(c.key)}>{c.label}{arrow(c.key)}</th>)}
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id} style={{ borderBottom: "1px solid var(--border)", opacity: r.inCatalog === false ? 0.55 : 1, background: picked.has(r.retailerId) ? "var(--purple-soft, rgba(124,58,237,0.08))" : undefined }}>
                    <td style={{ ...cell, textAlign: "left" }}><input type="checkbox" checked={picked.has(r.retailerId)} disabled={!r.inCatalog} title={r.inCatalog ? undefined : matched.loading ? "Checking the catalog…" : "Not a product of the chosen catalog"} onChange={() => toggle(r.retailerId)} aria-label={`Select ${r.name}`} /></td>
                    <td style={{ ...cell, textAlign: "left", whiteSpace: "normal" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        {r.image ? <img src={r.image} alt="" width={36} height={36} style={{ borderRadius: 6, objectFit: "cover", flexShrink: 0 }} /> : <span style={{ width: 36, height: 36, flexShrink: 0 }} />}
                        <span style={{ minWidth: 0 }}>{r.name}<span className={styles.muted} style={{ display: "block", fontSize: 11 }}>{r.id}</span></span>
                      </div>
                    </td>
                    {cols.map((c) => <td key={c.key} style={cell}>{formatMetricValue(r.metrics?.[c.key], c.format, currency || "INR")}</td>)}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr style={{ fontWeight: 700 }}>
                  <td style={{ ...cell, ...footCell }} />
                  <td style={{ ...cell, ...footCell, textAlign: "left" }}>Total ({shown.length} products)</td>
                  {cols.map((c) => <td key={c.key} style={{ ...cell, ...footCell }}>{formatMetricValue(totals[c.key], c.format, currency || "INR")}</td>)}
                </tr>
              </tfoot>
            </table>
          </div>
          {otherCount > 0 && (
            <label className={styles.muted} style={{ fontSize: 12, display: "flex", gap: 6, alignItems: "center" }}>
              <input type="checkbox" checked={showOther} onChange={(e) => setShowOther(e.target.checked)} />
              Also show {otherCount} other rows Meta lists (ad posts and creative assets that are not products in this catalog; they can't go in a product set)
            </label>
          )}
          {matched.error && <div className={styles.muted} style={{ fontSize: 12 }}>Couldn't check the catalog: {matched.error}</div>}
          {picked.size > 0 && (
            <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
              <strong>{picked.size} selected</strong>
              <button type="button" className={styles.btnSecondary} onClick={() => setPicked(new Set())}>Clear</button>
            </div>
          )}
        </>
      )}

      {picked.size > 0 && !modalOpen && (
        <button
          type="button"
          className={styles.btnPrimary}
          onClick={() => { setMade(null); setSaveError(""); setModalOpen(true); }}
          style={{ position: "fixed", left: "50%", transform: "translateX(-50%)", bottom: 28, zIndex: 700, borderRadius: 999, padding: "14px 22px", boxShadow: "0 8px 24px rgba(0,0,0,.28)", fontWeight: 700 }}
        >
          Create product set · {picked.size}
        </button>
      )}

      {modalOpen && (
        <div onClick={saving ? undefined : () => setModalOpen(false)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 900, padding: 16 }}>
          <div role="dialog" aria-label="Create product set" onClick={(e) => e.stopPropagation()} style={{ background: "var(--bg)", color: "var(--t1)", border: "1px solid var(--border)", borderRadius: 14, padding: 22, width: "min(480px, 100%)", display: "flex", flexDirection: "column", gap: 14, maxHeight: "90vh", overflow: "auto" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong style={{ fontSize: 16 }}>Create product set</strong>
              <button type="button" className={styles.btnSecondary} disabled={saving} onClick={() => setModalOpen(false)} aria-label="Close">✕</button>
            </div>
            {made ? (
              <>
                <div style={{ fontSize: 13 }}>
                  Created “{made.name}” with {made.count} products. Use it from <a href="/catalog-ads" style={{ color: "var(--purple)", fontWeight: 700 }}>Catalog Ads</a> when you add a catalog ad.
                </div>
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button type="button" className={styles.btnPrimary} onClick={() => { setModalOpen(false); setPicked(new Set()); setNameTouched(false); }}>Done</button>
                </div>
              </>
            ) : (
              <>
                <div className={styles.muted} style={{ fontSize: 13 }}>{picked.size} products selected{matched.done && usableIds.length !== picked.size ? ` · ${usableIds.length} of them are in this catalog` : ""}</div>
                <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Catalog
                  {catalogs.list.length > 0 ? (
                    <select className={styles.select} value={catalogId} onChange={(e) => setCatalogId(e.target.value)} disabled={saving}>
                      {catalogs.list.map((c) => <option key={c.id} value={c.id}>{c.name}{c.product_count != null ? ` (${c.product_count.toLocaleString("en-IN")} products)` : ""}</option>)}
                    </select>
                  ) : (
                    <span className={styles.muted} style={{ fontWeight: 400 }}>{catalogs.loading ? "Looking up catalogs…" : `No catalog found for ${accountName || "this account"}, so a product set can't be created.`}</span>
                  )}
                </label>
                {catalogId && !matched.done && <Loader inline label="Checking the products against this catalog…" />}
                <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Product set name
                  <input className={styles.select} value={shownName} onChange={(e) => { setName(e.target.value); setNameTouched(true); }} disabled={saving} placeholder="e.g. Hair colour products · Dec 2026" />
                </label>
                {saveError && <div className={styles.error}>Error: {saveError}</div>}
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
                  <button type="button" className={styles.btnSecondary} disabled={saving} onClick={() => setModalOpen(false)}>Cancel</button>
                  <button type="button" className={styles.btnPrimary} disabled={!usableIds.length || !catalogId || !matched.done || !shownName.trim() || saving} onClick={create}>{saving ? "Creating…" : "Create product set"}</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
