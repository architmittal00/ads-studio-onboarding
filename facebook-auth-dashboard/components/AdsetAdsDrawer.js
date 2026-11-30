import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import Loader from "./Loader";
import CopyIdButton from "./CopyIdButton";
import { CloseIcon } from "./icons";
import { humanizeStatus } from "@/lib/insightsMetrics";
import { computeRange } from "@/lib/dateRanges";
import { readExploreInsightsStream } from "@/lib/exploreStream";
import styles from "@/styles/Home.module.css";

// The ads in one ad set, for a recommendation that is about one of them ("Active ads in its ad set: 13"): a side drawer so
// anybody looking at the recommendation can see the other ads it is being compared with, without leaving the page. Reads
// the same way Custom Views does (/api/fb/explore-insights, ad level, narrowed to the ad set), for the last 7 days ending
// yesterday, which is the window the recommendation's own 7-day figures use.
const METRICS = ["spend", "roas", "purchases", "cost_per_purchase"];
const dash = "—";
const nf = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

// adset: { id, name }; highlightAdId: the ad the recommendation is about (marked "This ad").
export default function AdsetAdsDrawer({ adset, accountId, symbol = "₹", timeZone, highlightAdId, onClose }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [filter, setFilter] = useState("active"); // active | all
  const [tick, setTick] = useState(0);
  const range = useMemo(() => computeRange("last_7d", null, null, timeZone), [timeZone]);

  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/fb/explore-insights", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        accountIds: [accountId],
        level: "ad",
        breakdownGroup: "none",
        metricKeys: METRICS,
        customFields: [],
        customMetrics: [],
        customEvents: [],
        includeZeroSpend: true,
        since: range.since,
        until: range.until,
        idFilter: { field: "adsetId", value: String(adset.id) },
      }),
    })
      .then(readExploreInsightsStream)
      .then((json) => {
        if (!cancelled) {
          setRows((json.rows || []).filter((r) => r.entityId));
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err.message || "Request failed");
      });
    return () => {
      cancelled = true;
    };
  }, [adset.id, accountId, range.since, range.until, tick]);

  const all = useMemo(() => [...(rows || [])].sort((a, b) => (b.spend ?? 0) - (a.spend ?? 0)), [rows]);
  const isActive = (r) => r.status === "ACTIVE" || r.status === "IN_PROCESS";
  const activeCount = all.filter(isActive).length;
  const shown = filter === "active" ? all.filter(isActive) : all;
  const totalSpend = all.reduce((t, r) => t + (r.spend || 0), 0);
  const money = (v) => (v == null ? dash : `${symbol}${nf.format(Math.round(v))}`);

  if (typeof document === "undefined") return null;
  return createPortal(
    <div className={styles.drawerOverlay} onClick={onClose}>
      <div className={styles.drawerPanel} onClick={(e) => e.stopPropagation()} style={{ width: "min(760px, 100vw)" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
          <div style={{ minWidth: 0 }}>
            <h2 className={styles.h2} style={{ marginBottom: 2 }}>
              Ads in this ad set
            </h2>
            <p className={styles.sub} style={{ overflowWrap: "anywhere" }}>
              {adset.name || adset.id} · last 7 days ({range.since} → {range.until})
            </p>
          </div>
          <button type="button" className={styles.btnSecondary} onClick={onClose} aria-label="Close" style={{ padding: 6 }}>
            <CloseIcon size={14} />
          </button>
        </div>

        {!rows && !error && <Loader timer label="Reading this ad set's ads…" />}
        {error && (
          <div className={styles.error} style={{ marginTop: 14 }}>
            Couldn&apos;t read the ads: {error}{" "}
            <button type="button" className={styles.btnSecondary} style={{ marginLeft: 8, padding: "2px 8px" }} onClick={() => { setError(null); setTick((n) => n + 1); }}>
              Try again
            </button>
          </div>
        )}

        {rows && (
          <>
            <div style={{ display: "flex", gap: 6, margin: "16px 0 10px", flexWrap: "wrap" }}>
              <button type="button" className={filter === "active" ? styles.btnPrimary : styles.btnSecondary} style={{ padding: "5px 12px" }} onClick={() => setFilter("active")}>
                Active ({activeCount})
              </button>
              <button type="button" className={filter === "all" ? styles.btnPrimary : styles.btnSecondary} style={{ padding: "5px 12px" }} onClick={() => setFilter("all")}>
                All ({all.length})
              </button>
            </div>
            {shown.length === 0 ? (
              <p className={styles.sub}>No {filter === "active" ? "active " : ""}ads found in this ad set.</p>
            ) : (
              <div className={styles.tableScroll} style={{ maxHeight: "none" }}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th style={{ textAlign: "left" }}>Ad</th>
                      <th style={{ textAlign: "right" }}>7d spend</th>
                      <th style={{ textAlign: "right" }}>Share</th>
                      <th style={{ textAlign: "right" }}>ROAS</th>
                      <th style={{ textAlign: "right" }}>Purchases</th>
                      <th style={{ textAlign: "right" }}>CPP</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((r) => {
                      const mine = highlightAdId && String(r.entityId) === String(highlightAdId);
                      return (
                        <tr key={r.entityId} style={mine ? { background: "rgba(var(--purple-rgb), 0.08)" } : undefined}>
                          <td style={{ minWidth: 220, maxWidth: 360 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                              <span style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{r.entityLabel || r.label || r.entityId}</span>
                              {mine && <span className={styles.badgeInfo}>This ad</span>}
                              <CopyIdButton id={String(r.entityId)} />
                            </div>
                            <span className={isActive(r) ? styles.badgeGood : styles.badgeInfo} style={{ marginTop: 4, display: "inline-block" }}>
                              {r.status ? humanizeStatus(r.status) : dash}
                            </span>
                          </td>
                          <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>{money(r.spend)}</td>
                          <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>{totalSpend > 0 && r.spend != null ? `${((r.spend / totalSpend) * 100).toFixed(1)}%` : dash}</td>
                          <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>{typeof r.roas === "number" && r.spend > 0 ? `${r.roas.toFixed(2)}x` : dash}</td>
                          <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>{typeof r.purchases === "number" ? nf.format(Math.round(r.purchases)) : dash}</td>
                          <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>{money(r.cost_per_purchase)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className={styles.muted} style={{ marginTop: 10 }}>
              Share is each ad&apos;s part of everything this ad set spent in the last 7 days (all {all.length} ads, active or not).
            </p>
          </>
        )}
      </div>
    </div>,
    document.body
  );
}
