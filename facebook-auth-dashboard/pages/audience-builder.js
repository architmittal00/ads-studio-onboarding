import Head from "next/head";
import { getServerSession } from "next-auth/next";
import { useEffect, useMemo, useRef, useState } from "react";
import { authOptions } from "./api/auth/[...nextauth]";
import { publicSession } from "@/lib/publicSession";
import Layout from "@/components/Layout";
import Loader from "@/components/Loader";
import LabeledPill from "@/components/LabeledPill";
import AccountSelect from "@/components/AccountSelect";
import AudienceChat from "@/components/AudienceChat";
import { ALLOWED_BM_ID, BM_BLOCK_MESSAGE } from "@/lib/audience/allowedBm";
import { useAccounts } from "@/components/AccountProvider";
import { CloseIcon } from "@/components/icons";
import { track } from "@/lib/analytics";
import styles from "@/styles/Home.module.css";

// Audience Builder: pick filters and categories, see how many people that is, and send it to the audience pipeline (BigQuery -> Meta).
// Sizes come from data an admin uploads (built in audience-builder/); the person's choices become a condition on the server.

const FILTER_ORDER = ["gender", "high_value_shopper", "prepaid_affinity", "frequent_shoppers", "rto_risk"];
const LEVELS = [{ key: "l1", label: "Broad (level 1)" }, { key: "l2", label: "Mid (level 2)" }, { key: "l3", label: "Specific (level 3)" }];
const pretty = (s) => String(s || "").replace(/_/g, " ").replace(/&/g, "&");

function people(n) {
  if (n >= 1e7) return `${+(n / 1e7).toFixed(2)} Cr`;
  if (n >= 1e5) return `${+(n / 1e5).toFixed(2)} L`;
  return Math.round(n).toLocaleString("en-IN");
}
const full = (n) => Math.round(n).toLocaleString("en-IN");

async function api(path, { method = "GET", body } = {}) {
  let res;
  try { res = await fetch(path, { method, signal: AbortSignal.timeout(25000), ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) }); }
  catch { throw new Error("That took too long. Try again."); }
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { error: `Request failed (${res.status})` }; }
  if (!res.ok) { const e = new Error(json.error || `Request failed (${res.status})`); e.json = json; throw e; }
  return json;
}

function Chip({ on, onClick, children, title }) {
  return (
    <button type="button" title={title} onClick={onClick} className={on ? `${styles.tab} ${styles.tabActive}` : styles.tab} style={{ margin: 0 }}>
      {children}
    </button>
  );
}

