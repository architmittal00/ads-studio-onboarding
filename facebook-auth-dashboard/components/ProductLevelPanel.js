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

export default function ProductLevelPanel({ accountId, accountName, currency, since, until, canRun, refreshKey = 0 }) {
  const [catalogs, setCatalogs] = useState({ loading: true, list: [], error: "" });
  const [catalogId, setCatalogId] = useState("");
  // The table loads straight from Meta's product breakdown (names included). The catalog is found in the background to tell real products
  // from other rows Meta lists (ad post ids, dynamic-creative assets), to add images, and to know where a product set is created.
  const [base, setBase] = useState({ loading: false, rows: [], error: "" });
  const [matched, setMatched] = useState({ loading: false, rows: [], unmatched: 0, error: "" });
  const [showOther, setShowOther] = useState(false);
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
  const [modalOpen, setModalOpen] = useState(false);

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
    setMatched({ loading: false, rows: [], unmatched: 0, error: "" });
    if (!accountId || !canRun) { setBase({ loading: false, rows: [], error: "" }); return; }
    let live = true;
    setBase((p) => ({ ...p, loading: true, error: "" }));
    call("product-performance", { params: { account: accountId, since, until } })
      .then((d) => live && setBase({ loading: false, rows: d?.rows || [], error: "" }))
      .catch((e) => live && setBase({ loading: false, rows: [], error: e.message }));
    return () => { live = false; };
  }, [accountId, since, until, canRun, refreshKey]);

  useEffect(() => {
    setMade(null); // the selection survives a catalog change; what is created is the part of it that this catalog has
    if (!accountId || !catalogId || !canRun) { setMatched({ loading: false, rows: [], unmatched: 0, error: "" }); return; }
    let live = true;
    setMatched((p) => ({ ...p, loading: true, error: "" }));
    call("product-performance", { params: { account: accountId, catalog: catalogId, all: "1", since, until } })
      .then((d) => live && setMatched({ loading: false, rows: d?.rows || [], unmatched: d?.unmatched || 0, error: "" }))
      .catch((e) => live && setMatched({ loading: false, rows: [], unmatched: 0, error: e.message }));
    return () => { live = false; };
  }, [accountId, catalogId, since, until, canRun, refreshKey]);

  const isMatched = !matched.loading && !matched.error && matched.rows.length > 0;
  const allRows = isMatched ? matched.rows : base.rows;
  const productRows = useMemo(() => (isMatched ? matched.rows.filter((r) => r.inCatalog) : []), [isMatched, matched.rows]);
  const otherCount = isMatched ? matched.rows.length - productRows.length : 0;
  const rows = isMatched && !showOther ? productRows : allRows;
  const perf = { loading: base.loading, error: base.error, rows, unmatched: matched.unmatched };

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
  const selectable = shown.filter((r) => r.inCatalog);
  const allShownPicked = selectable.length > 0 && selectable.every((r) => picked.has(r.retailerId));
  const toggleAll = () => { setPreset(""); setMade(null); setPicked((s) => { const n = new Set(s); selectable.forEach((r) => (allShownPicked ? n.delete(r.retailerId) : n.add(r.retailerId))); return n; }); };
  const applyPreset = (key, n = count) => {
    const top = recommend(productRows, key, n);
    setPreset(key); setMade(null); setSaveError("");
    setPicked(new Set(top.map((r) => r.retailerId).filter(Boolean)));
    track("product_set_preset", { preset: key, count: top.length, source: "explore" });
  };
  const usableIds = useMemo(() => productRows.filter((r) => picked.has(r.retailerId)).map((r) => r.retailerId), [productRows, picked]);
  const sortBy = (key) => setSort((s) => (s.key === key ? { key, dir: s.dir === "desc" ? "asc" : "desc" } : { key, dir: "desc" }));

  const suggested = preset ? `${PRESETS.find((p) => p.key === preset)?.label} · ${since} to ${until} · ${picked.size} products` : picked.size ? `Custom set · ${picked.size} products` : "";
  const shownName = nameTouched ? name : suggested;

  const create = async () => {
    setSaving(true); setSaveError("");
    try {
      const r = await call("create-product-set", { method: "POST", body: { catalog: catalogId, name: shownName, retailerIds: usableIds } });
      setMade(r);
      track("product_set_created", { count: r.count, preset: preset || "manual", source: "explore" });
    } catch (e) { setSaveError(e.message); } finally { setSaving(false); }
  };

  if (!accountId) return <section className={styles.card}>Pick an ad account to see product-level results.</section>;

  const cell = { padding: "8px 10px", textAlign: "right", whiteSpace: "nowrap" };
  // The header and the totals row stay in view while the rows scroll (opaque, so rows don't show through).
  const headCell = { position: "sticky", top: 0, zIndex: 2, background: "var(--bg)", boxShadow: "inset 0 -1px 0 var(--border)" };
  const footCell = { position: "sticky", bottom: 0, zIndex: 2, background: "var(--bg)", boxShadow: "inset 0 1px 0 var(--border)" };
  return (
    <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
        <strong>Products</strong>
        <input className={styles.select} placeholder="Search products" value={search} onChange={(e) => setSearch(e.target.value)} style={{ minWidth: 200 }} />
        <span className={styles.muted}>{since} to {until}</span>
      </div>

      {!canRun && <div className={styles.muted}>Pick a valid date range to see product results.</div>}
      {perf.loading && <div className={styles.muted}>Loading product results…</div>}
      {perf.error && <div className={styles.error}>Error: {perf.error}</div>}

      {!perf.loading && !perf.error && canRun && perf.rows.length === 0 && (
        <div className={styles.muted}>No product has results in this date range. Product-level data only exists for catalog (dynamic product) ads. Try a longer range.</div>
      )}

      {perf.rows.length > 0 && (
        <>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <span className={styles.muted}>Pick for me</span>
            {matched.loading && <span className={styles.muted} style={{ fontSize: 12 }}>Checking which rows are catalog products…</span>}
            {PRESETS.map((p) => (
              <button key={p.key} type="button" title={p.about} className={preset === p.key ? styles.btnPrimary : styles.btnSecondary} disabled={!isMatched} onClick={() => applyPreset(p.key)}>{p.label}</button>
            ))}
            <select className={styles.select} value={count} onChange={(e) => { const n = Number(e.target.value); setCount(n); if (preset) applyPreset(preset, n); }} aria-label="How many products">
              {COUNTS.map((n) => <option key={n} value={n}>Top {n}</option>)}
            </select>
          </div>

          <div style={{ overflow: "auto", maxHeight: "65vh" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: "right" }}>
                  <th style={{ ...cell, ...headCell, textAlign: "left", width: 28 }}><input type="checkbox" checked={allShownPicked} disabled={!selectable.length} onChange={toggleAll} aria-label="Select all shown" /></th>
                  <th style={{ ...cell, ...headCell, textAlign: "left", cursor: "pointer" }} onClick={() => sortBy("name")}>Product{sort.key === "name" ? (sort.dir === "desc" ? " ↓" : " ↑") : ""}</th>
                  {COLUMNS.map((c) => (
                    <th key={c.key} style={{ ...cell, ...headCell, cursor: "pointer" }} onClick={() => sortBy(c.key)}>{c.label}{sort.key === c.key ? (sort.dir === "desc" ? " ↓" : " ↑") : ""}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id} style={{ borderBottom: "1px solid var(--border)", opacity: r.inCatalog === false ? 0.55 : 1, background: picked.has(r.retailerId) ? "var(--purple-soft, rgba(124,58,237,0.08))" : undefined }}>
                    <td style={{ ...cell, textAlign: "left" }}><input type="checkbox" checked={picked.has(r.retailerId)} disabled={!r.inCatalog} title={r.inCatalog ? undefined : matched.loading ? "Checking the catalog…" : "Not a product of the chosen catalog"} onChange={() => toggle(r.retailerId)} aria-label={`Select ${r.name}`} /></td>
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
                  <td style={{ ...cell, ...footCell }} />
                  <td style={{ ...cell, ...footCell, textAlign: "left" }}>Total ({perf.rows.length} products)</td>
                  <td style={{ ...cell, ...footCell }}>{money(totals.spend)}</td>
                  <td style={{ ...cell, ...footCell }}>{totals.purchases.toLocaleString("en-IN")}</td>
                  <td style={{ ...cell, ...footCell }}>{money(totals.revenue)}</td>
                  <td style={{ ...cell, ...footCell }}>{totals.roas}x</td>
                  <td style={{ ...cell, ...footCell }} /><td style={{ ...cell, ...footCell }} />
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
              <button type="button" className={styles.btnSecondary} onClick={() => { setPicked(new Set()); setPreset(""); }}>Clear</button>
            </div>
          )}
        </>
      )}

      {picked.size > 0 && !modalOpen && (
        <button
          type="button"
          className={styles.btnPrimary}
          onClick={() => { setMade(null); setSaveError(""); setModalOpen(true); }}
          style={{ position: "fixed", right: 28, bottom: 28, zIndex: 700, borderRadius: 999, padding: "14px 22px", boxShadow: "0 8px 24px rgba(0,0,0,.28)", fontWeight: 700 }}
        >
          Create product set · {picked.size}
        </button>
      )}

      {modalOpen && (
        <div onClick={saving ? undefined : () => setModalOpen(false)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 900, padding: 16 }}>
          <div role="dialog" aria-label="Create product set" onClick={(e) => e.stopPropagation()} style={{ background: "var(--card, var(--bg))", color: "var(--t1)", border: "1px solid var(--border)", borderRadius: 14, padding: 22, width: "min(480px, 100%)", display: "flex", flexDirection: "column", gap: 14, maxHeight: "90vh", overflow: "auto" }}>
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
                  <button type="button" className={styles.btnPrimary} onClick={() => { setModalOpen(false); setPicked(new Set()); setPreset(""); setNameTouched(false); }}>Done</button>
                </div>
              </>
            ) : (
              <>
                <div className={styles.muted} style={{ fontSize: 13 }}>{picked.size} products selected{preset ? ` · ${PRESETS.find((p) => p.key === preset)?.label}` : ""}{isMatched && usableIds.length !== picked.size ? ` · ${usableIds.length} of them are in this catalog` : ""}</div>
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
                {catalogId && !isMatched && <span className={styles.muted} style={{ fontSize: 12 }}>Checking the products against this catalog…</span>}
                <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Product set name
                  <input className={styles.select} value={shownName} onChange={(e) => { setName(e.target.value); setNameTouched(true); }} disabled={saving} placeholder="e.g. Best sellers · Dec 2026" />
                </label>
                {saveError && <div className={styles.error}>Error: {saveError}</div>}
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
                  <button type="button" className={styles.btnSecondary} disabled={saving} onClick={() => setModalOpen(false)}>Cancel</button>
                  <button type="button" className={styles.btnPrimary} disabled={!usableIds.length || !catalogId || !isMatched || !shownName.trim() || saving} onClick={create}>{saving ? "Creating…" : "Create product set"}</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
