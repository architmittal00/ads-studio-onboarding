import { parseJsonResponse } from "@/lib/fetchJson";
import { useEffect, useMemo, useState } from "react";
import Loader from "./Loader";
import { CloseIcon } from "./icons";
import { toMajorUnits } from "@/lib/reportShared";
import styles from "@/styles/Home.module.css";
import AdLaunchStatusPicker from "@/components/AdLaunchStatusPicker";
import { track } from "@/lib/analytics";
import { cachedGet, invalidateCachedGets } from "@/lib/cachedGet";
import { isVideoViewGoal } from "@/lib/videoGoals";

// Same formatMoney/budgetLabel shape as components/DuplicateEntityModal.js —
// duplicated rather than imported, since neither of those is exported from
// that file (it only has a default export) and both are tiny/stable enough
// that sharing them isn't worth a new module.
function formatMoney(amount, currency) {
  if (amount == null) return null;
  try {
    return new Intl.NumberFormat("en-IN", { style: "currency", currency: currency || "INR", maximumFractionDigits: 0 }).format(amount);
  } catch {
    return `${amount.toFixed(0)} ${currency || ""}`;
  }
}

function budgetLabel(entity, currency) {
  if (entity.daily_budget) return `${formatMoney(toMajorUnits(entity.daily_budget), currency)}/day`;
  if (entity.lifetime_budget) return `${formatMoney(toMajorUnits(entity.lifetime_budget), currency)} lifetime`;
  return "No budget at this level";
}

// Explore's bulk "Duplicate N Ads" action — the multi-ad, multi-destination
// generalization of components/DuplicateEntityModal.js's single-ad flow.
// Every selected ad is duplicated into every selected destination ad set
// (an N ads × M ad sets cartesian product), each an exact copy created
// paused, via the same /api/fb/duplicate-ad endpoint the single-ad flow
// already uses — called once per (ad, ad set) pair. `ads` is the exact
// `{id, name}` list the caller already has on hand from its own table rows
// (see pages/explore.js's selectedRows), so this never needs to re-fetch
// ad names the way the single-ad modal does (that one also needs the ad's
// creative id up front for its own display; this one doesn't show per-ad
// creative details, so a GET for each ad is extra round trips this skips).
const DUPLICATE_CONCURRENCY = 5;

