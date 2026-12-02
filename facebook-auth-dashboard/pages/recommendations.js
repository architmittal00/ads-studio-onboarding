import Head from "next/head";
import { getServerSession } from "next-auth/next";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { authOptions } from "./api/auth/[...nextauth]";
import { publicSession } from "@/lib/publicSession";
import Layout from "@/components/Layout";
import ViewTabs from "@/components/ViewTabs";
import AccountSelect from "@/components/AccountSelect";
import RecBoard, { RecSummary, DOMINANT_SHARE } from "@/components/rules/RecBoard";
import FlagCards from "@/components/rules/FlagCards";
import { MobileContextBar, MobileIconBtn, MobileChips, PickerSheet } from "@/components/mobile/MobileChrome";
import { useIsMobile } from "@/lib/useIsMobile";
import BulkRuleActionModal from "@/components/rules/BulkRuleActionModal";
import LabeledPill from "@/components/LabeledPill";
import RuleActionModal from "@/components/rules/RuleActionModal";
import CreativeLightbox from "@/components/CreativeLightbox";
import EntityInvestigateDrawer from "@/components/EntityInvestigateDrawer";
import RuleCheckProgress from "@/components/rules/RuleCheckProgress";
import { RefreshIcon } from "@/components/icons";
import { useAccounts } from "@/components/AccountProvider";
import { fetchWithTimeout, parseJsonResponse, withNetworkRetry } from "@/lib/fetchJson";
import { getCachedEntry, setCachedEntry, formatAge } from "@/lib/clientCache";
import { clearRuleCaches } from "@/lib/rules/useRuleAttention";
import { ownerKey, useRuleCacheOwner } from "@/lib/rules/ruleCacheOwner";
import { readView, saveView } from "@/lib/userViews";
import { computeRange } from "@/lib/dateRanges";
import { readExploreInsightsStream } from "@/lib/exploreStream";
import { loadCreativePool, prefetchPushData, setCreativePoolUser } from "@/lib/rules/creativePool";
import styles from "@/styles/Home.module.css";

// A finished check is saved in the browser for 30 minutes (shared cache, survives reloads), so
// coming back or switching accounts doesn't re-run a heavy check; "Hard refresh" re-runs it now.
const CACHE_MS = 30 * 60 * 1000;
const cacheKey = (owner, accountId) => `rules-check:${owner}${accountId}`;
// Ad creative thumbnails already fetched, by ad id (null = the ad has none).
const thumbCache = new Map();

const BULK_ACTIONS = [
  { action: "PAUSE_AD", color: "var(--red)", label: (n) => `Pause ${n} ad${n === 1 ? "" : "s"}` },
  { action: "INCREASE_BUDGET", color: "var(--green)", label: (n) => `Increase ${n} budget${n === 1 ? "" : "s"}` },
  { action: "DECREASE_BUDGET", color: "var(--amber)", label: (n) => `Decrease ${n} budget${n === 1 ? "" : "s"}` },
];

const FILTERS = [
  { key: "all", label: "All flagged" },
  { key: "INCREASE_BUDGET", label: "Increase budget", color: "var(--green)" },
  { key: "DECREASE_BUDGET", label: "Decrease budget", color: "var(--amber)" },
  { key: "PAUSE_AD", label: "Pause ads", color: "var(--red)" },
  { key: "ADD_CREATIVE", label: "Add a creative", color: "var(--blue)" },
  { key: "NOTE", label: "From your rules", color: "var(--blue)" },
];

// ₹27.8L, ₹1.02Cr — short money for phone tiles.
function compactMoney(v, symbol) {
  return v == null ? "—" : `${symbol}${new Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 1 }).format(v)}`;
}

function money(v, symbol) {
  return v == null ? "—" : `${symbol}${Math.round(v).toLocaleString("en-IN")}`;
}

export default function Recommendations() {
  return (
    <Layout>
      <Head>
        <title>Recommendations · Facebook Auth Dashboard</title>
      </Head>
      <RecommendationTabs />
    </Layout>
  );
}