export default function AudienceBuilderPage() {
  const { adAccounts, accountsLoading, selectedAccountId, setSelectedAccountId } = useAccounts();
  const [opts, setOpts] = useState({ loading: true, ready: false, admin: false, filters: null, categories: [], total: 0, builtAt: null, error: "" });
  const [flt, setFlt] = useState({});            // { gender: ["1"], rto_risk: ["low", "med"], ... }
  const [cats, setCats] = useState([]);           // [{ lvl, cat }]
  const [mode, setMode] = useState("chat");   // "chat" (the first choice) | "manual"
  const [level, setLevel] = useState("l2");
  const [search, setSearch] = useState("");
  const [est, setEst] = useState({ loading: false, data: null, error: "" });
  const [label, setLabel] = useState("");
  const [confirm, setConfirm] = useState(null);   // { preview } | null
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");
  const [sent, setSent] = useState(null);         // { fileId, message, preview }
  const [status, setStatus] = useState({ checking: false, found: false, audiences: [], tries: 0 });

  const loadOptions = () => api("/api/audience/options").then((j) => setOpts({ loading: false, ready: !!j.ready, admin: !!j.admin, filters: j.filters, categories: j.categories || [], total: j.total || 0, builtAt: j.builtAt, error: "" })).catch((e) => setOpts((o) => ({ ...o, loading: false, error: e.message })));
  useEffect(() => { loadOptions(); }, []);
  // the first estimate after a quiet spell loads the data on the server: do that once the page opens, so the first click is quick
  useEffect(() => { if (opts.ready) api("/api/audience/estimate", { method: "POST", body: { selection: { gender: ["1"], categories: [] } } }).catch(() => {}); }, [opts.ready]);

  const selection = useMemo(() => ({ ...flt, categories: cats }), [flt, cats]);
  const hasChoice = cats.length > 0 || Object.values(flt).some((v) => v?.length);

  // the estimate, a moment after the last change
  const reqId = useRef(0);
  useEffect(() => {
    if (!opts.ready || !hasChoice) { setEst({ loading: false, data: null, error: "" }); return; }
    const id = ++reqId.current;
    setEst((e) => ({ ...e, loading: true, error: "" }));
    const t = setTimeout(() => {
      api("/api/audience/estimate", { method: "POST", body: { selection } })
        .then((d) => id === reqId.current && setEst({ loading: false, data: d, error: "" }))
        .catch((e) => id === reqId.current && setEst({ loading: false, data: null, error: e.message }));
    }, 350);
    return () => clearTimeout(t);
  }, [selection, opts.ready, hasChoice]);

  // a suggestion from the chat, opened in the filters to adjust by hand
  const useSelection = (sel) => { const { categories = [], ...f } = sel || {}; setFlt(f); setCats(categories); setMode("manual"); window.scrollTo({ top: 0, behavior: "smooth" }); };
  const toggleFlt = (f, v) => setFlt((cur) => { const has = cur[f]?.includes(v); const next = has ? cur[f].filter((x) => x !== v) : [...(cur[f] || []), v]; return { ...cur, [f]: next }; });
  const toggleCat = (lvl, cat) => setCats((cur) => (cur.some((c) => c.lvl === lvl && c.cat === cat) ? cur.filter((c) => !(c.lvl === lvl && c.cat === cat)) : [...cur, { lvl, cat }]));
  const shownCats = useMemo(() => {
    const words = search.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    return opts.categories.filter((c) => c.lvl === level && words.every((w) => `${c.cat} ${c.parent || ""} ${c.grandparent || ""}`.toLowerCase().includes(w))).sort((a, b) => b.people - a.people);
  }, [opts.categories, level, search]);

  const account = adAccounts.find((a) => a.id === selectedAccountId);
  // only ad accounts of one business manager may get audiences (the server checks it too)
  const blocked = account && account.business?.id !== ALLOWED_BM_ID ? BM_BLOCK_MESSAGE : "";
  const canCreate = !blocked && opts.ready && hasChoice && !!selectedAccountId && label.trim() && est.data && !est.loading && !est.error;

  async function openConfirm() {
    setCreateError(""); setCreating(true);
    try {
      const j = await api("/api/audience/create", { method: "POST", body: { accountId: selectedAccountId, audienceName: label, selection } });
      setConfirm({ preview: j.preview });
    } catch (e) { setCreateError(e.message); } finally { setCreating(false); }
  }
  async function create() {
    setCreating(true); setCreateError("");
    try {
      const j = await api("/api/audience/create", { method: "POST", body: { accountId: selectedAccountId, audienceName: label, selection, confirm: true } });
      track("audience_created", { categories: cats.length, estimate: j.preview?.estimate });
      setSent(j); setConfirm(null); setStatus({ checking: false, found: false, audiences: [], tries: 0 });
    } catch (e) { setCreateError(e.message); } finally { setCreating(false); }
  }
  async function checkStatus() {
    if (!sent) return;
    setStatus((s) => ({ ...s, checking: true }));
    try {
      const j = await api(`/api/audience/status?accountId=${encodeURIComponent(sent.preview.accountId)}&name=${encodeURIComponent(sent.preview.audienceName)}`);
      setStatus((s) => ({ checking: false, found: j.found, audiences: j.audiences, tries: s.tries + 1 }));
    } catch (e) { setStatus((s) => ({ ...s, checking: false, tries: s.tries + 1, error: e.message })); }
  }
  useEffect(() => { // look for it every 20 s for a few minutes after it was sent
    if (!sent || status.found || status.tries >= 12) return;
    const t = setTimeout(checkStatus, status.tries === 0 ? 5000 : 20000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sent, status.tries, status.found]);

  const d = est.data;
  return (
    <Layout>
      <Head><title>Audience Builder · Facebook Auth Dashboard</title></Head>
      <div className={styles.page}>
        <main className={styles.main} style={{ maxWidth: 1100, margin: "0 auto" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
            <div>
              <h1 className={styles.h1} style={{ margin: 0 }}>Audience Builder</h1>
              <p className={styles.sub} style={{ marginTop: 6 }}>Choose who to reach, see how many people that is, and create the audience in your ad account.</p>
            </div>
            <div className={styles.headerPillRow} style={{ alignItems: "flex-end" }}>
              <LabeledPill label="Ad Account">
                <AccountSelect accounts={adAccounts} value={selectedAccountId} onChange={setSelectedAccountId} placeholder="Select an ad account…" inputClassName={styles.headerPillSelect} inputStyle={{ width: 190 }} loading={accountsLoading} />
              </LabeledPill>
            </div>
          </div>

          {opts.loading && <Loader timer label="Loading the audience options…" />}
          {opts.error && <div className={styles.error}>Error: {opts.error}</div>}
          {!opts.loading && !opts.ready && !opts.error && (
            <div className={styles.card}>The audience data has not been uploaded yet. Please check back soon.</div>
          )}

          {opts.ready && blocked && <div className={styles.error}>{blocked}</div>}

          {opts.ready && (
            <div role="tablist" style={{ display: "flex", gap: 8 }}>
              {[["chat", "✦ Ask AI"], ["manual", "Pick manually"]].map(([k, label]) => (
                <button key={k} type="button" role="tab" aria-selected={mode === k} onClick={() => setMode(k)} className={mode === k ? `${styles.tab} ${styles.tabActive}` : styles.tab} style={{ margin: 0, padding: "8px 16px", fontWeight: 700 }}>{label}</button>
              ))}
              <span className={styles.muted} style={{ fontSize: 12, alignSelf: "center", marginLeft: 6 }}>{mode === "chat" ? "Describe who you want, or paste a website." : "Choose filters and categories yourself."}</span>
            </div>
          )}

          {opts.ready && <div hidden={mode !== "chat"}><AudienceChat accountId={selectedAccountId} blocked={blocked} onUseManually={useSelection} /></div>}

          {opts.ready && mode === "manual" && (
            <div style={{ display: "grid", gap: 20, gridTemplateColumns: "minmax(0, 1.5fr) minmax(300px, 1fr)", alignItems: "start" }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 20, minWidth: 0 }}>
                <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  <strong>Who</strong>
                  <span className={styles.muted} style={{ fontSize: 12 }}>Pick one or more values in a group to mean “any of these”. Groups work together (all of them). Leave a group empty to ignore it.</span>
                  {FILTER_ORDER.map((f) => (
                    <div key={f} style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                      <span style={{ width: 150, fontSize: 13, fontWeight: 600 }}>{opts.filters[f].label}</span>
                      {Object.entries(opts.filters[f].values).map(([v, name]) => <Chip key={v} on={!!flt[f]?.includes(v)} onClick={() => toggleFlt(f, v)}>{name}</Chip>)}
                    </div>
                  ))}
                </section>

                <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <strong>What they bought</strong>
                  <span className={styles.muted} style={{ fontSize: 12 }}>People who bought anything in the categories you pick (any of them). Level 1 is broad (Health &amp; Beauty), level 3 is specific (Face wash).</span>
                  {cats.length > 0 && (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {cats.map((c) => (
                        <button key={`${c.lvl}/${c.cat}`} type="button" onClick={() => toggleCat(c.lvl, c.cat)} className={`${styles.tab} ${styles.tabActive}`} style={{ margin: 0, display: "inline-flex", alignItems: "center", gap: 6 }}>
                          {pretty(c.cat)} <CloseIcon size={10} />
                        </button>
                      ))}
                      <button type="button" className={styles.btnSecondary} onClick={() => setCats([])}>Clear</button>
                    </div>
                  )}
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                    {LEVELS.map((l) => <Chip key={l.key} on={level === l.key} onClick={() => setLevel(l.key)}>{l.label}</Chip>)}
                    <input className={styles.select} placeholder="Search categories" value={search} onChange={(e) => setSearch(e.target.value)} style={{ minWidth: 200 }} />
                  </div>
                  <div style={{ maxHeight: 340, overflow: "auto", border: "1px solid var(--border)", borderRadius: 10 }}>
                    {shownCats.map((c) => (
                      <label key={c.cat} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 12px", borderBottom: "1px solid var(--border)", cursor: "pointer", fontSize: 13 }}>
                        <input type="checkbox" checked={cats.some((x) => x.lvl === c.lvl && x.cat === c.cat)} onChange={() => toggleCat(c.lvl, c.cat)} />
                        <span style={{ flex: 1, minWidth: 0 }}>{pretty(c.cat)}{c.parent && <span className={styles.muted} style={{ fontSize: 11 }}> · {pretty(c.parent)}</span>}</span>
                        <span className={styles.muted} style={{ fontSize: 12, whiteSpace: "nowrap" }}>{people(c.people)} people</span>
                      </label>
                    ))}
                    {!shownCats.length && <div className={styles.muted} style={{ padding: 14, fontSize: 13 }}>No category matches.</div>}
                  </div>
                </section>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 20, position: "sticky", top: 16 }}>
                <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <strong>Estimated size</strong>
                  {!hasChoice && <span className={styles.muted} style={{ fontSize: 13 }}>Pick a filter or a category to see how many people match.</span>}
                  {hasChoice && est.loading && !d && <Loader inline label="Counting…" />}
                  {est.error && <div className={styles.error}>{est.error}</div>}
                  {d && hasChoice && (
                    <>
                      <div style={{ display: "flex", alignItems: "baseline", gap: 8, opacity: est.loading ? 0.5 : 1 }}>
                        <span style={{ fontSize: 30, fontWeight: 800 }}>{d.exact ? "" : "~"}{people(d.estimate)}</span>
                        <span className={styles.muted}>people</span>
                        <span style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 999, background: d.exact ? "rgba(34,197,94,.15)" : "rgba(245,158,11,.18)" }}>{d.exact ? "Exact" : "Estimate"}</span>
                      </div>
                      <span className={styles.muted} style={{ fontSize: 12 }}>{full(d.estimate)} of {people(d.total)} in the data ({((d.estimate / d.total) * 100).toFixed(d.estimate / d.total < 0.01 ? 2 : 1)}%)</span>
                      {!d.exact && <span style={{ fontSize: 12 }}>Likely between <b>{people(d.low)}</b> and <b>{people(d.high)}</b>.</span>}
                      <span className={styles.muted} style={{ fontSize: 11 }}>Based on {d.method}. Data from {d.builtAt ? new Date(d.builtAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "an earlier build"}. Meta matches fewer people than this (not everyone can be matched); its own size shows once the audience is made.</span>
                      {d.high < 1000 && <div className={styles.error}>Very small. Meta needs about 100 matched people to use an audience.</div>}
                      {d.estimate < 2000000 && d.high >= 1000 && <span className={styles.muted} style={{ fontSize: 12 }}>Under 20 lakh people: small audiences deliver poorly. 50 lakh to 1 crore works best; add more categories to reach it.</span>}
                      {(d.warnings || []).map((w) => <span key={w} className={styles.muted} style={{ fontSize: 11 }}>⚠ {w}</span>)}
                    </>
                  )}
                </section>

                <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <strong>Create the audience</strong>
                  <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600 }}>
                    Audience name
                    <input className={styles.select} value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Healthy food, high value" />
                  </label>
                  <span className={styles.muted} style={{ fontSize: 12 }}>It will be saved as <b>SR - {account?.name || "<account>"} - {label || "<name>"}</b> in the selected ad account.</span>
                  {createError && !confirm && <div className={styles.error}>{createError}</div>}
                  <button type="button" className={styles.btnPrimary} disabled={!canCreate || creating} onClick={openConfirm}>{creating && !confirm ? "Checking…" : "Create audience"}</button>
                </section>

                {sent && (
                  <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <strong>{status.found ? "Audience is in your ad account" : "Audience creation started"}</strong>
                    <span style={{ fontSize: 13 }}>{sent.preview.audienceName} · {sent.preview.accountName}</span>
                    {sent.fileId && <span className={styles.muted} style={{ fontSize: 11 }}>Reference: {sent.fileId}</span>}
                    {!status.found && <span className={styles.muted} style={{ fontSize: 12 }}>It is built in the background and can take a few minutes. {status.checking ? "Checking…" : status.tries >= 12 ? "Not seen yet: check Audiences in Ads Manager." : "Checking every 20 seconds."}</span>}
                    {status.audiences.map((a) => (
                      <span key={a.id} style={{ fontSize: 12 }}>ID {a.id}{a.lower != null ? ` · Meta size ${full(a.lower)}–${full(a.upper)}` : " · Meta is still processing it"}{a.delivery ? ` · ${a.delivery}` : ""}</span>
                    ))}
                    <div><button type="button" className={styles.btnSecondary} disabled={status.checking} onClick={checkStatus}>Check now</button></div>
                  </section>
                )}
              </div>
            </div>
          )}
        </main>
      </div>

      {confirm && (
        <div onClick={creating ? undefined : () => setConfirm(null)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 900, padding: 16 }}>
          <div role="dialog" aria-label="Confirm the audience" onClick={(e) => e.stopPropagation()} style={{ background: "var(--bg)", color: "var(--t1)", border: "1px solid var(--border)", borderRadius: 14, padding: 22, width: "min(560px, 100%)", display: "flex", flexDirection: "column", gap: 12, maxHeight: "90vh", overflow: "auto" }}>
            <strong style={{ fontSize: 16 }}>Create this audience?</strong>
            <div style={{ fontSize: 13, display: "grid", gridTemplateColumns: "110px 1fr", gap: "6px 10px" }}>
              <span className={styles.muted}>Ad account</span><span>{confirm.preview.accountName} ({confirm.preview.accountId})</span>
              <span className={styles.muted}>Name</span><span>{confirm.preview.audienceName}</span>
              <span className={styles.muted}>Description</span><span>{confirm.preview.description}</span>
              <span className={styles.muted}>Size</span><span>{confirm.preview.exact ? "" : "~"}{full(confirm.preview.estimate)} people{confirm.preview.exact ? " (exact)" : ` (likely ${people(confirm.preview.low)} to ${people(confirm.preview.high)})`}</span>
            </div>
            <span className={styles.muted} style={{ fontSize: 12 }}>This sends your customers' hashed phone numbers and emails from the data warehouse to this ad account, through the audience pipeline. It can take a few minutes, and it uses your Meta login for that ad account.</span>
            {(confirm.preview.warnings || []).map((w) => <span key={w} className={styles.muted} style={{ fontSize: 12 }}>⚠ {w}</span>)}
            {createError && <div className={styles.error}>{createError}</div>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
              <button type="button" className={styles.btnSecondary} disabled={creating} onClick={() => setConfirm(null)}>Cancel</button>
              <button type="button" className={styles.btnPrimary} disabled={creating} onClick={create}>{creating ? "Sending…" : "Create audience"}</button>
            </div>
          </div>
        </div>
      )}
    </Layout>
  );
}

export async function getServerSideProps(context) {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session) return { redirect: { destination: "/", permanent: false } };
  return { props: { session: publicSession(session) } };
}
