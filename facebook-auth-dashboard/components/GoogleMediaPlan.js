import { useEffect, useMemo, useState } from "react";
import { readSheets } from "@/lib/ltplan/xlsxReader";
import { formatValue } from "@/lib/ltplan/metrics";
import { AD_UNITS, LABELS, derive, inputsOf, kindForUnit, metricsFor, missingInputs, normaliseUnit } from "@/lib/googlePlan/metrics";
import { interpretGooglePlan } from "@/lib/googlePlan/interpret";
import { track } from "@/lib/analytics";
import styles from "@/styles/Home.module.css";

// Media Plan (new) > Google Ads > Media plan: type a Google media plan for one Google Ads account and a month (or upload the sheet, or fill it from last
// month), see it as it was saved, and save it. The Google Ads tab's report then shows it next to what the account delivered. Same ideas as the Meta plan.

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthLabel = (k) => { const [y, m] = k.split("-").map(Number); return `${MONTHS[m - 1]} ${y}`; };
function monthOptions(now = new Date()) {
  const out = [];
  for (let i = -3; i <= 6; i++) { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1)); out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`); }
  return out;
}
const when = (t) => { try { return new Date(t).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }); } catch { return ""; } };

// what an input box shows and reads: a rate as a percent number (18 for 18%), anything else a plain number with at most two decimals
const show = (v, kind) => (v === null || v === undefined || !Number.isFinite(v) ? "" : String(Math.round((kind === "rate" ? v * 100 : v) * 100) / 100));
const read = (text, kind) => { const t = String(text).replace(/,/g, "").trim(); if (t === "") return null; const n = Number(t); return Number.isFinite(n) ? (kind === "rate" ? n / 100 : n) : NaN; };

const fromSaved = (l) => ({ kind: l.kind || kindForUnit(l.labels?.adUnit), labels: { ...(l.labels || {}) }, inputs: Object.fromEntries(inputsOf(l.kind || kindForUnit(l.labels?.adUnit)).map((m) => [m.key, show(l.values?.[m.key], m.kind)])) });
const typed = (line) => Object.fromEntries(inputsOf(line.kind).map((m) => [m.key, read(line.inputs[m.key] ?? "", m.kind)]));

export default function GoogleMediaPlan({ account, api }) {
  const months = useMemo(() => monthOptions(), []);
  const [month, setMonth] = useState(months[3]);
  const [lines, setLines] = useState([]);
  const [saved, setSaved] = useState(null);   // { uploadedBy, uploadedAt, fileName } of the plan stored for this month
  const [notes, setNotes] = useState([]), [info, setInfo] = useState(""), [error, setError] = useState("");
  const [busy, setBusy] = useState(""), [fileName, setFileName] = useState(""), [newUnit, setNewUnit] = useState("SERP"), [ask, setAsk] = useState(null), [done, setDone] = useState("");
  const q = account ? `customerId=${account.id}&loginId=${account.loginId}&month=${month}` : "";

  useEffect(() => {
    setLines([]); setSaved(null); setNotes([]); setInfo(""); setError(""); setDone(""); setAsk(null); setFileName("");
    if (!account) return;
    let alive = true;
    setBusy("load");
    api(`/api/google-ads/plan?${q}`).then((r) => {
      if (!alive) return;
      if (r.exists) { setSaved({ uploadedBy: r.exists.uploadedBy, uploadedAt: r.exists.uploadedAt, fileName: r.exists.fileName }); setLines(r.exists.lines.map(fromSaved)); }
    }).catch((e) => alive && setError(e.message)).finally(() => alive && setBusy(""));
    return () => { alive = false; };
  }, [account?.id, month]);   // eslint-disable-line react-hooks/exhaustive-deps

  const patch = (i, p) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...p } : l)));
  const setInput = (i, key, text) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, inputs: { ...l.inputs, [key]: text } } : l)));
  const setLabel = (i, key, text) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, labels: { ...l.labels, [key]: text } } : l)));
  const addLine = () => setLines((ls) => [...ls, { kind: kindForUnit(newUnit), labels: { adUnit: newUnit }, inputs: {} }]);

  async function fillLast() {
    setBusy("suggest"); setError(""); setInfo(""); setDone("");
    try {
      const r = await api(`/api/google-ads/plan?${q}&suggest=1`);
      if (r.empty) { setInfo(r.reason); }
      else { setLines(r.lines.map(fromSaved)); setInfo(`Filled from what this account did in ${monthLabel(r.basisMonth)}${r.partial ? ` (up to ${r.through})` : ""}: cost, CPC, CTR, AOV and ROAS per ad unit. Change anything that should be different this month.`); track("google_plan_filled_from_last_month"); }
    } catch (e) { setError(e.message); }
    setBusy("");
  }
  async function upload(file) {
    if (!file) return;
    setBusy("read"); setError(""); setInfo(""); setNotes([]); setDone("");
    try {
      const out = interpretGooglePlan(await readSheets(file));
      if (out.error) { setError(out.error); setNotes(out.notes || []); }
      else {
        setLines(out.lines.map((l) => fromSaved({ kind: l.kind, labels: l.labels, values: l.values })));
        setFileName(file.name);
        setNotes([...(out.notes || []), ...out.lines.flatMap((l, i) => [...l.warnings.map((w) => `Line ${i + 1} (${l.labels.adUnit}): ${w}`), ...(l.missing.length ? [`Line ${i + 1} (${l.labels.adUnit}): type ${l.missing.join(", ")}.`] : [])])]);
        setInfo(`Read ${out.lines.length} line${out.lines.length === 1 ? "" : "s"} from ${file.name}. Check the numbers below, then save.`);
        track("google_plan_uploaded", { lines: out.lines.length });
      }
    } catch (e) { setError(e.message || "That file could not be read."); }
    setBusy("");
  }
  const problems = lines.map((l) => { const t = typed(l); return Object.values(t).some((v) => Number.isNaN(v)) ? ["a number is not valid"] : missingInputs(l.kind, t).map((m) => `type ${m}`); });
  const canSave = lines.length > 0 && problems.every((p) => !p.length);

  async function save(overwrite) {
    setBusy("save"); setError(""); setDone(""); setAsk(null);
    try {
      const body = { customerId: account.id, loginId: account.loginId, month, fileName, overwrite, lines: lines.map((l) => ({ labels: { ...l.labels, adUnit: normaliseUnit(l.labels.adUnit) }, values: typed(l) })) };
      await api("/api/google-ads/plan", { method: "POST", body });
      setDone(`Saved the ${monthLabel(month)} plan for ${account.name}.`); setSaved({ uploadedBy: "you", uploadedAt: new Date().toISOString(), fileName });
      track("google_plan_saved", { lines: lines.length, replaced: overwrite });
    } catch (e) { if (e.status === 409) setAsk(e.json.exists); else setError(e.message); }
    setBusy("");
  }

  if (!account) return <section className={styles.card}><span className={styles.muted}>Choose a Google Ads account above to add or see its media plan.</span></section>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "flex-end" }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 600 }}>Month
            <select className={styles.select} value={month} onChange={(e) => setMonth(e.target.value)} disabled={!!busy}>{months.map((k) => <option key={k} value={k}>{monthLabel(k)}</option>)}</select>
          </label>
          <button type="button" className={styles.btnSecondary} disabled={!!busy} onClick={fillLast}>{busy === "suggest" ? "Reading last month…" : "Fill from last month"}</button>
          <label className={styles.btnSecondary} style={{ cursor: busy ? "default" : "pointer", display: "inline-flex", alignItems: "center" }}>
            {busy === "read" ? "Reading…" : "Upload Excel / CSV"}
            <input type="file" accept=".xlsx,.csv" hidden disabled={!!busy} onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ""; }} />
          </label>
        </div>
        {busy === "load" && <div className={styles.muted} style={{ fontSize: 13 }}>Looking for a saved plan…</div>}
        {saved && <div style={{ fontSize: 13, padding: "8px 12px", borderRadius: 10, background: "var(--card)", border: "1px solid var(--border)" }}>A plan for {monthLabel(month)} is already saved{saved.uploadedBy ? ` by ${saved.uploadedBy}` : ""}{saved.uploadedAt ? ` on ${when(saved.uploadedAt)}` : ""}{saved.fileName ? ` (${saved.fileName})` : ""}. Its numbers are filled in below; change them and save to replace it.</div>}
        {!saved && !lines.length && busy !== "load" && <div className={styles.muted} style={{ fontSize: 13 }}>No Google plan saved for {monthLabel(month)} yet. Fill it from last month, upload your sheet, or add the lines yourself.</div>}
        {info && <div className={styles.muted} style={{ fontSize: 13 }}>{info}</div>}
        {notes.length > 0 && <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: "#b45309" }}>{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
        {error && <div className={styles.error}>{error}</div>}
      </section>

      {lines.map((l, i) => {
        const t = typed(l), dv = derive(l.kind, t.cost !== undefined ? Object.fromEntries(Object.entries(t).map(([k, v]) => [k, Number.isNaN(v) ? null : v])) : {});
        return (
          <section key={i} className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <strong>Line {i + 1} · {l.labels.adUnit || "Ad unit"} <span className={styles.muted} style={{ fontWeight: 400, fontSize: 12 }}>({l.kind === "video" ? "reach / video" : "sales"})</span></strong>
              <button type="button" className={styles.btnSecondary} onClick={() => setLines((ls) => ls.filter((_, k) => k !== i))}>Remove</button>
            </div>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              {LABELS.map((f) => f.key === "adUnit" ? (
                <label key={f.key} style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 600 }}>{f.label}
                  <select className={styles.select} value={AD_UNITS.includes(l.labels.adUnit) ? l.labels.adUnit : l.labels.adUnit || ""} onChange={(e) => patch(i, { labels: { ...l.labels, adUnit: e.target.value }, kind: kindForUnit(e.target.value), inputs: kindForUnit(e.target.value) === l.kind ? l.inputs : {} })}>
                    {[...new Set([...AD_UNITS, l.labels.adUnit].filter(Boolean))].map((u) => <option key={u} value={u}>{u}</option>)}
                  </select>
                </label>
              ) : (
                <label key={f.key} style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 600 }}>{f.label}
                  <input className={styles.select} value={l.labels[f.key] || ""} onChange={(e) => setLabel(i, f.key, e.target.value)} style={{ width: f.key === "targeting" ? 220 : 130 }} />
                </label>
              ))}
            </div>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              {inputsOf(l.kind).map((m) => (
                <label key={m.key} style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 600 }}>{m.label}{m.kind === "rate" ? " (%)" : ""}{m.optional ? " · optional" : ""}
                  <input className={styles.select} inputMode="decimal" value={l.inputs[m.key] ?? ""} onChange={(e) => setInput(i, m.key, e.target.value)} style={{ width: 120 }} />
                </label>
              ))}
            </div>
            <div style={{ display: "flex", gap: 20, flexWrap: "wrap", fontSize: 13 }}>
              {metricsFor(l.kind).filter((m) => !m.input).map((m) => <div key={m.key}><div className={styles.muted} style={{ fontSize: 11 }}>{m.label}</div><strong>{formatValue(dv[m.key], m.kind)}</strong></div>)}
            </div>
            {problems[i].length > 0 && <div className={styles.muted} style={{ fontSize: 12, color: "#b45309" }}>To finish this line: {problems[i].join(", ")}.</div>}
          </section>
        );
      })}

      <section className={styles.card} style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
        <select className={styles.select} value={newUnit} onChange={(e) => setNewUnit(e.target.value)}>{AD_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}</select>
        <button type="button" className={styles.btnSecondary} disabled={!!busy} onClick={addLine}>Add a line</button>
        <span style={{ flex: 1 }} />
        {done && <span style={{ color: "#16a34a", fontSize: 13 }}>{done}</span>}
        <button type="button" className={styles.btnPrimary} disabled={!canSave || !!busy} onClick={() => save(false)}>{busy === "save" ? "Saving…" : saved ? "Save changes" : "Save plan"}</button>
      </section>
      {ask && (
        <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 10, border: "1px solid #f59e0b" }}>
          <strong>Replace the saved plan?</strong>
          <div style={{ fontSize: 13 }}>{ask.uploadedBy} saved a {monthLabel(month)} plan{ask.uploadedAt ? ` on ${when(ask.uploadedAt)}` : ""}. Saving yours replaces it (the old one is kept in the history).</div>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className={styles.btnPrimary} onClick={() => save(true)}>Yes, replace it</button>
            <button type="button" className={styles.btnSecondary} onClick={() => setAsk(null)}>No, keep it</button>
          </div>
        </section>
      )}
    </div>
  );
}