export default function BulkDuplicateAdsModal({ ads, accountId, currency, onClose }) {
  const [launchStatus, setLaunchStatus] = useState("PAUSED"); // "PAUSED" | "ACTIVE"
  const [step, setStep] = useState("loading"); // loading | error | pick | confirm | submitting | done
  const [loadError, setLoadError] = useState(null);
  const [adsetChoices, setAdsetChoices] = useState([]);
  const [selectedAdsetIds, setSelectedAdsetIds] = useState(() => new Set());
  const [query, setQuery] = useState("");
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [results, setResults] = useState([]);
  // When Meta refuses to reuse an ad's creative for a campaign (its type doesn't suit the objective), the person is asked
  // before a new, simpler creative is made: none | ask | running | declined | done.
  const [fixAsk, setFixAsk] = useState("none");
  // Per-ad name for the copies, keyed by source ad id. Unset = "<original> - Copy".
  const [nameEdits, setNameEdits] = useState({});
  const copyName = (ad) => nameEdits[ad.id] ?? `${ad.name} - Copy`;
  // Whether each selected ad is a video (true / false / null when unknown). A video-views ad set only takes video ads, so
  // those combinations are flagged and skipped instead of failing at Meta.
  const [isVideoById, setIsVideoById] = useState({});
  const [multiVideoById, setMultiVideoById] = useState({}); // ad id -> number of videos in one flexible ad
  useEffect(() => {
    fetch(`/api/fb/ad-media-types?ids=${ads.map((a) => encodeURIComponent(a.id)).join(",")}`)
      .then((res) => res.json())
      .then((json) => { setIsVideoById(json.types || {}); setMultiVideoById(json.multiVideo || {}); })
      .catch(() => {}); // unknown is fine: nothing is skipped, Meta decides
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-time for the ads this modal was opened with
  }, []);

  useEffect(() => {
    function handleKey(e) {
      if (e.key === "Escape" && step !== "submitting") onClose();
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [step, onClose]);

  useEffect(() => {
    cachedGet(`/api/fb/adsets-list?accountId=${encodeURIComponent(accountId)}`)
      .then((json) => {
        if (json.error) {
          setLoadError(json.error);
          setStep("error");
          return;
        }
        setAdsetChoices(json.adsets || []);
        setStep("pick");
      })
      .catch((err) => {
        setLoadError(err.message);
        setStep("error");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-time load for the exact account this modal was opened for
  }, []);

  const filteredAdsets = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return adsetChoices;
    return adsetChoices.filter((a) => a.name.toLowerCase().includes(q) || a.campaign?.name?.toLowerCase().includes(q));
  }, [adsetChoices, query]);

  function toggleAdset(id) {
    setSelectedAdsetIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const selectedAdsets = adsetChoices.filter((a) => selectedAdsetIds.has(a.id));
  const allPairs = ads.flatMap((ad) => selectedAdsets.map((adset) => ({ ad, adset })));
  // A flexible ad with several videos is not skipped: Meta refuses it in a video-only campaign and the person is then offered a single-video copy.
  const cannotPair = (ad, adset) => isVideoViewGoal(adset.optimization_goal) && isVideoById[ad.id] === false && !multiVideoById[ad.id];
  const multiVideoAds = ads.filter((a) => multiVideoById[a.id]);
  const pairsToRun = allPairs.filter(({ ad, adset }) => !cannotPair(ad, adset));
  const skippedPairs = allPairs.filter(({ ad, adset }) => cannotPair(ad, adset));
  const hasNonVideo = ads.some((a) => isVideoById[a.id] === false);
  const totalPairs = pairsToRun.length;

  async function submit() {
    if (selectedAdsets.length === 0) return;
    track("bulk_duplicate_ads_started", { ad_count: ads.length, adset_count: selectedAdsets.length });
    setStep("submitting");
    setProgress({ done: 0, total: totalPairs });
    const pairs = pairsToRun;
    const collected = new Array(pairs.length);
    // A small worker pool (same shape as Copy Ads' own concurrent copy) —
    // fast enough for N x M batches without firing every call at the ad
    // account's Graph rate limit at once.
    let next = 0;
    async function worker() {
      while (next < pairs.length) {
        const i = next++;
        const { ad, adset } = pairs[i];
        try {
          const res = await fetch("/api/fb/duplicate-ad", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ accountId, sourceAdId: ad.id, destinationAdsetId: adset.id, name: copyName(ad).trim() || `${ad.name} - Copy`, status: launchStatus }),
          });
          const json = await parseJsonResponse(res).catch((e) => ({ error: e.message }));
          if (res.status === 409 && json.needsNewCreative) {
            collected[i] = {
              adName: ad.name, adsetName: adset.name, success: false, error: json.error,
              needsNew: true, canRebuild: !!json.canRebuild, reason: json.reason, plan: json.plan,
              adId: ad.id, adsetId: adset.id, copyName: copyName(ad).trim() || `${ad.name} - Copy`,
            };
          } else {
            collected[i] = { adName: ad.name, adsetName: adset.name, success: res.ok && !!json.success, error: res.ok ? null : json.error || `Request failed (${res.status})` };
          }
        } catch (err) {
          collected[i] = { adName: ad.name, adsetName: adset.name, success: false, error: err.message };
        }
        setProgress((p) => ({ ...p, done: p.done + 1 }));
      }
    }
    await Promise.all(Array.from({ length: Math.min(DUPLICATE_CONCURRENCY, pairs.length) }, worker));
    setResults(collected);
    setFixAsk(collected.some((r) => r?.needsNew && r.canRebuild) ? "ask" : "none");
    invalidateCachedGets();
      setStep("done");
  }

  // The person said yes: make one new creative per ad that Meta refused and add the copies with it (an ad copied to several
  // ad sets shares the one new creative).
  async function applyNewCreatives() {
    setFixAsk("running");
    const todo = results.map((r, i) => ({ r, i })).filter(({ r }) => r.needsNew && r.canRebuild);
    track("duplicate_ads_new_creative_confirmed", { ads: new Set(todo.map((t) => t.r.adId)).size, copies: todo.length });
    const byAd = new Map();
    for (const t of todo) byAd.set(t.r.adId, [...(byAd.get(t.r.adId) || []), t]);
    const groups = Array.from(byAd.values());
    const next = results.slice();
    setProgress({ done: 0, total: todo.length });
    let g = 0;
    async function worker() {
      while (g < groups.length) {
        const group = groups[g++];
        let newId = null;
        for (const { r, i } of group) {
          try {
            const res = await fetch("/api/fb/duplicate-ad", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ accountId, sourceAdId: r.adId, destinationAdsetId: r.adsetId, name: r.copyName, status: launchStatus, ...(newId ? { reuseCreativeId: newId } : { newCreative: true }) }),
            });
            const json = await parseJsonResponse(res).catch((e) => ({ error: e.message }));
            if (res.ok && json.success) {
              newId = newId || json.newCreativeId || null;
              next[i] = { adName: r.adName, adsetName: r.adsetName, success: true, error: null, newCreative: true };
            } else {
              next[i] = { ...r, needsNew: false, canRebuild: false, error: json.error || `Request failed (${res.status})` };
            }
          } catch (err) {
            next[i] = { ...r, needsNew: false, canRebuild: false, error: err.message };
          }
          setProgress((p) => ({ ...p, done: p.done + 1 }));
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, groups.length) }, worker));
    setResults(next);
    invalidateCachedGets();
    setFixAsk("done");
  }

  const failedResults = results.filter((r) => !r.success);

  return (
    <div
      onClick={step === "submitting" ? undefined : onClose}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,.65)",
        backdropFilter: "blur(6px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 800,
        padding: 24,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={styles.card}
        style={{ background: "var(--bg)", width: "min(520px, 100%)", maxHeight: "85vh", overflowY: "auto", display: "flex", flexDirection: "column" }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 4 }}>
          <div>
            <h2 className={styles.h2} style={{ marginBottom: 2 }}>
              {step === "pick" ? "Choose destination ad sets" : `Duplicate ${ads.length === 1 ? "ad" : `${ads.length} ads`}`}
            </h2>
            <p className={styles.sub}>
              {ads.length === 1 ? ads[0].name : `${ads.length} ads selected`}
            </p>
          </div>
          <button type="button" onClick={onClose} disabled={step === "submitting"} aria-label="Close" className={styles.btnSecondary} style={{ padding: 6 }}>
            <CloseIcon size={14} />
          </button>
        </div>

        {step === "loading" && (
          <div style={{ marginTop: 16 }}>
            <Loader label="Loading ad sets…" />
          </div>
        )}

        {step === "error" && (
          <div className={styles.error} style={{ marginTop: 16 }}>
            {loadError}
          </div>
        )}

        {step === "pick" && (
          <div style={{ marginTop: 16 }}>
            <input
              type="text"
              autoFocus
              className={styles.select}
              style={{ width: "100%", marginBottom: 10 }}
              placeholder="Search ad sets or campaigns…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {filteredAdsets.length === 0 ? (
              <p className={styles.sub}>No ad sets found on this account.</p>
            ) : (
              <div style={{ border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden", maxHeight: 320, overflowY: "auto" }}>
                {filteredAdsets.map((a) => (
                  <label
                    key={a.id}
                    style={{
                      padding: "10px 14px",
                      borderBottom: "1px solid var(--border)",
                      cursor: "pointer",
                      display: "flex",
                      gap: 10,
                      alignItems: "center",
                    }}
                  >
                    <input type="checkbox" checked={selectedAdsetIds.has(a.id)} onChange={() => toggleAdset(a.id)} />
                    <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 600, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.name}</div>
                      <span className={styles.muted}>
                        {a.campaign?.name ? `${a.campaign.name} · ` : ""}
                        {budgetLabel(a, currency)}
                      </span>
                    </div>
                    {hasNonVideo && isVideoViewGoal(a.optimization_goal) && (
                      <span className={styles.badgeWarn} style={{ flexShrink: 0 }} title="This ad set optimizes for video views, which only takes single-video ads. Ads that aren't exactly one video (images, carousels, flexible ads with several videos) are skipped here.">
                        Single-video ads only
                      </span>
                    )}
                    <span className={styles.badgeInfo} style={{ flexShrink: 0 }}>
                      {a.status}
                    </span>
                  </label>
                ))}
              </div>
            )}
            {selectedAdsetIds.size > 0 && (
              <p className={styles.sub} style={{ marginTop: 10 }}>
                {selectedAdsetIds.size} ad set{selectedAdsetIds.size === 1 ? "" : "s"} selected — {ads.length} × {selectedAdsetIds.size} ={" "}
                {ads.length * selectedAdsetIds.size} new ad{ads.length * selectedAdsetIds.size === 1 ? "" : "s"}
                {skippedPairs.length > 0 ? ` (${skippedPairs.length} of them can't be made: see the next step)` : ""}.
              </p>
            )}
          </div>
        )}

        {step === "confirm" && (
          <div style={{ marginTop: 16 }}>
            {skippedPairs.length > 0 && (
              <div className={styles.error} style={{ marginBottom: 12, fontSize: 12.5 }}>
                <strong>{skippedPairs.length} combination{skippedPairs.length === 1 ? "" : "s"} will be skipped.</strong> A video-views (ThruPlay) ad set only takes video ads, and these ads aren&apos;t videos:
                <ul style={{ margin: "4px 0 0 16px", padding: 0 }}>
                  {[...new Set(skippedPairs.map(({ adset }) => adset.name))].slice(0, 5).map((n) => (
                    <li key={n}>
                      {n}: {[...new Set(skippedPairs.filter(({ adset }) => adset.name === n).map(({ ad }) => ad.name))].slice(0, 3).join(", ")}
                    </li>
                  ))}
                </ul>
                {totalPairs === 0 ? " Nothing is left to duplicate: go back and pick another ad set or a video ad." : ""}
              </div>
            )}
            {multiVideoAds.length > 0 && (
              <div className={styles.badgeInfo} style={{ display: "block", marginBottom: 12, fontSize: 12.5, padding: "8px 10px", whiteSpace: "normal" }}>
                <strong>{multiVideoAds.map((a) => a.name).slice(0, 2).join(", ")}</strong> {multiVideoAds.length === 1 ? "holds" : "hold"} several videos in one flexible ad. A Video views campaign only takes a single video, so if Meta refuses it you will be asked whether to make a single-video copy (the first video with the first text, headline, button and link) before anything is created.
              </div>
            )}
            <p className={styles.sub}>
              This creates <strong style={{ color: "var(--t1)" }}>{totalPairs}</strong> new ad{totalPairs === 1 ? "" : "s"} — {ads.length === 1 ? "the selected ad" : `each of the ${ads.length} selected ads`}, duplicated (same creative, reused by id, so partnership ads copy correctly too) into {selectedAdsets.length === 1 ? "the selected ad set" : `each of the ${selectedAdsets.length} selected ad sets`} below.
              {selectedAdsets.length > 1 && " Every copy of an ad gets the same name."}
            </p>
            <AdLaunchStatusPicker value={launchStatus} onChange={setLaunchStatus} plural />
            <div style={{ display: "flex", gap: 16, marginTop: 14, flexWrap: "wrap" }}>
              <div style={{ flex: 1, minWidth: 180 }}>
                <p className={styles.muted} style={{ marginBottom: 6 }}>
                  Name of the new {ads.length === 1 ? "ad" : "ads"}
                </p>
                <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 200, overflowY: "auto" }}>
                  {ads.map((ad) => (
                    <input
                      key={ad.id}
                      type="text"
                      className={styles.select}
                      style={{ width: "100%" }}
                      title={`Copy of: ${ad.name}`}
                      value={copyName(ad)}
                      onChange={(e) => setNameEdits((prev) => ({ ...prev, [ad.id]: e.target.value }))}
                    />
                  ))}
                </div>
              </div>
              <div style={{ flex: 1, minWidth: 180 }}>
                <p className={styles.muted} style={{ marginBottom: 6 }}>
                  Destination ad sets
                </p>
                <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 160, overflowY: "auto" }}>
                  {selectedAdsets.map((a) => (
                    <span key={a.id} className={styles.sub} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {a.name}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {step === "submitting" && (
          <div style={{ marginTop: 16 }}>
            <Loader label={`Duplicating ${progress.done} of ${progress.total}…`} />
          </div>
        )}

        {step === "done" && (
          <div style={{ marginTop: 16 }}>
            <p style={{ fontWeight: 600, marginBottom: 4 }}>
              {(fixAsk === "ask" || fixAsk === "running") && results.some((r) => r.needsNew && r.canRebuild)
                ? (fixAsk === "running" ? "Creating the new creative and adding the ad…" : `${results.filter((r) => r.success).length} of ${results.length} duplicated so far.`)
                : failedResults.length === 0
                ? `All ${results.length} duplicated successfully.`
                : `${results.length - failedResults.length} of ${results.length} duplicated successfully.`}
            </p>
            <p className={styles.sub}>
              {launchStatus === "ACTIVE"
                ? "Every new ad was created active and can start delivering once Meta approves it."
                : "Every new ad was created paused — review them in Ads Manager before activating."}
              {results.some((r) => r.newCreative) ? ` ${results.filter((r) => r.newCreative).length} of them use a new creative made for the campaign.` : ""}
            </p>
            {fixAsk === "ask" && (
              <div className={styles.card} style={{ marginTop: 12, border: "1px solid var(--border)" }}>
                <p style={{ fontWeight: 600, marginBottom: 6 }}>
                  {results.filter((r) => r.needsNew && r.canRebuild).length} ad{results.filter((r) => r.needsNew && r.canRebuild).length === 1 ? "" : "s"} can&apos;t be added as they are
                </p>
                <ul style={{ margin: "0 0 8px 16px", padding: 0, fontSize: 12.5 }}>
                  {[...new Set(results.filter((r) => r.needsNew && r.canRebuild).map((r) => r.reason))].slice(0, 3).map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
                <p className={styles.sub} style={{ marginBottom: 10 }}>
                  I can create a new creative for {results.filter((r) => r.needsNew && r.canRebuild).length === 1 ? "it" : "them"}: {results.find((r) => r.needsNew && r.canRebuild)?.plan}. The original ad is not changed. Should I create the new creative and add the ad{results.filter((r) => r.needsNew && r.canRebuild).length === 1 ? "" : "s"}?
                </p>
                <div style={{ display: "flex", gap: 10 }}>
                  <button type="button" className={styles.btnPrimary} onClick={applyNewCreatives}>
                    Yes, create a new creative
                  </button>
                  <button type="button" className={styles.btnSecondary} onClick={() => setFixAsk("declined")}>
                    No, leave them
                  </button>
                </div>
              </div>
            )}
            {fixAsk === "running" && (
              <div style={{ marginTop: 12 }}>
                <Loader label={`Creating new creatives and adding the ads… ${progress.done} of ${progress.total}`} />
              </div>
            )}
            {failedResults.length > 0 && (
              <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 6, maxHeight: 200, overflowY: "auto" }}>
                {failedResults.filter((r) => !((fixAsk === "ask" || fixAsk === "running") && r.needsNew && r.canRebuild)).map((r, i) => (
                  <div key={i} className={styles.error} style={{ fontSize: 12.5 }}>
                    {r.adName} → {r.adsetName}: {r.error}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {step === "pick" && (
          <div style={{ display: "flex", gap: 10, marginTop: 18, justifyContent: "flex-end" }}>
            <button type="button" className={styles.btnSecondary} onClick={onClose}>
              Cancel
            </button>
            <button type="button" className={styles.btnPrimary} onClick={() => setStep("confirm")} disabled={selectedAdsetIds.size === 0}>
              Next
            </button>
          </div>
        )}
        {step === "confirm" && (
          <div style={{ display: "flex", gap: 10, marginTop: 18, justifyContent: "flex-end" }}>
            <button type="button" className={styles.btnSecondary} onClick={() => setStep("pick")}>
              Back
            </button>
            <button type="button" className={styles.btnPrimary} onClick={submit} disabled={totalPairs === 0}>
              Duplicate {totalPairs} Ad{totalPairs === 1 ? "" : "s"}
            </button>
          </div>
        )}
        {step === "error" && (
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 18 }}>
            <button type="button" className={styles.btnSecondary} onClick={onClose}>
              Close
            </button>
          </div>
        )}
        {step === "done" && (
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 18 }}>
            <button type="button" className={styles.btnPrimary} onClick={onClose}>
              Done
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
