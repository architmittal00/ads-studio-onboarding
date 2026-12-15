import { useEffect, useMemo, useState } from "react";
import styles from "@/styles/Home.module.css";
import Loader from "@/components/Loader";
import { track } from "@/lib/analytics";

// Explore's Product level: what the catalog says about the products in the table (image, which ones are real catalog products),
// and the floating "Create product set" button with its pop-up. The table itself is the normal Explore result (level "product").

// Catalog lookups take several seconds (they walk the business's catalogs), so each account's list is kept for the session.
const catalogMemo = new Map();

async function launchAd(action, { method = "GET", params = {}, body } = {}) {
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

/** The catalogs of the account and, for the chosen one, which product ids of the result are catalog products (`info`: product id -> catalog row with image and retailerId). */
export function useProductCatalog({ enabled, accountId, since, until }) {
  const [full, setFull] = useState({ loading: false, list: [], error: "" }); // the business's catalogs: slow (hundreds), only feeds the pop-up's dropdown
  const [override, setOverride] = useState(""); // a catalog the person chose in the pop-up
  const [auto, setAuto] = useState(null); // the catalog the account's ads use, found by the server together with the product check
  const [matched, setMatched] = useState({ loading: false, info: new Map(), done: false, error: "" });
  const on = enabled && !!accountId;

  useEffect(() => { setOverride(""); setAuto(null); }, [accountId]);

  useEffect(() => {
    if (!on) return;
    let live = true;
    const known = catalogMemo.get(accountId);
    if (known) { setFull({ loading: false, list: known, error: "" }); return; }
    setFull({ loading: true, list: [], error: "" });
    launchAd("catalogs", { params: { account: accountId } })
      .then((list) => { catalogMemo.set(accountId, list || []); if (live) setFull({ loading: false, list: list || [], error: "" }); })
      .catch((e) => live && setFull({ loading: false, list: [], error: e.message }));
    return () => { live = false; };
  }, [on, accountId]);

  // One call checks the products and (without a chosen catalog) also finds the catalog the account's ads use, in parallel.
  useEffect(() => {
    if (!on || !since || !until) { setMatched({ loading: false, info: new Map(), done: false, error: "" }); return; }
    let live = true;
    setMatched((p) => ({ ...p, loading: true, done: false, error: "" }));
    launchAd("product-performance", { params: { account: accountId, all: "1", since, until, ...(override ? { catalog: override } : { auto: "1" }) } })
      .then((d) => {
        if (!live) return;
        if (!override) setAuto(d?.catalog || null);
        setMatched({ loading: false, info: new Map((d?.rows || []).map((r) => [r.key || r.id, r])), done: !!(override || d?.catalog), error: "" });
        if (!override && !d?.catalog) setMatched((p) => ({ ...p, error: "No catalog is used by this account's ads" }));
      })
      .catch((e) => live && setMatched({ loading: false, info: new Map(), done: false, error: e.message }));
    return () => { live = false; };
  }, [on, accountId, override, since, until]);

  const catalogId = override || auto?.id || "";
  const list = full.list.length ? full.list : auto ? [{ id: auto.id, name: auto.name, relevance: "USED" }] : [];
  return { catalogs: { loading: full.loading && !list.length, list, error: full.error }, catalogId, setCatalogId: setOverride, info: matched.info, matching: matched.loading, done: matched.done, error: matched.error };
}

/** Floating "Create product set" button (shown while products are ticked) and the pop-up with the catalog choice and the set name. */
export function CreateProductSetFab({ selectedIds, catalog, accountName, since, until, onDone }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [made, setMade] = useState(null);

  const ids = useMemo(() => [...selectedIds], [selectedIds]);
  const usable = useMemo(() => ids.map((id) => catalog.info.get(id)).filter((r) => r?.inCatalog && r.retailerId).map((r) => r.retailerId), [ids, catalog.info]);
  const suggested = ids.length ? `Product set · ${since} to ${until} · ${ids.length} products` : "";
  const shownName = nameTouched ? name : suggested;

  const create = async () => {
    setSaving(true); setError("");
    try {
      const r = await launchAd("create-product-set", { method: "POST", body: { catalog: catalog.catalogId, name: shownName, retailerIds: usable } });
      setMade(r);
      track("product_set_created", { count: r.count, preset: "manual", source: "explore" });
    } catch (e) { setError(e.message); } finally { setSaving(false); }
  };

  if (!ids.length && !open) return null;
  return (
    <>
      {ids.length > 0 && !open && (
        <button
          type="button"
          className={styles.btnPrimary}
          onClick={() => { setMade(null); setError(""); setOpen(true); }}
          style={{ position: "fixed", left: "50%", transform: "translateX(-50%)", bottom: 28, zIndex: 700, borderRadius: 999, padding: "14px 22px", boxShadow: "0 8px 24px rgba(0,0,0,.28)", fontWeight: 700 }}
        >
          Create product set · {ids.length}
        </button>
      )}
      {open && (
        <div onClick={saving ? undefined : () => setOpen(false)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 900, padding: 16 }}>
          <div role="dialog" aria-label="Create product set" onClick={(e) => e.stopPropagation()} style={{ background: "var(--bg)", color: "var(--t1)", border: "1px solid var(--border)", borderRadius: 14, padding: 22, width: "min(480px, 100%)", display: "flex", flexDirection: "column", gap: 14, maxHeight: "90vh", overflow: "auto" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong style={{ fontSize: 16 }}>Create product set</strong>
              <button type="button" className={styles.btnSecondary} disabled={saving} onClick={() => setOpen(false)} aria-label="Close">✕</button>
            </div>
            {made ? (
              <>
                <div style={{ fontSize: 13 }}>
                  Created “{made.name}” with {made.count} products. Use it from <a href="/catalog-ads" style={{ color: "var(--purple)", fontWeight: 700 }}>Catalog Ads</a> when you add a catalog ad.
                </div>
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button type="button" className={styles.btnPrimary} onClick={() => { setOpen(false); setNameTouched(false); onDone?.(); }}>Done</button>
                </div>
              </>
            ) : (
              <>
                <div className={styles.muted} style={{ fontSize: 13 }}>{ids.length} products selected{catalog.done && usable.length !== ids.length ? ` · ${usable.length} of them are products in this catalog` : ""}</div>
                <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Catalog
                  {catalog.catalogs.list.length > 0 ? (
                    <select className={styles.select} value={catalog.catalogId} onChange={(e) => catalog.setCatalogId(e.target.value)} disabled={saving}>
                      {catalog.catalogs.list.map((c) => <option key={c.id} value={c.id}>{c.name}{c.product_count != null ? ` (${c.product_count.toLocaleString("en-IN")} products)` : ""}</option>)}
                    </select>
                  ) : (
                    <span className={styles.muted} style={{ fontWeight: 400 }}>{catalog.catalogs.loading ? "Looking up catalogs…" : `No catalog found for ${accountName || "this account"}, so a product set can't be created.`}</span>
                  )}
                </label>
                {catalog.catalogId && !catalog.done && !catalog.error && <Loader inline label="Checking the products against this catalog…" />}
                {catalog.error && <div className={styles.error}>Couldn't check the catalog: {catalog.error}</div>}
                <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Product set name
                  <input className={styles.select} value={shownName} onChange={(e) => { setName(e.target.value); setNameTouched(true); }} disabled={saving} placeholder="e.g. Hair colour products · Dec 2026" />
                </label>
                {error && <div className={styles.error}>Error: {error}</div>}
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
                  <button type="button" className={styles.btnSecondary} disabled={saving} onClick={() => setOpen(false)}>Cancel</button>
                  <button type="button" className={styles.btnPrimary} disabled={!usable.length || !catalog.catalogId || !catalog.done || !shownName.trim() || saving} onClick={create}>{saving ? "Creating…" : "Create product set"}</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
