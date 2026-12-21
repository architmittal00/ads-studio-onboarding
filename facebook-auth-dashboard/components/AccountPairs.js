import { useEffect, useMemo, useState } from "react";
import { signIn, useSession } from "next-auth/react";
import AccountSelect from "@/components/AccountSelect";
import Loader from "@/components/Loader";
import { suggestGoogle } from "@/lib/ltplan/pairing";
import { track } from "@/lib/analytics";
import styles from "@/styles/Home.module.css";

// Media Plan (new) > Account pairs: for each Meta ad account, the Google Ads account that reports together with it. Chosen once, remembered for the whole team, and used by the
// combined Meta + Google report (one account, or many at once from the Overview). A Meta account without a pair simply gets a Meta-only report.
// Several Meta accounts may share one Google account; those rows say so, because adding their combined reports up would count the Google numbers twice.
export default function AccountPairs({ adAccounts, api, accountsLoading }) {
  const { data: session } = useSession();
  const allowed = !!session?.googleAds;
  const [pairs, setPairs] = useState(null), [google, setGoogle] = useState(null), [error, setError] = useState(""), [find, setFind] = useState(""), [onlyOpen, setOnlyOpen] = useState(false), [busy, setBusy] = useState("");
  useEffect(() => { api("/api/lt-plan/pairs").then((r) => setPairs(r.pairs)).catch((e) => { setPairs([]); setError(e.message); }); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!allowed) return;
    api("/api/google-ads/accounts").then((r) => setGoogle(r.accounts)).catch((e) => { setGoogle([]); setError(e.message); });
  }, [allowed]);   // eslint-disable-line react-hooks/exhaustive-deps
  const byMeta = useMemo(() => Object.fromEntries((pairs || []).map((p) => [p.metaAccountId, p])), [pairs]);
  const uses = useMemo(() => { const m = {}; for (const p of pairs || []) (m[p.googleCustomerId] ||= []).push(p.metaAccountId); return m; }, [pairs]);
  const options = useMemo(() => (google || []).map((g) => ({ id: g.id, name: `${g.name} · ${g.id}` })), [google]);
  const nameOf = (id) => adAccounts.find((a) => a.id === id)?.name || id;

  async function setPair(meta, gid) {
    const g = (google || []).find((x) => x.id === gid);
    if (!g) return;
    setBusy(meta.id); setError("");
    try { await api("/api/lt-plan/pairs", { method: "POST", body: { metaAccountId: meta.id, customerId: g.id, loginId: g.loginId, name: g.name } }); setPairs((ps) => [...ps.filter((p) => p.metaAccountId !== meta.id), { metaAccountId: meta.id, googleCustomerId: g.id, googleLoginId: g.loginId, googleName: g.name, linkedBy: "you", linkedAt: new Date().toISOString() }]); track("lt_pair_saved"); }
    catch (e) { setError(e.message); }
    setBusy("");
  }
  async function removePair(meta) {
    setBusy(meta.id); setError("");
    try { await api(`/api/lt-plan/pairs?metaAccountId=${meta.id}`, { method: "DELETE" }); setPairs((ps) => ps.filter((p) => p.metaAccountId !== meta.id)); track("lt_pair_removed"); }
    catch (e) { setError(e.message); }
    setBusy("");
  }
  if (!session || accountsLoading || pairs === null) return <Loader />;
  if (!allowed) return (
    <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <strong>Allow Google Ads access</strong>
      <div className={styles.muted} style={{ fontSize: 13 }}>To pair accounts, sign in with Google once more and tick the Google Ads permission. Your Facebook connection stays as it is.</div>
      <div><button type="button" className={styles.btnPrimary} onClick={() => signIn("google", { callbackUrl: "/media-plan-new" })}>Sign in with Google</button></div>
    </section>
  );
  const rows = adAccounts.filter((a) => (!find || `${a.name} ${a.id}`.toLowerCase().includes(find.toLowerCase())) && (!onlyOpen || !byMeta[a.id]));
  const paired = adAccounts.filter((a) => byMeta[a.id]).length;
  return (
    <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between" }}>
        <div>
          <strong>Account pairs</strong>
          <div className={styles.muted} style={{ fontSize: 13 }}>Choose the Google Ads account that goes with each Meta account. Everyone who can open both accounts sees the pair and gets one workbook for it. Leave a row empty when the brand does not advertise on Google.</div>
        </div>
        <div className={styles.muted} style={{ fontSize: 13 }}>{paired} of {adAccounts.length} Meta accounts paired · {google ? `${google.length} Google Ads accounts` : "loading Google accounts…"}</div>
      </div>
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "center" }}>
        <input className={styles.select} value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a Meta account" style={{ width: 240 }} />
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}><input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} />Only accounts without a pair</label>
      </div>
      {error && <div className={styles.error}>{error}</div>}
      <div style={{ display: "flex", flexDirection: "column" }}>
        {rows.map((a) => {
          const p = byMeta[a.id];
          const sg = !p && google ? suggestGoogle(a.name, google) : null;
          const others = p ? (uses[p.googleCustomerId] || []).filter((x) => x !== a.id) : [];
          return (
            <div key={a.id} style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", padding: "10px 0", borderTop: "1px solid var(--border)" }}>
              <div style={{ minWidth: 0, flex: "1 1 240px" }}><div style={{ fontWeight: 600 }}>{a.name}</div><div className={styles.muted} style={{ fontSize: 12 }}>{a.id}</div></div>
              <div style={{ flex: "1 1 320px", minWidth: 260 }}>
                <AccountSelect accounts={options} value={p?.googleCustomerId || ""} onChange={(gid) => setPair(a, gid)} placeholder={google ? "Google Ads account (optional)…" : "Loading…"} loading={!google} />
                {sg && <div style={{ fontSize: 12, marginTop: 4 }}>Looks like <strong>{sg.name}</strong>? <button type="button" className={styles.btnSecondary} style={{ padding: "2px 10px", fontSize: 12 }} disabled={busy === a.id} onClick={() => setPair(a, sg.id)}>Use it</button></div>}
                {p && p.canUse === false && <div style={{ fontSize: 12, marginTop: 4, color: "#b45309" }}>{p.googleName || p.googleCustomerId} was paired by {p.linkedBy}, but your Google login cannot open it, so your reports leave Google out. Ask for access in Google Ads, or choose another account.</div>}
                {others.length > 0 && <div style={{ fontSize: 12, marginTop: 4, color: "#b45309" }}>Also paired with {others.map(nameOf).join(", ")}: their Google numbers are the same, so do not add those reports together.</div>}
              </div>
              <div style={{ width: 90, textAlign: "right" }}>
                {busy === a.id ? <span className={styles.muted} style={{ fontSize: 12 }}>Saving…</span> : p ? <button type="button" className={styles.btnSecondary} style={{ padding: "4px 10px", fontSize: 12 }} onClick={() => removePair(a)}>Remove</button> : null}
              </div>
            </div>
          );
        })}
        {!rows.length && <div className={styles.muted} style={{ fontSize: 13, padding: "10px 0" }}>No account matches.</div>}
      </div>
    </section>
  );
}