const newTabId = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// Several recommendation views open at once, like Custom Views' tabs: each tab has its own ad account,
// filter, ticked rows and results, and keeps them while you look at another tab. A tab's check only starts
// the first time it is shown. The tab list (accounts, names, which one is open) is remembered in this browser.
function RecommendationTabs() {
  const { adAccounts, selectedAccountId, setSelectedAccountId } = useAccounts();
  const [tabs, setTabs] = useState(() => [{ id: "t1", accountId: null, name: "" }]);
  const [activeId, setActiveId] = useState("t1");
  const [visited, setVisited] = useState(() => new Set(["t1"])); // tabs shown at least once stay mounted
  const [loadingIds, setLoadingIds] = useState(() => new Set());
  // The saved tabs are read after the first render (localStorage is not there during server render). Until then no
  // tab is mounted: the first render only knows the app-wide account, and a check started for that one (possibly not
  // the account this tab was saved with) would race the real one.
  const [tabsRestored, setTabsRestored] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- restores the saved tabs once in the browser (not available during server render), and marks that done
    setTabsRestored(true);
    try {
      const saved = readView("recs_tabs");
      if (!saved?.tabs?.length) return;
      const restored = saved.tabs.map((t) => ({ id: String(t.id), accountId: t.accountId || null, name: t.name || "" }));
      const active = restored.some((t) => t.id === saved.activeId) ? saved.activeId : restored[0].id;
      setTabs(restored);
      setActiveId(active);
      setVisited(new Set([active]));
    } catch {}
  }, []);
  useEffect(() => {
    // Saved in this browser and, when signed in with Google, to the person's account (lib/userViews.js).
    saveView("recs_tabs", { activeId, tabs });
  }, [tabs, activeId]);

  // A tab opened before the accounts loaded has no account yet; pin it to the app-wide pick once there is
  // one, so changing the account in another tab later never moves it.
  useEffect(() => {
    if (!selectedAccountId) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- pins an unset tab to the account that was selected when it loaded
    setTabs((prev) => (prev.some((t) => !t.accountId) ? prev.map((t) => (t.accountId ? t : { ...t, accountId: selectedAccountId })) : prev));
  }, [selectedAccountId, tabs.length]);

  const accountIdOf = (tab) => tab.accountId || selectedAccountId;
  const titleOf = (tab, i) => tab.name || adAccounts.find((a) => a.id === accountIdOf(tab))?.name || `Tab ${i + 1}`;

  function select(id) {
    setActiveId(id);
    setVisited((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
  }
  function add() {
    // Starts on the account of the tab you are looking at (instant, the result is saved); change it from there.
    const from = tabs.find((t) => t.id === activeId);
    const tab = { id: newTabId(), accountId: from ? accountIdOf(from) : selectedAccountId, name: "" };
    setTabs((prev) => [...prev, tab]);
    select(tab.id);
  }
  function close(id) {
    if (tabs.length <= 1) return;
    const idx = tabs.findIndex((t) => t.id === id);
    const next = tabs.filter((t) => t.id !== id);
    setTabs(next);
    setVisited((prev) => {
      const v = new Set(prev);
      v.delete(id);
      return v;
    });
    if (id === activeId) select(next[Math.max(0, idx - 1)].id);
  }
  const setTabLoading = useCallback((id, on) => {
    setLoadingIds((prev) => {
      if (prev.has(id) === on) return prev;
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  return (
    <div className={styles.page}>
      {/* minWidth 0: .page is a flex row, and without it the sideways-scrolling tiles/chips inside make this column as wide as their content (the whole page then scrolls sideways on a phone). */}
      <main className={styles.main} style={{ maxWidth: 1600, margin: "0 auto", minWidth: 0 }}>
        <ViewTabs
          tabs={tabs.map((t, i) => ({ id: t.id, title: titleOf(t, i), loading: loadingIds.has(t.id) }))}
          activeId={activeId}
          onSelect={select}
          onAdd={add}
          onClose={close}
          onRename={(id, name) => setTabs((prev) => prev.map((t) => (t.id === id ? { ...t, name } : t)))}
          addTitle="New recommendations tab"
          sticky={false}
        />
        {tabsRestored && tabs.map((t) =>
          visited.has(t.id) || t.id === activeId ? (
            <div key={t.id} hidden={t.id !== activeId} style={{ display: t.id === activeId ? "flex" : "none", flexDirection: "column", gap: 14, minWidth: 0 }}>
              <RulesContent
                accountId={accountIdOf(t)}
                onAccountChange={(id) => {
                  setTabs((prev) => prev.map((x) => (x.id === t.id ? { ...x, accountId: id } : x)));
                  setSelectedAccountId(id);
                }}
                tabId={t.id}
                onLoadingChange={setTabLoading}
              />
            </div>
          ) : null
        )}
      </main>
    </div>
  );
}

function RulesContent({ tabId, accountId: selectedAccountId, onAccountChange: setSelectedAccountId, onLoadingChange }) {
  const { known: sessionKnown, owner } = useRuleCacheOwner(); // saved check results are scoped to the signed-in person
  const { adAccounts, accountsLoading } = useAccounts();
  const [result, setResult] = useState(null);
  // Ad sets that just got new ads from a pause card: their "Add a creative" card is hidden until the next fresh read
  // (the 24-hour new-ad check then keeps it away on its own).
  const [hiddenAdsets, setHiddenAdsets] = useState(() => new Set());
  const onAdsPushed = useCallback((adsetId, source) => {
    if (source === "pause_card") setHiddenAdsets((prev) => new Set(prev).add(adsetId));
  }, []);
  const [loading, setLoading] = useState(false);
  // True while the 48-hour budget cool-down is still being read: the flags are on screen already, but budget
  // suggestions may still move to "Held back", so their buttons wait.
  const [heldPending, setHeldPending] = useState(false);
  const [error, setError] = useState(null);
  const [filter, setFilter] = useState("all");
  const [applied, setApplied] = useState({}); // flag key -> short outcome text
  const [acting, setActing] = useState(null);
  const [showRules, setShowRules] = useState(false);
  const [selected, setSelected] = useState(() => new Set()); // flag keys ticked for a bulk action
  const [bulk, setBulk] = useState(null); // { action, flags } while the bulk confirm window is open
  const [savedNote, setSavedNote] = useState(null); // e.g. "saved 12 minutes ago" when the shown result came from the cache
  const [steps, setSteps] = useState({}); // check step id -> { done, detail }
  const [retryNote, setRetryNote] = useState(null); // shown in the loader while a dropped connection is retried
  const [thumbs, setThumbs] = useState({}); // ad id -> { thumbnailUrl, isVideo } | null once loaded
  const [lightboxItem, setLightboxItem] = useState(null);

  useEffect(() => {
    onLoadingChange?.(tabId, loading);
  }, [loading, tabId, onLoadingChange]);

  // The account this tab shows right now; a check that finishes for any other account must not touch the screen.
  const accountRef = useRef(selectedAccountId);
  useEffect(() => {
    accountRef.current = selectedAccountId;
  }, [selectedAccountId]);

  const isMobile = useIsMobile();
  const [pickingAccount, setPickingAccount] = useState(false);
  const selectedAccount = adAccounts.find((a) => a.id === selectedAccountId);
  const tz = selectedAccount?.timezone_name;

  async function run(accountId, force = false) {
    if (!accountId) return;
    // Captured now: if the signed-in person changes while this check runs, its answer is dropped, not saved under the new person.
    const runOwner = owner;
    const cached = force ? null : getCachedEntry(cacheKey(runOwner, accountId), CACHE_MS);
    if (cached) {
      setResult(cached.data);
      setSavedNote(formatAge(Date.now() - cached.fetchedAt));
      setApplied({});
      setSelected(new Set());
      setError(null);
      setHeldPending(false);
      return;
    }
    setSavedNote(null);
    setHeldPending(false);
    setLoading(true);
    setError(null);
    setResult(null);
    setHiddenAdsets(new Set());
    const stale = () => accountRef.current !== accountId || ownerKey() !== runOwner; // the tab moved to another account, or another person signed in
    try {
      setRetryNote(null);
      // The check streams for up to a minute, so the connection can drop mid-way; that is retried a couple
      // of times (a failure the server itself reports is not).
      const json = await withNetworkRetry(
        async () => {
          setSteps({});
          const res = await fetchWithTimeout(`/api/fb/rules/check?accountId=${encodeURIComponent(accountId)}&stream=1${tz ? `&tz=${encodeURIComponent(tz)}` : ""}`, {}, 130000);
          if (!res.ok || !res.body) {
            const failed = await parseJsonResponse(res).catch(() => ({}));
            throw Object.assign(new Error(failed.error || `Request failed (${res.status})`), { noRetry: res.status < 500 || res.status === 504 });
          }
          // Progress arrives as one JSON object per line; the last one is the result (or an error).
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          let result = null;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop();
            for (const line of lines) {
              if (!line.trim()) continue;
              const event = JSON.parse(line);
              if (stale()) continue;
              if (event.type === "step" && !event.pending) setSteps((prev) => ({ ...prev, [event.id]: { done: true, detail: event.detail } }));
              else if (event.type === "partial") {
                // The flags without the 48-hour cool-down: show them now, the final result follows.
                setResult(event.data);
                setApplied({});
                setSelected(new Set());
                setHeldPending(true);
                setLoading(false);
              } else if (event.type === "error") throw Object.assign(new Error(event.error), { noRetry: true });
              else if (event.type === "result") result = event.data;
            }
          }
          if (!result) throw Object.assign(new Error("The check ended before finishing — please hard refresh."), { retryable: true });
          return result;
        },
        { retries: 2, onRetry: (n) => setRetryNote(`Connection dropped — retrying (${n}/2)…`) }
      );
      // A result missing its 48-hour cool-down check isn't worth keeping for half an hour.
      if (json.heldChecked && ownerKey() === runOwner) setCachedEntry(cacheKey(runOwner, accountId), json, { prefix: "rules-check:", maxEntriesForPrefix: 15 });
      if (stale()) return; // still cached for that account above, just not shown here
      setApplied({});
      setSelected(new Set());
      setResult(json);
    } catch (err) {
      if (!stale()) setError(err.message);
    } finally {
      // A newer check for the account now shown owns the loader; a stale one must not switch it off.
      if (!stale()) {
        setHeldPending(false);
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- starts the check for the picked account
    if (sessionKnown) run(selectedAccountId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-runs when the account changes, the session becomes known or the signed-in person changes
  }, [selectedAccountId, sessionKnown, owner]);

  // Ad previews load after the flags are already on screen: each ad card shows a small spinner
  // until its creative arrives (or settles on a blank tile when it has none / the lookup fails).
  useEffect(() => {
    const adIds = [...new Set((result?.flags || []).filter((f) => f.entityType === "ad").map((f) => f.entityId))];
    const fromCache = {};
    const missing = [];
    for (const id of adIds) {
      if (thumbCache.has(id)) fromCache[id] = thumbCache.get(id);
      else missing.push(id);
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- shows already-known previews right away
    setThumbs(fromCache);
    if (missing.length === 0) return;
    let cancelled = false;
    fetchWithTimeout("/api/fb/ad-thumbnails", { idempotent: true, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ adIds: missing }) }, 60000)
      .then((res) => parseJsonResponse(res))
      .then((json) => json.thumbnails || {})
      .catch(() => ({}))
      .then((thumbnails) => {
        const loaded = {};
        for (const id of missing) {
          loaded[id] = thumbnails[id] || null;
          thumbCache.set(id, loaded[id]);
        }
        if (!cancelled) setThumbs((prev) => ({ ...prev, ...loaded }));
      });
    return () => {
      cancelled = true;
    };
  }, [result]);

  // "Add a creative" cards need the account's creative pool (a few seconds on a big account). It is the same for every
  // ad set and does not depend on the check, so it starts as soon as the page knows the account — in parallel with the
  // check — and each ad set's own-ads lookup follows once the check shows which ad sets have such a card.
  // The saved copy of the lookup is tied to the signed-in user, so it waits until the session is known (declared first:
  // effects run in order).
  const { data: session, status: sessionStatus } = useSession();
  const userId = session?.user?.id || null;
  useEffect(() => {
    setCreativePoolUser(userId);
  }, [userId]);
  useEffect(() => {
    if (isMobile || !selectedAccountId || !tz || sessionStatus === "loading") return;
    loadCreativePool(selectedAccountId, tz).catch(() => {});
  }, [selectedAccountId, tz, isMobile, sessionStatus, userId]);
  useEffect(() => {
    if (isMobile || !result || !selectedAccountId) return;
    const adsetIds = [
      ...result.flags.filter((f) => f.action === "ADD_CREATIVE" && f.entityType === "adset").map((f) => f.entityId),
      // a pause card for an ad that takes over 40% of its ad set's 7-day spend also lists ads to push into that ad set
      ...result.flags.filter((f) => f.action === "PAUSE_AD" && f.entityType === "ad" && f.adsetId && (f.adContext?.spendShare?.[7] ?? 0) > DOMINANT_SHARE).map((f) => f.adsetId),
    ];
    if (adsetIds.length > 0) prefetchPushData(selectedAccountId, tz, adsetIds);
  }, [result, selectedAccountId, tz, isMobile]);

  // Any flagged campaign, ad set or ad can be investigated, in the same drawer as Custom Views and Monitor.
  const [investigateEntity, setInvestigateEntity] = useState(null);
  const investigate = useCallback(
    (flag) => setInvestigateEntity({ level: flag.entityType, entityId: flag.entityId, entityName: flag.name, accountId: selectedAccountId, status: "ACTIVE", currency: result?.currency }),
    [selectedAccountId, result?.currency]
  );

  // "Hide ads doing better than the account today": reads today's ROAS for the account and for the flagged ads, and drops the
  // ad recommendations whose ad is above the account. An ad with no spend today has nothing to compare, so it stays.
  const [hideAbove, setHideAbove] = useState(false);
  useEffect(() => {
    // Remembered in this browser; read after the first render (localStorage is not there during server render).
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restores the saved choice once in the browser
      if (localStorage.getItem("recs-hide-above-account-today") === "1") setHideAbove(true);
    } catch {}
  }, []);
  function chooseHideAbove(on) {
    setHideAbove(on);
    try {
      localStorage.setItem("recs-hide-above-account-today", on ? "1" : "0");
    } catch {}
  }
  const [todayCheck, setTodayCheck] = useState({ status: "idle", above: new Set(), accountRoas: null }); // idle | loading | done | error
  const adFlagIds = useMemo(() => [...new Set((result?.flags || []).filter((f) => f.entityType === "ad").map((f) => String(f.entityId)))], [result]);
  useEffect(() => {
    if (!hideAbove || !result || !selectedAccountId || !tz) return;
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- shows the check as running while today's numbers load
    setTodayCheck({ status: "loading", above: new Set(), accountRoas: null });
    const today = computeRange("today", null, null, tz);
    const read = (level, extra) =>
      fetch("/api/fb/explore-insights", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountIds: [selectedAccountId], level, breakdownGroup: "none", metricKeys: ["spend", "roas"], customFields: [], customMetrics: [], customEvents: [], since: today.since, until: today.until, ...extra }),
      })
        .then(readExploreInsightsStream)
        .then((json) => json.rows || []);
    Promise.all([read("account"), adFlagIds.length ? read("ad", { idFilter: { field: "adId", value: adFlagIds.join(",") } }) : Promise.resolve([])])
      .then(([accountRows, adRows]) => {
        if (cancelled) return;
        const acc = accountRows[0];
        const accountRoas = acc && acc.spend > 0 && typeof acc.roas === "number" ? acc.roas : null;
        const above = new Set();
        if (accountRoas != null) for (const r of adRows) if (r.entityId && r.spend > 0 && typeof r.roas === "number" && r.roas > accountRoas) above.add(String(r.entityId));
        setTodayCheck({ status: "done", above, accountRoas });
      })
      .catch(() => !cancelled && setTodayCheck({ status: "error", above: new Set(), accountRoas: null }));
    return () => {
      cancelled = true;
    };
  }, [hideAbove, result, selectedAccountId, tz, adFlagIds]);
  const hiddenAboveCount = hideAbove && todayCheck.status === "done" ? (result?.flags || []).filter((f) => f.entityType === "ad" && todayCheck.above.has(String(f.entityId))).length : 0;

  const visibleFlags = useMemo(
    () =>
      (result?.flags || []).filter(
        (f) => !(f.action === "ADD_CREATIVE" && hiddenAdsets.has(f.entityId)) && !(hideAbove && todayCheck.status === "done" && f.entityType === "ad" && todayCheck.above.has(String(f.entityId)))
      ),
    [result, hiddenAdsets, hideAbove, todayCheck]
  );
  const counts = useMemo(() => {
    const c = { all: 0, INCREASE_BUDGET: 0, DECREASE_BUDGET: 0, PAUSE_AD: 0, ADD_CREATIVE: 0, NOTE: 0 };
    for (const f of visibleFlags) {
      c.all++;
      c[f.action]++;
    }
    return c;
  }, [visibleFlags]);
  const shown = visibleFlags.filter((f) => filter === "all" || f.action === filter);
  const base7 = result?.baseline?.find((b) => b.days === 7);
  const selectedFlags = visibleFlags.filter((f) => selected.has(f.key));

  return (
    <>
      {isMobile && (
        <MobileContextBar
          title={selectedAccount?.name || "Select an ad account"}
          sub={result ? `Checked ${new Date(result.generatedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}${savedNote ? ` · saved ${savedNote}` : ""}` : "Recommendations"}
          onOpen={() => setPickingAccount(true)}
        >
          <MobileIconBtn label="Hard refresh" onClick={() => run(selectedAccountId, true)} disabled={loading || !selectedAccountId} spinning={loading}>
            <RefreshIcon size={16} />
          </MobileIconBtn>
        </MobileContextBar>
      )}
      {isMobile && pickingAccount && (
        <PickerSheet
          open
          title="Ad account"
          options={adAccounts.map((a) => ({ id: a.id, name: a.name, sub: a.id }))}
          value={selectedAccountId}
          onPick={setSelectedAccountId}
          onClose={() => setPickingAccount(false)}
          searchPlaceholder="Search ad accounts"
        />
      )}
      <div className={isMobile ? styles.hideOnMobile : undefined} style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
        <div>
          <h1 className={styles.h1} style={{ margin: 0 }}>
            Recommendations
          </h1>
          <p className={styles.sub} style={{ marginTop: 6 }}>
            We check every active campaign, ad set and ad against your rules and recommend what to do.
          </p>
        </div>
        <div className={styles.headerPillRow} style={{ alignItems: "flex-end" }}>
          <LabeledPill label="Ad Account">
            <AccountSelect
              accounts={adAccounts}
              value={selectedAccountId}
              onChange={setSelectedAccountId}
              placeholder="Select an ad account…"
              inputClassName={styles.headerPillSelect}
              inputStyle={{ width: 190 }}
              loading={accountsLoading}
            />
          </LabeledPill>
          <button
            type="button"
            className={loading ? `${styles.headerPillIconBtn} spinning` : styles.headerPillIconBtn}
            onClick={() => run(selectedAccountId, true)}
            disabled={loading || !selectedAccountId}
            title="Hard refresh — re-run the whole check now. Results are otherwise saved for 30 minutes."
            aria-label="Hard refresh"
          >
            <RefreshIcon size={14} />
          </button>
        </div>
      </div>
      {loading && <RuleCheckProgress accountName={adAccounts.find((a) => a.id === selectedAccountId)?.name} steps={steps} notice={retryNote} />}
      {error && <div className={styles.error}>{error}</div>}

      {result && (
        <>
          {isMobile ? (
            <>
              <div className={styles.kpiStrip} aria-label="Account ROAS">
                {result.baseline.map((b) => (
                  <div key={b.days} className={styles.kpiTile}>
                    <div className={styles.kpiLabel}>{b.days}-day ROAS</div>
                    <div className={styles.kpiValue}>{b.roas != null ? b.roas.toFixed(2) : "—"}</div>
                    <div className={styles.rowCardSub}>
                      CPP {b.cpr != null ? compactMoney(b.cpr, result.currencySymbol) : "—"} · {compactMoney(b.spend, result.currencySymbol)} spend
                    </div>
                  </div>
                ))}
              </div>
              <div className={styles.mvMeta}>
                {result.counts.campaigns} campaigns · {result.counts.adsets} ad sets · {result.counts.ads} ads · {result.rulesChecked.length} rules
                {result.counts.skipped && result.counts.skipped.adsets > 0 && ` · ${result.counts.skipped.adsets} ad sets, ${result.counts.skipped.ads} ads skipped (not optimized for purchases)`}
                {result.counts.learning && result.counts.learning.adsets > 0 && ` · ${result.counts.learning.adsets} ad sets, ${result.counts.learning.campaigns} campaigns in learning (not judged)`}
              </div>
            </>
          ) : (
            <RecSummary result={result} counts={counts} flags={visibleFlags} filter={filter} setFilter={setFilter} checkedText={`Checked ${new Date(result.generatedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}${savedNote ? ` (saved, ${savedNote})` : ""}`} />
          )}

          {isMobile && (
            <MobileChips tabs={FILTERS.map((f) => ({ key: f.key, label: `${f.label} (${counts[f.key]})`, short: `${f.key === "all" ? "All" : f.label.replace(" budget", "").replace(" ads", "")} ${counts[f.key]}` }))} active={filter} onChange={setFilter} label="Filter flags" />
          )}
          {adFlagIds.length > 0 && (
            <div className={styles.recStrip} style={{ justifyContent: "flex-start", gap: 10, flexWrap: "wrap" }}>
              <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontWeight: 600 }}>
                <input type="checkbox" checked={hideAbove} onChange={(e) => chooseHideAbove(e.target.checked)} />
                Hide ads doing better than the account today
              </label>
              {hideAbove && todayCheck.status === "loading" && (
                <span className={styles.muted}>
                  <span className={`${styles.spinner} ${styles.spinnerSm}`} /> Reading today&apos;s numbers…
                </span>
              )}
              {hideAbove && todayCheck.status === "error" && <span className={styles.muted}>Couldn&apos;t read today&apos;s numbers, so nothing is hidden.</span>}
              {hideAbove && todayCheck.status === "done" && (
                <span className={styles.muted}>
                  {todayCheck.accountRoas == null
                    ? "The account has no purchase value today yet, so nothing is hidden."
                    : `Hidden ${hiddenAboveCount} ad recommendation${hiddenAboveCount === 1 ? "" : "s"} with today's ROAS above the account's ${todayCheck.accountRoas.toFixed(2)}. Ads with no spend today stay.`}
                </span>
              )}
            </div>
          )}
          {heldPending && (
            <div className={styles.recStrip} style={{ justifyContent: "flex-start", gap: 8 }}>
              <span className={`${styles.spinner} ${styles.spinnerSm}`} />
              Still reading budget changes from the last 48 hours — budget suggestions may move to “Held back”, so their buttons wait a moment.
            </div>
          )}
          {!isMobile && selected.size > 0 && (
            <div className={styles.card} style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", padding: "10px 14px" }}>
              <strong style={{ fontSize: 13 }}>{selected.size} selected</strong>
              {BULK_ACTIONS.map((a) => {
                const flags = selectedFlags.filter((f) => f.action === a.action);
                return flags.length > 0 ? (
                  <button key={a.action} type="button" className={styles.btnSecondary} style={{ color: a.color }} disabled={heldPending && a.action !== "PAUSE_AD"} onClick={() => setBulk({ action: a.action, flags })}>
                    {a.label(flags.length)}
                  </button>
                ) : null;
              })}
              <button type="button" className={styles.btnSecondary} onClick={() => setSelected(new Set())} style={{ marginLeft: "auto" }}>
                Clear
              </button>
            </div>
          )}

          {visibleFlags.length === 0 ? (
            <div className={styles.card}>
              <p style={{ fontWeight: 700, marginBottom: 4 }}>Nothing flagged ✓</p>
              <p className={styles.sub}>No active campaign, ad set or ad matches any rule right now.</p>
            </div>
          ) : shown.length === 0 ? (
            <p className={styles.sub}>Nothing in this category.</p>
          ) : (
            isMobile ? (
              <FlagCards
                flags={shown}
                currencySymbol={result.currencySymbol}
                accountRoas7={base7?.roas ?? null}
                accountCpp7={base7?.cpr ?? null}
                holdBudget={heldPending}
                applied={applied}
                thumbs={thumbs}
                onAct={setActing}
                onOpenThumb={(flag, t) => setLightboxItem({ id: flag.entityId, name: flag.name, thumbnailUrl: t?.thumbnailUrl, isVideo: t?.isVideo })}
                onInvestigate={investigate}
              />
            ) : (
            <RecBoard
              onAdsPushed={onAdsPushed}
              flags={visibleFlags}
              filter={filter}
              currencySymbol={result.currencySymbol}
              baseline={base7}
              holdBudget={heldPending}
              accountId={selectedAccountId}
              tz={tz}
              applied={applied}
              thumbs={thumbs}
              onAct={setActing}
              selected={selected}
              onToggle={(key) =>
                setSelected((prev) => {
                  const next = new Set(prev);
                  if (next.has(key)) next.delete(key);
                  else next.add(key);
                  return next;
                })
              }
              onToggleAll={(keys, checked) =>
                setSelected((prev) => {
                  const next = new Set(prev);
                  for (const k of keys) {
                    if (checked) next.add(k);
                    else next.delete(k);
                  }
                  return next;
                })
              }
              onOpenThumb={(flag, t) => setLightboxItem({ id: flag.entityId, name: flag.name, thumbnailUrl: t?.thumbnailUrl, isVideo: t?.isVideo })}
              onInvestigate={investigate}
            />
            )
          )}

          {!result.heldChecked && !heldPending && (
            <p className={styles.muted} style={{ marginTop: 14, fontWeight: 400 }}>
              Couldn&apos;t read the account&apos;s recent changes, so the 48-hour budget cool-down wasn&apos;t applied this time — hard refresh to try again.
            </p>
          )}
          {result.held?.length > 0 && (
            <div className={styles.card} style={{ marginTop: 18 }}>
              <h2 className={styles.h2} style={{ marginBottom: 2 }}>
                Held back — budget changed in the last 48 hours ({result.held.length})
              </h2>
              <p className={styles.sub} style={{ marginBottom: 10 }}>
                These match a budget rule, but we don&apos;t suggest another budget change so soon after the last one. Give the change time to settle; they&apos;ll show up here or above after 48 hours.
              </p>
              {[...result.held].sort((a, b) => new Date(b.changedAt) - new Date(a.changedAt)).map((h) => (
                <div key={h.key} style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "8px 0", borderTop: "1px solid var(--border)", flexWrap: "wrap" }}>
                  <div style={{ minWidth: 0 }}>
                    <span className={styles.badgeInfo}>{h.entityType === "adset" ? "Ad set" : "Campaign"}</span> <span style={{ fontWeight: 600, fontSize: 13 }}>{h.name}</span>
                    <div className={styles.muted} style={{ fontWeight: 400 }}>
                      Would have been: {h.action === "INCREASE_BUDGET" ? "increase" : "decrease"} budget ({h.ruleNames.join(", ")})
                    </div>
                  </div>
                  <div className={styles.muted} style={{ fontWeight: 400, textAlign: "right" }}>
                    {h.changedWhat === "campaign" && h.entityType !== "campaign" ? "Its campaign's" : "Its"} budget was changed {new Date(h.changedAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true })}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div style={{ marginTop: 22 }}>
            <button type="button" className={styles.btnSecondary} onClick={() => setShowRules((s) => !s)}>
              {showRules ? "Hide" : "Show"} the {result.rulesChecked.length} rules checked
            </button>
            {showRules && (
              <div className={styles.card} style={{ marginTop: 10 }}>
                {result.rulesChecked.map((r) => (
                  <div key={r.id} style={{ padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                      {r.name} <span className={styles.muted}>· {r.level} · {r.action.replace("_", " ").toLowerCase()}</span>
                    </div>
                    <div className={styles.sub} style={{ fontSize: 12.5 }}>
                      {r.text}
                    </div>
                  </div>
                ))}
                <p className={styles.muted} style={{ fontSize: 11.5, marginTop: 10 }}>
                  Rules only apply to ad sets optimized for Purchase or purchase value (ads follow their ad set; a campaign is judged only if all its ad sets are). Windows are full days ending yesterday. Account figures are the account&apos;s own totals for the same window. Budget changes are suggested at 10% and can be edited before applying. A budget increase/decrease is held back if that ad set or campaign&apos;s budget was changed in the last 48 hours.
                </p>
              </div>
            )}
          </div>
        </>
      )}
      <CreativeLightbox item={lightboxItem} onClose={() => setLightboxItem(null)} />
      <EntityInvestigateDrawer entity={investigateEntity} onClose={() => setInvestigateEntity(null)} currency={investigateEntity?.currency} />
      {bulk && (
        <BulkRuleActionModal
          action={bulk.action}
          flags={bulk.flags}
          accountId={selectedAccountId}
          currencySymbol={result.currencySymbol}
          onClose={() => setBulk(null)}
          onDone={(results) => {
            const ok = results.filter((r) => r.ok);
            setApplied((p) => ({ ...p, ...Object.fromEntries(ok.map((r) => [r.key, r.text])) }));
            setSelected((prev) => {
              const next = new Set(prev);
              for (const r of ok) next.delete(r.key);
              return next;
            });
            // The saved result no longer matches the account, so the next visit re-checks.
            if (ok.length > 0) clearRuleCaches(selectedAccountId);
          }}
        />
      )}
      {acting && (
        <RuleActionModal
          flag={acting}
          accountId={selectedAccountId}
          currencySymbol={result.currencySymbol}
          onClose={() => setActing(null)}
          onApplied={(text) => {
            setApplied((p) => ({ ...p, [acting.key]: text }));
            // The saved result no longer matches the account, so the next visit re-checks.
            clearRuleCaches(selectedAccountId);
            setActing(null);
          }}
        />
      )}
    </>
  );
}

export async function getServerSideProps(context) {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session) return { redirect: { destination: "/", permanent: false } };
  return { props: { session: publicSession(session) } };
}
