import Head from "next/head";
import { getServerSession } from "next-auth/next";
import { useEffect, useMemo, useState } from "react";
import { signIn, useSession } from "next-auth/react";
import { authOptions } from "./api/auth/[...nextauth]";
import { publicSession } from "@/lib/publicSession";
import Layout from "@/components/Layout";
import Loader from "@/components/Loader";
import LabeledPill from "@/components/LabeledPill";
import AccountSelect from "@/components/AccountSelect";
import { useAccounts } from "@/components/AccountProvider";
import { track } from "@/lib/analytics";
import { readSheets } from "@/lib/ltplan/xlsxReader";
import { interpretWorkbook, reinterpretLine } from "@/lib/ltplan/interpret";
import { METRICS, REACH_METRICS, formatValue, metricsFor, lineKind, OBJECTIVE_LABEL } from "@/lib/ltplan/metrics";
import { REPORT_TYPES } from "@/lib/ltplan/report";
import { reportWorkbookBytes, reportFileName, sheetTitle } from "@/lib/ltplan/reportWorkbook";
import { attachGoogle } from "@/lib/ltplan/combinedFlow";
import AccountPairs from "@/components/AccountPairs";
import { downloadXlsx, downloadZip } from "@/lib/xlsxWriter";
import { createSheetInMyDrive, updateSheetInMyDrive, loadGoogleSignIn, driveSignIn, hasDriveToken, sheetDriveConfigured, DEFAULT_SHEET_SHARE } from "@/lib/ltplan/driveSheet";
import GoogleMediaPlan from "@/components/GoogleMediaPlan";
import { googleAdsWorkbookBytes, googleAdsFileName, googleAdsSheetTitle } from "@/lib/googleAdsWorkbook";
import styles from "@/styles/Home.module.css";

// Media Plan (new): upload a Meta media plan (Excel or CSV) for an ad account and a month, check that every number was understood (type
// the ones that could not be read), save it, and later make the "Meta reporting for LT" report: the plan next to what Meta delivered so far.
// Separate from the older Media Plan page (budget -> plan builder), which stays as it is for now.

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthLabel = (key) => { const [y, m] = key.split("-").map(Number); return `${MONTHS[m - 1]} ${y}`; };
function monthOptions(now = new Date()) {
  const out = [];
  for (let i = -3; i <= 6; i++) { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1)); out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`); }
  return out;
}
const previousKey = (key) => { const [y, m] = key.split("-").map(Number); const d = new Date(Date.UTC(y, m - 2, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`; };
const monthFromName = (name) => { const i = MONTHS.findIndex((m) => String(name || "").toLowerCase().startsWith(m.toLowerCase().slice(0, 3))); return i < 0 ? null : i + 1; };

async function api(path, { method = "GET", body } = {}) {
  let res;
  try { res = await fetch(path, { method, signal: AbortSignal.timeout(58000), ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) }); }
  catch { throw new Error("That took too long. Try again."); }
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = { error: `Request failed (${res.status})` }; }
  if (!res.ok) { const e = new Error(json.error || `Request failed (${res.status})`); e.json = json; e.status = res.status; throw e; }
  return json;
}

// what the input box shows and reads: at most two decimals; a rate as a percent number (5.35), a count as a whole number, anything else as a plain number
const toDisplay = (v, kind) => (v == null ? "" : String(kind === "count" ? Math.round(v) : +(kind === "rate" ? v * 100 : v).toFixed(2)));
function fromDisplay(str, kind) {
  const s = String(str).replace(/[₹,%\s]|rs\.?/gi, "");
  if (s === "" || !Number.isFinite(Number(s))) return null;
  const v = Math.round(Number(s) * 100) / 100; // two decimals at most, whatever was typed
  return kind === "rate" ? v / 100 : v;
}

const CHIP = {
  read: { bg: "rgba(34,197,94,.16)", label: (f) => `Read from sheet${f.source ? ` (${f.source})` : ""}` },
  calculated: { bg: "rgba(59,130,246,.16)", label: () => "Calculated" },
  entered: { bg: "rgba(245,158,11,.2)", label: () => "You entered" },
  missing: { bg: "rgba(239,68,68,.18)", label: () => "Needs your input" },
  optional: { bg: "rgba(148,163,184,.22)", label: () => "Optional" },
};

function ReviewLine({ line, index, entered, onEdit, many, readOnly = false, title }) {
  const kindName = OBJECTIVE_LABEL[line.kind || "conversion"];
  const labels = Object.entries(line.labels || {}).map(([k, v]) => `${k[0].toUpperCase()}${k.slice(1)}: ${v}`).join("  ·  ");
  return (
    <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div>
        <strong>{title || (many ? `Plan line ${index + 1}` : "Plan")} · {kindName}</strong>
        <div className={styles.muted} style={{ fontSize: 12 }}>{labels || "No objective / targeting columns found"}{line.row ? `  ·  sheet row ${line.row}` : ""}</div>
      </div>
      {line.warnings.map((w) => <div key={w} className={styles.error} style={{ fontSize: 12 }}>{w}</div>)}
      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
          <thead>
            <tr style={{ textAlign: "left" }}>
              <th style={{ padding: "6px 8px" }}>Metric</th><th style={{ padding: "6px 8px" }}>We understood</th><th style={{ padding: "6px 8px" }}>Status</th><th style={{ padding: "6px 8px" }}>How</th>
            </tr>
          </thead>
          <tbody>
            {line.fields.map((f) => {
              const chip = CHIP[f.status];
              return (
                <tr key={f.key} style={{ borderTop: "1px solid var(--border)", background: f.status === "missing" ? "rgba(239,68,68,.06)" : "transparent" }}>
                  <td style={{ padding: "6px 8px", fontWeight: 600, whiteSpace: "nowrap" }}>{f.label}{f.input ? "" : ""}</td>
                  <td style={{ padding: "6px 8px", whiteSpace: "nowrap" }}>
                    <input className={styles.select} style={{ width: 130, padding: "4px 8px" }} inputMode="decimal" aria-label={`${f.label} value`} disabled={readOnly}
                      value={entered[f.key] ?? toDisplay(f.value, f.kind)} placeholder={f.kind === "rate" ? "e.g. 5.35 (%)" : "type a number"}
                      onChange={(e) => onEdit(index, f.key, e.target.value, f.kind)} />
                    <span className={styles.muted} style={{ marginLeft: 8, fontSize: 12 }}>{f.value != null ? `= ${formatValue(f.value, f.kind)}` : ""}</span>
                  </td>
                  <td style={{ padding: "6px 8px" }}><span style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 999, background: chip.bg, whiteSpace: "nowrap" }}>{chip.label(f)}</span></td>
                  <td className={styles.muted} style={{ padding: "6px 8px", fontSize: 12 }}>{f.status === "calculated" ? f.how : f.status === "missing" ? "Could not be read or worked out." : f.status === "optional" ? "Not planned; leave blank or type it." : f.how}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// The eight numbers a person types into a plan; everything else follows from them (lib/ltplan/interpret.js runs the sheet's formulae).
const INPUTS_REACH = [
  { key: "cost", label: "Planned cost", kind: "money", hint: "₹ for the month" },
  { key: "cpm", label: "CPM", kind: "money", hint: "₹ per 1,000 impressions" },
  { key: "ctr", label: "CTR", kind: "rate", hint: "% of impressions that click" },
  { key: "clickToLpv", label: "Click to LPV (optional)", kind: "rate", hint: "% of clicks that load the page" },
  { key: "frequency", label: "Frequency (optional)", kind: "ratio", hint: "times a person sees the ad" },
];
/** Last month's numbers as the boxes show them, for a line of this kind (null when last month has none for it). */
function fillFor(kind, d, first = true) {
  if (kind === "conversion") return first && d.facts ? Object.fromEntries(INPUTS.filter((i) => d.values[i.key] != null).map((i) => [i.key, toDisplay(d.values[i.key], i.kind)])) : null;
  const r = d.reach?.[kind];
  return r ? Object.fromEntries(INPUTS_REACH.filter((i) => r.values[i.key] != null).map((i) => [i.key, toDisplay(r.values[i.key], i.kind)])) : null;
}
const inputsFor = (kind) => (kind === "tof" || kind === "mof" ? INPUTS_REACH : INPUTS);
const INPUTS = [
  { key: "cost", label: "Planned cost", kind: "money", hint: "₹ for the month" },
  { key: "ctr", label: "CTR", kind: "rate", hint: "% of impressions that click" },
  { key: "cpc", label: "CPC", kind: "money", hint: "₹ per click" },
  { key: "clickToLpv", label: "Click to LPV", kind: "rate", hint: "% of clicks that load the page" },
  { key: "clickToAtc", label: "Click to ATC", kind: "rate", hint: "% of clicks that add to cart" },
  { key: "atcToIc", label: "ATC to checkout", kind: "rate", hint: "% of carts that start checkout" },
  { key: "icToPur", label: "Checkout to purchase", kind: "rate", hint: "% of checkouts that buy" },
  { key: "aov", label: "AOV", kind: "money", hint: "₹ average order value" },
];

function UploadTab({ account, accountId, onSaved, presetMonth }) {
  const [mode, setMode] = useState("manual");     // "manual" (type the numbers) | "file" (upload a plan)
  const [parsed, setParsed] = useState(null);     // interpretWorkbook output (file mode)
  const [fileName, setFileName] = useState("");
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const [typed, setTyped] = useState({});         // { lineIndex: { key: "display string" } }
  const [manual, setManual] = useState([{ kind: "conversion", targeting: "" }]); // manual mode: the lines typed in (Conversion, TOF or MOF), each with optional targeting text
  const [suggest, setSuggest] = useState({ loading: false, data: null, error: "", used: false });
  const [month, setMonth] = useState(monthOptions()[3]);
  useEffect(() => { if (presetMonth && monthOptions().includes(presetMonth)) { setMonth(presetMonth); setOk(false); } }, [presetMonth]);
  const [ok, setOk] = useState(false);
  const [saving, setSaving] = useState(false);
  const [replace, setReplace] = useState(null);   // { uploadedBy, uploadedAt, fileName } | null
  const [saved, setSaved] = useState(null);
  const [existing, setExisting] = useState(null);   // the plan already saved for this account and month: { uploadedBy, uploadedAt, fileName, lines }
  const [loadedKey, setLoadedKey] = useState("");   // which account|month's saved plan is in the form (or was set aside), so it is not loaded again

  // a different ad account is a different plan: start the form over
  useEffect(() => { setManual([{ kind: "conversion", targeting: "" }]); setTyped({}); setOk(false); setSaved(null); setError(""); setSuggest({ loading: false, data: null, error: "", used: false }); setLoadedKey(""); }, [accountId]);
  // the plan saved for this account and month, if any
  useEffect(() => {
    setExisting(null);
    if (!accountId) return;
    let live = true;
    api(`/api/lt-plan/months?accountId=${accountId}&month=${month}`).then((j) => { if (live) setExisting(j.exists || null); }).catch(() => {});
    return () => { live = false; };
  }, [accountId, month, saved]);
  // puts a saved plan into the form: every line (Conversion, TOF, MOF) with the numbers that are typed in, so a person edits what is really saved
  function loadSaved(ex) {
    const ms = ex.lines.map((l) => ({ kind: lineKind(l), targeting: l.labels?.targeting || "", labels: l.labels || {} }));
    const t = {};
    ex.lines.forEach((l, i) => {
      const kind = ms[i].kind; const disp = {}; const entered = {};
      for (const inp of inputsFor(kind)) if (l.values?.[inp.key] != null) { disp[inp.key] = toDisplay(l.values[inp.key], inp.kind); entered[inp.key] = fromDisplay(disp[inp.key], inp.kind); }
      // a number that was typed over its formula when the plan was saved is shown as saved, not worked out again
      const re = reinterpretLine({ row: null, kind, labels: {}, raw: {} }, entered);
      for (const f of re.fields) { const sv = l.values?.[f.key]; if (sv != null && disp[f.key] == null && f.value != null && Math.abs(sv - f.value) > 0.005 * Math.max(Math.abs(sv), 1e-9)) disp[f.key] = toDisplay(sv, f.kind); }
      t[i] = disp;
    });
    setManual(ms); setTyped(t); setOk(false); setSaved(null); setError(""); setLoadedKey(`${accountId}|${month}`);
  }

  const manualParsed = useMemo(() => ({ lines: manual.map((l) => ({ row: null, kind: l.kind, labels: (() => { const lab = { ...(l.labels || {}), objective: OBJECTIVE_LABEL[l.kind], platform: l.labels?.platform || "Meta" }; if (l.targeting.trim()) lab.targeting = l.targeting.trim(); else delete lab.targeting; return lab; })(), raw: {} })) }), [manual]);
  const eff = mode === "manual" ? manualParsed : parsed;

  function switchMode(m) { setMode(m); setOk(false); setSaved(null); setError(""); setTyped({}); setManual([{ kind: "conversion", targeting: "" }]); setSuggest({ loading: false, data: null, error: "", used: false }); }

  async function onFile(file) {
    if (!file) return;
    setError(""); setParsed(null); setTyped({}); setOk(false); setSaved(null); setReading(true); setFileName(file.name);
    try {
      const out = interpretWorkbook(await readSheets(file));
      if (out.error) setError(out.error);
      else {
        setParsed(out);
        // the month the sheet names, when it names one
        const mn = monthFromName(out.lines[0]?.labels?.month);
        if (mn) { const opt = monthOptions().find((k) => Number(k.slice(5)) === mn); if (opt) setMonth(opt); }
        track("lt_plan_read", { lines: out.lines.length, missing: out.lines.reduce((t, l) => t + l.missing.length, 0) });
      }
    } catch (e) { setError(e.message || "This file could not be read."); }
    setReading(false);
  }

  // last month's numbers for this account, filled into the boxes (still editable)
  async function suggestFromLastMonth() {
    setSuggest({ loading: true, data: null, error: "", used: false }); setOk(false);
    try {
      const d = await api(`/api/lt-plan/suggest?accountId=${accountId}&month=${month}`);
      if (d.empty) { setSuggest({ loading: false, data: null, error: d.reason, used: false }); return; }
      // the first Conversion line gets the conversion campaigns' numbers; every TOF / MOF line gets that tag's campaigns' numbers
      const ci = manual.findIndex((x) => x.kind === "conversion");
      setTyped((t) => {
        const n = { ...t };
        manual.forEach((ml, li) => { const f = fillFor(ml.kind, d, li === ci); if (f) n[li] = f; });
        return n;
      });
      setSuggest({ loading: false, data: d, error: "", used: true });
      track("lt_plan_suggested", { partial: !!d.partial });
    } catch (e) { setSuggest({ loading: false, data: null, error: e.message, used: false }); }
  }

  // every line again with what the person typed over it
  const lines = useMemo(() => (eff ? eff.lines.map((l, i) => {
    const entered = {};
    for (const [k, str] of Object.entries(typed[i] || {})) { const m = metricsFor(l.kind || "conversion").find((x) => x.key === k); const v = m ? fromDisplay(str, m.kind) : null; if (v != null) entered[k] = v; }
    return reinterpretLine(l, entered);
  }) : []), [eff, typed]);

  const pristine = Object.keys(typed).length === 0 && manual.length === 1 && manual[0].kind === "conversion" && !manual[0].targeting;
  useEffect(() => { if (mode === "manual" && existing && pristine && loadedKey !== `${accountId}|${month}`) loadSaved(existing); }, [existing, mode, pristine, loadedKey, accountId, month]); // eslint-disable-line react-hooks/exhaustive-deps
  const onEdit = (i, key, str) => { setOk(false); setTyped((t) => ({ ...t, [i]: { ...(t[i] || {}), [key]: str } })); };
  const missing = lines.reduce((t, l) => t + l.fields.filter((f) => f.status === "missing").length, 0);
  const monthName = mode === "file" ? parsed?.lines[0]?.labels?.month : null;
  const monthMismatch = monthName && monthFromName(monthName) && monthFromName(monthName) !== Number(month.slice(5));
  const canSave = !!eff && !!accountId && missing === 0 && ok && !saving;
  const sug = suggest.data;

  async function save(overwrite) {
    setSaving(true); setError("");
    try {
      const payload = lines.map((l) => ({ labels: l.labels, values: Object.fromEntries(l.fields.map((f) => [f.key, f.value])) }));
      const source = mode === "manual" ? (suggest.used ? "Typed in (suggested from last month)" : "Typed in") : fileName;
      const j = await api("/api/lt-plan/save", { method: "POST", body: { accountId, month, fileName: source, lines: payload, overwrite } });
      setSaved({ ...j, month }); setReplace(null); track("lt_plan_saved", { replaced: !!j.replaced, lines: payload.length, mode, reach_lines: lines.filter((l) => l.kind === "tof" || l.kind === "mof").length });
      onSaved?.(month);
    } catch (e) {
      if (e.status === 409 && e.json?.exists) setReplace(e.json.exists); else setError(e.message);
    }
    setSaving(false);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <strong style={{ marginRight: 6 }}>1. How do you want to give the plan?</strong>
          {[["manual", "Type the numbers"], ["file", "Upload a file"]].map(([k, label]) => (
            <button key={k} type="button" onClick={() => switchMode(k)} className={mode === k ? `${styles.tab} ${styles.tabActive}` : styles.tab} style={{ margin: 0 }}>{label}</button>
          ))}
        </div>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "flex-end" }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 600 }}>Month of the plan
            <select className={styles.select} value={month} onChange={(e) => { setMonth(e.target.value); setOk(false); setSuggest((x) => ({ ...x, data: null, error: "" })); }}>{monthOptions().map((k) => <option key={k} value={k}>{monthLabel(k)}</option>)}</select>
          </label>
          <div style={{ fontSize: 13, paddingBottom: 6 }}>Ad account: <b>{account?.name || "select one at the top"}</b></div>
        </div>

        {mode === "file" && (
          <>
            <div className={styles.muted} style={{ fontSize: 13 }}>An Excel file with a sheet named like “Media Plan” (the Meta plan is picked out of it; the Google plan is ignored for now), or a CSV of the Meta plan. Lines marked TOF or MOF (in any column, or on a label row above them) are read as TOF / MOF plans; the rest as Conversion.</div>
            <input type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => onFile(e.target.files?.[0])} />
            {reading && <Loader inline label="Reading the file…" />}
          </>
        )}

        {mode === "manual" && (
          <>
            {existing && (
              <div style={{ border: "1px solid var(--border)", borderRadius: 12, padding: 12, display: "flex", gap: 12, justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", background: "var(--card)" }}>
                <div style={{ fontSize: 13 }}>
                  <b>{monthLabel(month)} already has a saved plan</b> for {account?.name || "this account"}: {existing.lines.length} line{existing.lines.length === 1 ? "" : "s"} ({existing.lines.map((l) => OBJECTIVE_LABEL[lineKind(l)]).join(", ")}), by {existing.uploadedBy}{existing.uploadedAt ? ` on ${new Date(existing.uploadedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}` : ""}{existing.fileName ? ` (${existing.fileName})` : ""}.
                  <div className={styles.muted} style={{ fontSize: 12 }}>{loadedKey === `${accountId}|${month}` && !pristine ? "Its numbers are in the form below. Change what you need and save: that replaces the saved plan (the old one is kept in the history)." : "Load it to see its numbers and edit them."}</div>
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <button type="button" className={styles.btnSecondary} onClick={() => loadSaved(existing)}>Show the saved plan</button>
                  <button type="button" className={styles.btnSecondary} onClick={() => { setManual([{ kind: "conversion", targeting: "" }]); setTyped({}); setOk(false); setLoadedKey(`${accountId}|${month}`); }}>Start from blank</button>
                </div>
              </div>
            )}
            <div className={styles.muted} style={{ fontSize: 13 }}>Type a few numbers per line and the rest of the plan is worked out for you. A plan can have a Conversion line and TOF / MOF lines (reach plans for top and middle of the funnel; the report finds their campaigns by “TOF” or “MOF” in the campaign name).</div>
            {manual.map((ml, li) => (
              <div key={li} style={{ border: "1px solid var(--border)", borderRadius: 12, padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <strong style={{ fontSize: 13 }}>Line {li + 1} · {OBJECTIVE_LABEL[ml.kind]}</strong>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <button type="button" className={styles.btnSecondary} disabled={!accountId || suggest.loading} onClick={suggestFromLastMonth}>{suggest.loading ? "Looking at last month…" : `Fill from last month (${monthLabel(suggest.data?.basisMonth || previousKey(month))})`}</button>
                    {manual.length > 1 && <button type="button" className={styles.btnSecondary} onClick={() => { setManual((m) => m.filter((_, k) => k !== li)); setTyped((t) => { const n = {}; Object.entries(t).forEach(([k, v]) => { const kk = Number(k); if (kk < li) n[kk] = v; else if (kk > li) n[kk - 1] = v; }); return n; }); setOk(false); }}>Remove</button>}
                  </div>
                </div>
                {ml.kind !== "conversion" && sug && <span className={styles.muted} style={{ fontSize: 12 }}>{sug.reach?.[ml.kind] ? `From ${monthLabel(sug.basisMonth)}${sug.partial ? ` up to ${sug.through}` : ""}: the ${OBJECTIVE_LABEL[ml.kind]} campaigns spent ${formatValue(sug.reach[ml.kind].facts.spend, "money")}. Change anything you like (frequency is not filled: Meta cannot add reach across campaigns).` : `No ${OBJECTIVE_LABEL[ml.kind]} campaigns (those with ${OBJECTIVE_LABEL[ml.kind]} in the name) delivered in ${monthLabel(sug.basisMonth)}, so there is nothing to fill.`}</span>}
                {ml.kind === "conversion" && sug && !sug.facts && <span className={styles.muted} style={{ fontSize: 12 }}>No conversion campaigns (those without TOF or MOF in the name) delivered in {monthLabel(sug.basisMonth)}.</span>}
                {ml.kind === "conversion" && sug?.facts && <span className={styles.muted} style={{ fontSize: 12 }}>From {monthLabel(sug.basisMonth)}{sug.partial ? ` up to ${sug.through}` : ""}: spent {formatValue(sug.facts.spend, "money")}, {formatValue(sug.facts.purchases, "count")} purchases, ROAS {sug.facts.roas != null ? sug.facts.roas.toFixed(2) : "—"}. Change anything you like.{sug.partial ? " That month is still running, so checkout to purchase may read low." : ""}</span>}
                {suggest.error && li === 0 && <div className={styles.muted} style={{ fontSize: 12 }}>{suggest.error}</div>}
                <div style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))" }}>
                  {inputsFor(ml.kind).map((i) => (
                    <label key={i.key} style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 600 }}>{i.label}
                      <input className={styles.select} inputMode="decimal" value={typed[li]?.[i.key] ?? ""} placeholder={i.kind === "rate" ? "e.g. 5.35" : "type a number"} onChange={(e) => onEdit(li, i.key, e.target.value)} />
                      <span className={styles.muted} style={{ fontSize: 11, fontWeight: 400 }}>{i.hint}</span>
                    </label>
                  ))}
                </div>
                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 600 }}>Targeting (optional, for the report)
                  <input className={styles.select} value={ml.targeting} maxLength={200} onChange={(e) => setManual((m) => m.map((x, k) => (k === li ? { ...x, targeting: e.target.value } : x)))} placeholder={ml.kind === "conversion" ? "e.g. Advantage+, Lookalike, Detailed Interest-Based" : "e.g. BAU North, Against negative PR"} />
                </label>
              </div>
            ))}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {[["conversion", "+ Add a Conversion line"], ["tof", "+ Add a TOF line"], ["mof", "+ Add a MOF line"]].map(([k, label]) => (
                <button key={k} type="button" className={styles.btnSecondary} onClick={() => { const at = manual.length; setManual((m) => [...m, { kind: k, targeting: "" }]); setOk(false); const f = suggest.data && k !== "conversion" ? fillFor(k, suggest.data) : null; if (f) setTyped((t) => ({ ...t, [at]: f })); }}>{label}</button>
              ))}
            </div>
          </>
        )}
        {error && <div className={styles.error}>{error}</div>}
      </section>

      {eff && (mode === "manual" ? manual.some((ml, li) => inputsFor(ml.kind).some((i) => typed[li]?.[i.key])) : true) && (
        <>
          <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <strong>2. {mode === "manual" ? "Check what the numbers add up to" : "Check that we understood it"}</strong>
            {mode === "file" ? (
              <>
                <div className={styles.muted} style={{ fontSize: 13 }}>Read the “{parsed.sheetName}” sheet{parsed.title ? `, block “${parsed.title}”` : ""}. Each value below is what we took from your file. Change any that is wrong; type the ones we could not read.</div>
                {parsed.note && <div className={styles.muted} style={{ fontSize: 12 }}>{parsed.note}</div>}
                {parsed.unknownHeaders?.length > 0 && <div className={styles.muted} style={{ fontSize: 12 }}>Columns I did not use: {parsed.unknownHeaders.join(", ")}.</div>}
              </>
            ) : <div className={styles.muted} style={{ fontSize: 13 }}>Worked out from the numbers you typed with the media plan formulae. Change a number above and this follows, or type over any value below (it then shows as “You entered”).</div>}
            {monthMismatch && <div className={styles.error} style={{ fontSize: 12 }}>The sheet says “{monthName}” but you chose {monthLabel(month)}. Check the month above.</div>}
            {missing > 0 && <div className={styles.error} style={{ fontSize: 12 }}>{mode === "manual" ? `Fill the remaining numbers above (${missing} value${missing > 1 ? "s" : ""} still cannot be worked out).` : `${missing} value${missing > 1 ? "s" : ""} could not be read or worked out. Fill the red rows.`}</div>}
          </section>
          {lines.map((l, i) => <ReviewLine key={i} line={l} index={i} entered={typed[i] || {}} onEdit={onEdit} many={lines.length > 1} title={mode === "manual" ? `Line ${i + 1}` : undefined} />)}
          <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <strong>3. Save</strong>
            <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13 }}>
              <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} disabled={missing > 0} />
              These numbers are right for {account?.name || "this account"} — {monthLabel(month)}.
            </label>
            <div><button type="button" className={styles.btnPrimary} disabled={!canSave} onClick={() => save(false)}>{saving ? "Saving…" : "Save the media plan"}</button></div>
            {saved && <div style={{ fontSize: 13 }}>✓ Saved the {monthLabel(saved.month)} plan{saved.replaced ? " (it replaced the earlier one)" : ""}. You can now make a report from the Reports tab.</div>}
          </section>
        </>
      )}

      {replace && (
        <div onClick={saving ? undefined : () => setReplace(null)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 900, padding: 16 }}>
          <div role="dialog" aria-label="Replace the media plan" onClick={(e) => e.stopPropagation()} style={{ background: "var(--bg)", color: "var(--t1)", border: "1px solid var(--border)", borderRadius: 14, padding: 22, width: "min(520px, 100%)", display: "flex", flexDirection: "column", gap: 12 }}>
            <strong style={{ fontSize: 16 }}>Replace the existing media plan?</strong>
            <span style={{ fontSize: 13 }}>{account?.name} already has a plan for {monthLabel(month)}, uploaded by {replace.uploadedBy}{replace.uploadedAt ? ` on ${new Date(replace.uploadedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}` : ""}{replace.fileName ? ` (${replace.fileName})` : ""}.</span>
            <span style={{ fontSize: 13 }}>Saving this one <b>overrides it</b>: reports will use the new numbers from now on. The old plan is kept in the history.</span>
            {error && <div className={styles.error}>{error}</div>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
              <button type="button" className={styles.btnSecondary} disabled={saving} onClick={() => setReplace(null)}>Cancel</button>
              <button type="button" className={styles.btnPrimary} disabled={saving} onClick={() => save(true)}>{saving ? "Replacing…" : "Replace it"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** The months a report can be made for: every month with a saved plan, plus this month and the 11 before it (no plan needed), newest first. */
function reportMonths(saved) {
  const byMonth = new Map(saved.map((x) => [x.month, { ...x, saved: true }]));
  const now = new Date();
  for (let i = 0; i < 12; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    if (!byMonth.has(key)) byMonth.set(key, { month: key, saved: false, current: i === 0 });
  }
  return [...byMonth.values()].sort((a, b) => (a.month < b.month ? 1 : -1));
}
const pctText = (v) => (v == null ? "—" : `${(v * 100).toLocaleString("en-IN", { maximumFractionDigits: 1 })}%`);
const dayText = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" }) : "");


const EMAIL_OK = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;

// After a report: look at it in Google Sheets, and send it by email to the people who follow this ad account. The list is shared by everyone who uses the account.
function ShareCard({ report, accountId, month, type, accountName, onClose }) {
  const [list, setList] = useState({ loading: true, items: [], error: "" });
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(false);
  const [note, setNote] = useState("");
  const [sent, setSent] = useState(null);
  const [error, setError] = useState("");
  const [sheetHint, setSheetHint] = useState(false);
  const [sheetUrl, setSheetUrl] = useState("");
  const [saved, setSaved] = useState(null);      // the Google Sheet already made for this account and month, if any
  const [askUpdate, setAskUpdate] = useState(false);
  const [shareNote, setShareNote] = useState(""); // who the sheet was shared with
  const [copied, setCopied] = useState(false);
  const [stale, setStale] = useState("");        // why the saved sheet could not be updated
  const [mailError, setMailError] = useState("");
  const [working, setWorking] = useState("");    // what the Google Sheet step is doing right now
  const [done, setDone] = useState("");          // "Created" / "Updated" after it worked

  useEffect(() => {
    setList({ loading: true, items: [], error: "" });
    api(`/api/lt-plan/recipients?accountId=${accountId}`).then((j) => setList({ loading: false, items: j.recipients || [], error: "" })).catch((e) => setList({ loading: false, items: [], error: e.message }));
  }, [accountId]);

  useEffect(() => {
    setSaved(null); setStale(""); setSheetUrl("");
    api(`/api/lt-plan/sheet?accountId=${accountId}&month=${month}&type=${type}`).then((j) => setSaved(j.sheet || null)).catch(() => {});
  }, [accountId, month, type]);
  const remember = (out, fresh) => api("/api/lt-plan/sheet", { method: "POST", body: { accountId, month, type, sheetId: out.id, url: out.url, fresh } }).then((j) => setSaved(j.sheet || null)).catch(() => {});

  async function change(method, addr) {
    setBusy(true); setMailError("");
    try { const j = await api("/api/lt-plan/recipients", { method, body: { accountId, email: addr } }); setList({ loading: false, items: j.recipients || [], error: "" }); if (method === "POST") setEmail(""); }
    catch (e) { setMailError(e.message); }
    setBusy(false);
  }
  const add = () => { const a = email.trim().toLowerCase(); if (!EMAIL_OK.test(a)) return setMailError("That does not look like an email address."); change("POST", a); };

  async function send() {
    setBusy(true); setMailError("");
    try { const j = await api("/api/lt-plan/send", { method: "POST", body: { accountId, month, type, note } }); setSent(j.to); setAsk(false); track("lt_report_emailed", { people: j.to.length }); }
    catch (e) { setMailError(e.message); }
    setBusy(false);
  }
  // The Google sign-in script is loaded as soon as the report shows, so the click can open Google's pop-up at once.
  useEffect(() => { if (sheetDriveConfigured()) loadGoogleSignIn().catch(() => {}); }, []);

  // A real Google Sheet in the person's own Drive (same Google keys as Launch Ad's "Choose from Google Drive"); without the keys, or if Google fails, the Excel is
  // downloaded and a blank Google Sheet opened to import it into.
  function download() { downloadXlsx(reportFileName(report), reportWorkbookBytes(report)); }
  // Browsers block a tab opened after a wait (Google's sign-in, the upload), which is why the sheet never opened by itself. So the tab is opened empty at the click,
  // while it still counts as the person's own action, and pointed at the sheet when it is ready. If even that is blocked, the link is shown below.
  // A browser lets one click open ONE pop-up. The first time (no Google token yet) that pop-up must be Google's sign-in, so no empty tab is opened then; the sheet's link is
  // shown to press instead. With a token already held, the empty tab is opened at the click and pointed at the sheet when it is ready.
  function blankTab() { if (sheetDriveConfigured() && !hasDriveToken()) return null; try { const w = window.open("about:blank", "_blank"); if (w) w.opener = null; return w || null; } catch { return null; } }
  const goTo = (w, url) => { try { if (w && !w.closed) { w.location.href = url; return true; } } catch { /* fall through */ } return false; };
  const closeTab = (w) => { try { w?.close(); } catch { /* nothing to close */ } };
  const gotSheet = (out, w) => {
    setSheetUrl(out.url); setStale("");
    setShareNote(out.shared?.length ? `Shared with ${out.shared.join(", ")} (can edit).` : out.failed?.length ? `Could not share it with ${out.failed.join(", ")} (it may be your own address, or Google refused).` : "");
    return goTo(w, out.url);
  };
  async function openSheets() {
    setBusy(true); setError(""); setSheetHint(false); setSheetUrl(""); setShareNote(""); setDone(""); setWorking("Waiting for Google, then making the sheet…");
    if (!sheetDriveConfigured()) { download(); window.open("https://sheets.new", "_blank", "noopener"); setSheetHint(true); track("lt_report_opened_in_sheets", { type, real: false }); setBusy(false); return; }
    const w = blankTab();
    try {
      const out = await createSheetInMyDrive({ name: sheetTitle(report), bytes: reportWorkbookBytes(report) });
      gotSheet(out, w); await remember(out, true); setDone("Created");
      track("lt_report_opened_in_sheets", { type, real: true });
    } catch (e) {
      closeTab(w);
      if (e.message !== "cancelled") { setError(e.message); download(); setSheetHint(true); track("lt_report_opened_in_sheets", { type, real: false }); }
    }
    setBusy(false); setWorking("");
  }
  const copyLink = (url) => { try { navigator.clipboard.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }, () => {}); } catch { /* the link is also shown as text */ } };

  // Updates the sheet made earlier: same file and link, content replaced with this report's numbers.
  async function updateSheet() {
    setBusy(true); setError(""); setStale(""); setShareNote(""); setDone(""); setWorking("Updating the sheet with the latest numbers…");
    const w = blankTab();
    try {
      const out = await updateSheetInMyDrive({ id: saved.sheetId, name: sheetTitle(report), bytes: reportWorkbookBytes(report) });
      setAskUpdate(false); gotSheet(out, w); await remember(out, false); setDone("Updated"); track("lt_report_sheet_updated", { type });
    } catch (e) {
      closeTab(w); setAskUpdate(false);
      if (e.message === "missing") setStale(`That sheet could not be updated: it was made by ${saved.createdBy} (or has been deleted). Make a new one instead; it will replace the saved link for everyone.`);
      else if (e.message !== "cancelled") setError(e.message);
    }
    setBusy(false); setWorking("");
  }

  const shown = sheetUrl || saved?.url || "";
  const shortUrl = shown.replace(/^https:\/\//, "").replace(/\?.*$/, "");
  const when = (t) => new Date(t).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const panel = { background: "var(--card)", border: "1px solid var(--border)", borderRadius: 14, padding: 16, display: "flex", flexDirection: "column", gap: 12 };
  const stepHead = (n, title, hint) => (
    <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
      <span style={{ width: 24, height: 24, borderRadius: 999, background: "var(--purple, #6d4aff)", color: "#fff", fontSize: 12, fontWeight: 800, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>{n}</span>
      <div><div style={{ fontWeight: 700, fontSize: 14 }}>{title}</div>{hint && <div className={styles.muted} style={{ fontSize: 12 }}>{hint}</div>}</div>
    </div>
  );
  const ok = { color: "#16a34a", fontSize: 13, fontWeight: 600 };
  const people = list.items.length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, padding: 22 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start" }}>
        <div>
          <div style={{ fontSize: 18, fontWeight: 800 }}>Share this report</div>
          <div className={styles.muted} style={{ fontSize: 13 }}>{accountName} · {monthLabel(month)}{report.range?.through ? ` · delivered up to ${dayText(report.range.through)}` : ""}</div>
        </div>
        {onClose && <button type="button" onClick={onClose} aria-label="Close" style={{ border: 0, background: "transparent", color: "inherit", fontSize: 24, lineHeight: 1, cursor: "pointer", padding: 4 }}>×</button>}
      </div>

      {/* 1 · Google Sheet */}
      <section style={panel}>
        {stepHead(1, "Look at it in Google Sheets", saved || sheetUrl ? "One sheet per account and month; refresh it instead of making a new one." : `Made in your Google Drive and shared (can edit) with ${DEFAULT_SHEET_SHARE.join(", ")}.`)}

        {working && <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13 }}><span className={`${styles.spinner} ${styles.spinnerSm}`} />{working}</div>}
        {!working && done && <div style={ok}>✓ {done === "Created" ? "Sheet created" : "Sheet updated with the latest numbers"}.{shareNote ? <span className={styles.muted} style={{ fontWeight: 400, fontSize: 12 }}> {shareNote}</span> : null}</div>}
        {stale && <div className={styles.error}>{stale}</div>}
        {error && !askUpdate && <div className={styles.error}>{error}</div>}

        {shown && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "stretch" }}>
              <a href={shown} target="_blank" rel="noopener noreferrer" title={shown} style={{ flex: 1, minWidth: 0, border: "1px solid var(--border)", borderRadius: 10, padding: "8px 12px", fontSize: 13, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", color: "inherit", textDecoration: "none", display: "flex", alignItems: "center" }}>{shortUrl}</a>
              <button type="button" className={styles.btnSecondary} onClick={() => copyLink(shown)}>{copied ? "Copied ✓" : "Copy link"}</button>
              <a className={styles.btnSecondary} href={shown} target="_blank" rel="noopener noreferrer" style={{ textDecoration: "none", display: "inline-flex", alignItems: "center" }}>Open ↗</a>
            </div>
            {saved && <div className={styles.muted} style={{ fontSize: 12 }}>Made by {saved.createdBy}{saved.updatedAt ? ` · last updated ${when(saved.updatedAt)} by ${saved.updatedBy}` : ""}</div>}
          </div>
        )}

        {askUpdate && saved ? (
          <div style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontSize: 13 }}><b>Replace everything in the sheet with these numbers?</b> The link stays the same, so anyone who has it sees the new numbers.</div>
            <div className={styles.muted} style={{ fontSize: 12 }}>Changes made by hand in the sheet (extra columns, notes, formatting) will be lost. Google keeps the old version under File → Version history.</div>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button type="button" className={styles.btnSecondary} disabled={busy} onClick={() => setAskUpdate(false)}>Cancel</button>
              <button type="button" className={styles.btnPrimary} disabled={busy} onClick={updateSheet}>Yes, refresh the sheet</button>
            </div>
          </div>
        ) : (
          !working && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              {saved && sheetDriveConfigured()
                ? <>
                    <button type="button" className={styles.btnPrimary} disabled={busy} onClick={() => { setAskUpdate(true); setError(""); setStale(""); setDone(""); }}>↻ Refresh with the latest numbers</button>
                    <button type="button" onClick={openSheets} disabled={busy} style={{ border: 0, background: "transparent", color: "inherit", textDecoration: "underline", fontSize: 13, cursor: "pointer" }}>Make a new sheet instead</button>
                  </>
                : <button type="button" className={styles.btnPrimary} disabled={busy} onClick={openSheets}>{sheetDriveConfigured() ? "Create the Google Sheet" : "Download and open Google Sheets"}</button>}
            </div>
          )
        )}
        {sheetHint && <div className={styles.muted} style={{ fontSize: 12 }}>Google Sheets could not be reached from here, so the Excel file was downloaded instead. In a blank Google Sheet (sheets.new) choose <b>File → Import → Upload</b> and pick the file.</div>}
      </section>

      {/* 2 · Email */}
      {report.combined ? <section style={panel}>{stepHead(2, "Send it by email", "Emailing the Meta + Google report is not available yet. Download the Excel file, or open the Google Sheet above, and send it from there.")}</section> : <section style={panel}>
        {stepHead(2, "Send it to the account owners and brand managers", "Everyone who uses this ad account sees the same list; changes apply to all of them. The Excel file is attached.")}
        {list.loading && <Loader inline label="Loading the list…" />}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {list.items.map((r) => (
            <span key={r.email} title={`Added by ${r.addedBy}`} style={{ display: "inline-flex", alignItems: "center", gap: 6, border: "1px solid var(--border)", borderRadius: 999, padding: "3px 6px 3px 12px", fontSize: 13 }}>
              {r.email}
              <button type="button" aria-label={`Remove ${r.email}`} disabled={busy} onClick={() => change("DELETE", r.email)} style={{ border: 0, background: "transparent", cursor: "pointer", fontSize: 14, lineHeight: 1, color: "inherit" }}>×</button>
            </span>
          ))}
          {!list.loading && !people && <span className={styles.muted} style={{ fontSize: 13 }}>No one is on the list yet. Add an address below.</span>}
        </div>
        <form onSubmit={(e) => { e.preventDefault(); add(); }} style={{ display: "flex", gap: 8 }}>
          <input className={styles.select} style={{ flex: 1, minWidth: 0 }} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" aria-label="Email address to add" />
          <button type="submit" className={styles.btnSecondary} disabled={busy || !email.trim()}>+ Add</button>
        </form>
        {(mailError || list.error) && <div className={styles.error}>{mailError || list.error}</div>}

        {ask ? (
          <div style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 600 }}>Add a short note (optional)
              <textarea className={styles.select} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Spends are slightly ahead this week." />
            </label>
            <span className={styles.muted} style={{ fontSize: 12 }}>Sent from Sentinel with your name; replies come to you. An email cannot be taken back once sent.</span>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button type="button" className={styles.btnSecondary} disabled={busy} onClick={() => setAsk(false)}>Cancel</button>
              <button type="button" className={styles.btnPrimary} disabled={busy} onClick={send}>{busy ? "Sending…" : `Send to ${people} ${people > 1 ? "people" : "person"}`}</button>
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <button type="button" className={styles.btnPrimary} disabled={busy || !people} onClick={() => { setAsk(true); setMailError(""); setSent(null); }}>{people ? `Send to ${people} ${people > 1 ? "people" : "person"}…` : "Send…"}</button>
            {sent && <span style={ok}>✓ Sent to {sent.join(", ")}</span>}
          </div>
        )}
      </section>}
    </div>
  );
}

// The home of the page: every ad account the person can use, with whether it has a media plan for the chosen month and the Google Sheet made for its report.
// Several accounts can be ticked and their reports made as Google Sheets in one go (plans are still added one account at a time).
function overviewMonths() {
  const now = new Date(), out = [];
  for (let i = -1; i < 12; i++) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`); }
  return out;
}
const rupees = (v) => (v == null ? "—" : formatValue(v, "money"));
const whenText = (t) => new Date(t).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });


// The report type a person picks is Meta basic or MTD; "Include Google Ads" (on by default) turns an MTD type into its Meta + Google version for paired accounts.
const COMBINED_OF = { meta_lt: "combined_lt", meta_mtd: "combined_mtd", meta_mtd_dod: "combined_mtd_dod" };
const PICKABLE_TYPES = REPORT_TYPES.filter((t) => !t.combined);
const DEFAULT_TYPE = "meta_mtd";
function GoogleToggle({ typeSel, on, setOn, disabled }) {
  return <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13, paddingBottom: 8 }}><input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} disabled={disabled} />Include Google Ads (paired accounts)</label>;
}

// the last report type a person picked (and whether Google was ticked) is remembered for them in this browser
function useRememberedType() {
  const { data: session } = useSession();
  const key = session?.user?.email ? `lt-report-pick:${session.user.email}` : null;
  const [typeSel, setTypeSel] = useState(DEFAULT_TYPE);
  const [withGoogle, setWithGoogle] = useState(true);
  useEffect(() => {
    if (!key) return;
    try { const v = JSON.parse(localStorage.getItem(key) || "null"); if (v && PICKABLE_TYPES.some((t) => t.id === v.type)) setTypeSel(v.type); if (v && typeof v.google === "boolean") setWithGoogle(v.google); } catch { /* nothing remembered */ }
  }, [key]);
  const save = (type, google) => { if (!key) return; try { localStorage.setItem(key, JSON.stringify({ type, google })); } catch { /* storage may be off */ } };
  return [typeSel, (t) => { setTypeSel(t); save(t, withGoogle); }, withGoogle, (g) => { setWithGoogle(g); save(typeSel, g); }];
}

function OverviewTab({ onGo, refreshKey }) {
  const [month, setMonth] = useState(() => overviewMonths()[1]);
  const [typeSel, setType, withGoogle, setWithGoogle] = useRememberedType();
  const type = (withGoogle && COMBINED_OF[typeSel]) || typeSel;
  const [data, setData] = useState({ loading: true, rows: [], error: "" });
  const [onlyPlans, setOnlyPlans] = useState(true);
  const [find, setFind] = useState("");
  const [sel, setSel] = useState(() => new Set());
  const [updateOld, setUpdateOld] = useState(true);
  const [run, setRun] = useState(null);   // { items: [{ accountId, name, state: waiting|working|done|failed, url, how, error }], finished, error }
  const [copied, setCopied] = useState(false);
  const [reload, setReload] = useState(0);
  const [pairs, setPairs] = useState({});   // meta account id -> its Google Ads pair (Account pairs tab)
  const isCombined = !!REPORT_TYPES.find((t) => t.id === type)?.combined;
  useEffect(() => { api("/api/lt-plan/pairs").then((r) => setPairs(Object.fromEntries((r.pairs || []).filter((p) => p.canUse !== false).map((p) => [p.metaAccountId, p])))).catch(() => {}); }, [refreshKey]);

  useEffect(() => {
    setData((d) => ({ ...d, loading: true, error: "" })); setSel(new Set());
    api(`/api/lt-plan/overview?month=${month}&type=${type}`).then((j) => setData({ loading: false, rows: j.rows || [], error: "" })).catch((e) => setData({ loading: false, rows: [], error: e.message }));
  }, [month, type, refreshKey, reload]);

  const withPlan = data.rows.filter((r) => r.hasPlan).length;
  const shown = data.rows.filter((r) => (!onlyPlans || r.hasPlan) && (!find.trim() || `${r.name} ${r.accountId}`.toLowerCase().includes(find.trim().toLowerCase())));
  const allTicked = shown.length > 0 && shown.every((r) => sel.has(r.accountId));
  const toggle = (id) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const toggleAll = () => setSel((s) => { const n = new Set(s); shown.forEach((r) => (allTicked ? n.delete(r.accountId) : n.add(r.accountId))); return n; });
  const picked = data.rows.filter((r) => sel.has(r.accountId));
  const busy = !!run && !run.finished;

  const patch = (i, p) => setRun((r) => ({ ...r, items: r.items.map((it, k) => (k === i ? { ...it, ...p } : it)) }));
  // kind "sheets": a Google Sheet per account (one Google sign-in). kind "excel": the Excel files only, saved together as one .zip (a single file when one account).
  async function makeAll(kind = "sheets") {
    if (!picked.length || busy) return;
    const excel = kind === "excel";
    if (!excel && !sheetDriveConfigured()) { setRun({ finished: true, items: [], kind, error: "Google Sheets is not set up on this site. Use “Download Excel files” instead, or the Reports tab." }); return; }
    const todo = picked.map((r) => ({ accountId: r.accountId, name: r.name, old: r.sheet, state: "waiting" }));
    setRun({ finished: false, items: todo, kind, phase: excel ? "" : "google" });
    try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch { /* scrolling is only a convenience */ }
    if (!excel) {
      try { await driveSignIn(); }
      catch (e) { setRun(e.message === "cancelled" ? null : { finished: true, items: [], kind, error: e.message }); return; }
      setRun((r) => ({ ...r, phase: "" }));
    }
    const files = [];
    let made = 0, stop = false, next = 0;
    const one = async (i) => {
      const t = todo[i];
      patch(i, { state: "working", step: "Reading this month's numbers from Meta…" });
      try {
        const rep = await api(`/api/lt-plan/report?accountId=${t.accountId}&month=${month}&type=${type}`);
        if (isCombined) { patch(i, { step: pairs[t.accountId] ? "Reading Google Ads…" : "No Google account paired, Meta only…" }); await attachGoogle(api, rep, pairs[t.accountId]); }
        const bytes = reportWorkbookBytes(rep);
        const mix = rep.combined ? (rep.google ? " · Meta + Google" : " · Meta only") : "";
        if (excel) {
          let name = reportFileName(rep);
          if (files.some((f) => f.name === name)) name = name.replace(/\.xlsx$/, ` (${t.accountId}).xlsx`);
          files.push({ name, data: bytes });
          patch(i, { state: "done", how: `Excel file ready${mix}${rep.googleNote && rep.google === null && pairs[t.accountId] ? ` · ${rep.googleNote}` : ""}`, noPlan: rep.hasPlan === false }); made++;
          return;
        }
        patch(i, { step: updateOld && t.old ? "Updating the existing Google Sheet…" : "Making the Google Sheet and sharing it…" });
        let out = null, fresh = true;
        if (updateOld && t.old) {
          try { out = await updateSheetInMyDrive({ id: t.old.sheetId, name: sheetTitle(rep), bytes }); fresh = false; }
          catch (e) { if (e.message !== "missing") throw e; }   // made by someone else, or deleted: a new one is made below
        }
        if (!out) patch(i, { step: "Making the Google Sheet and sharing it…" });
        if (!out) out = await createSheetInMyDrive({ name: sheetTitle(rep), bytes });
        patch(i, { step: "Saving the link…" });
        await api("/api/lt-plan/sheet", { method: "POST", body: { accountId: t.accountId, month, type, sheetId: out.id, url: out.url, fresh } }).catch(() => {});
        patch(i, { state: "done", url: out.url, how: `${!fresh ? "Sheet updated" : t.old ? "Sheet made new" : "Sheet created"}${mix}${rep.googleNote && rep.google === null && pairs[t.accountId] ? ` · ${rep.googleNote}` : ""}`, noPlan: rep.hasPlan === false }); made++;
      } catch (e) {
        if (e.message === "cancelled") { stop = true; patch(i, { state: "failed", error: "Google sign-in was closed." }); return; }
        patch(i, { state: "failed", error: e.message });
      }
    };
    // a few at a time: much faster than one by one, and still gentle on Meta's rate limits
    await Promise.all(Array.from({ length: Math.min(3, todo.length) }, async () => { while (!stop && next < todo.length) await one(next++); }));
    const zipName = `${isCombined ? "Meta + Google report" : "Meta reporting for LT"} - ${monthLabel(month)}.zip`;
    if (excel && files.length) saveFiles(files, zipName);
    setRun((r) => ({ ...r, finished: true, files: excel ? files : null, zipName }));
    track("lt_reports_bulk_made", { accounts: todo.length, made, kind, report: type });
    if (!excel) setReload((n) => n + 1);
  }
  const saveFiles = (files, zipName) => (files.length === 1 ? downloadXlsx(files[0].name, files[0].data) : downloadZip(zipName, files));
  // Opens every link in its own tab. Browsers may let only the first through, so say what happened.
  const [openMsg, setOpenMsg] = useState("");
  function openAll(urls) {
    let opened = 0;
    for (const u of urls) { try { if (window.open(u, "_blank", "noopener")) opened++; } catch { /* blocked */ } }
    setOpenMsg(opened < urls.length ? `Your browser opened ${opened} of ${urls.length} tabs. Allow pop-ups for this site (the icon in the address bar) and press the button again.` : "");
    track("lt_reports_bulk_opened", { links: urls.length, opened });
  }
  const doneItems = run?.items.filter((x) => x.state === "done") || [];
  const doneLinks = doneItems.filter((x) => x.url);
  const failedCount = run?.items.filter((x) => x.state === "failed").length || 0;
  const doneCount = doneItems.length + failedCount;
  const noun = run?.kind === "excel" ? "Excel files" : "Google Sheets";
  const copyLinks = () => { try { navigator.clipboard.writeText(doneLinks.map((x) => `${x.name}: ${x.url}`).join("\n")).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }, () => {}); } catch { /* the links are listed on screen */ } };

  const cell = { padding: "10px 8px", verticalAlign: "top" };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {run && (
        <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 12, border: "1px solid var(--border)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                <strong>{run.error ? "Could not start" : run.finished ? `Done: ${doneItems.length} of ${run.items.length} ${noun} ready` : `Making ${run.items.length} ${run.kind === "excel" ? "Excel file" : "Google Sheet"}${run.items.length === 1 ? "" : "s"}…`}</strong>
                <div style={{ display: "flex", gap: 8 }}>
                  {run.files?.length > 0 && <button type="button" className={styles.btnSecondary} onClick={() => saveFiles(run.files, run.zipName)}>Download again</button>}
                  {doneLinks.length > 0 && <button type="button" className={styles.btnSecondary} onClick={copyLinks}>{copied ? "Copied" : "Copy all links"}</button>}
                  {doneLinks.length > 0 && run.finished && <button type="button" className={styles.btnPrimary} onClick={() => openAll(doneLinks.map((x) => x.url))}>Open all {doneLinks.length}</button>}
                  {run.finished && <button type="button" className={styles.btnPrimary} onClick={() => { setRun(null); }}>Close</button>}
                </div>
              </div>
              {run.error && <div className={styles.error}>{run.error}</div>}
              {openMsg && <div style={{ color: "#b45309", fontSize: 12 }}>{openMsg}</div>}
              {run.files?.length > 1 && <div className={styles.muted} style={{ fontSize: 12 }}>Saved as one zip file: {run.zipName}</div>}
              {!run.error && (
                <div>
                  <div style={{ height: 8, borderRadius: 999, background: "var(--border)", overflow: "hidden" }} role="progressbar" aria-valuemin={0} aria-valuemax={run.items.length} aria-valuenow={doneCount}>
                    <div style={{ height: "100%", width: `${run.items.length ? Math.max(run.finished ? 100 : 4, (doneCount / run.items.length) * 100) : 0}%`, background: failedCount && run.finished ? "#f59e0b" : "var(--purple, #6d4aff)", transition: "width .4s ease" }} />
                  </div>
                  <div className={styles.muted} style={{ fontSize: 12, marginTop: 6 }}>
                    {run.phase === "google" ? "Waiting for you to allow Google Drive in the pop-up…" : run.finished ? `${doneCount} of ${run.items.length} finished${failedCount ? `, ${failedCount} failed` : ""}.` : `${doneCount} of ${run.items.length} finished. Keep this page open; three are made at a time. Sheets are shared (can edit) with ${DEFAULT_SHEET_SHARE.join(", ")}.`}
                  </div>
                </div>
              )}
              <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 280, overflowY: "auto" }}>
                {run.items.map((it) => (
                  <div key={it.accountId} style={{ display: "flex", gap: 12, alignItems: "center", fontSize: 13, padding: "8px 10px", borderRadius: 10, border: "1px solid var(--border)", background: it.state === "working" ? "var(--card)" : "transparent", opacity: it.state === "waiting" ? 0.6 : 1 }}>
                    <span style={{ width: 22, display: "inline-flex", justifyContent: "center", flexShrink: 0, fontSize: 16 }}>{it.state === "working" ? <span className={styles.spinner} style={{ width: 18, height: 18 }} /> : it.state === "done" ? <span style={{ color: "#16a34a", fontWeight: 800 }}>✓</span> : it.state === "failed" ? <span style={{ color: "#dc2626", fontWeight: 800 }}>✕</span> : <span className={styles.muted}>○</span>}</span>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 600 }}>{it.name}</div>
                      {it.state === "waiting" && <div className={styles.muted} style={{ fontSize: 12 }}>{run.phase === "google" ? "Waiting for Google" : "Waiting its turn"}</div>}
                      {it.state === "working" && <div className={styles.muted} style={{ fontSize: 12 }}>{it.step}</div>}
                      {it.state === "done" && <div className={styles.muted} style={{ fontSize: 12 }}>{it.how}{it.noPlan ? " · delivered numbers only" : ""}</div>}
                      {it.state === "failed" && <div style={{ color: "#dc2626", fontSize: 12 }}>{it.error}</div>}
                    </div>
                    {it.state === "done" && <a href={it.url} target="_blank" rel="noopener noreferrer" style={{ whiteSpace: "nowrap" }}>Open ↗</a>}
                  </div>
                ))}
              </div>
        </section>
      )}
      <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between" }}>
          <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "flex-end" }}>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 600 }}>Month
              <select className={styles.select} value={month} onChange={(e) => setMonth(e.target.value)} disabled={busy}>{overviewMonths().map((k) => <option key={k} value={k}>{monthLabel(k)}</option>)}</select>
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 600 }}>Type of report
              <select className={styles.select} value={typeSel} onChange={(e) => setType(e.target.value)} disabled={busy}>{PICKABLE_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select>
            </label>
            <GoogleToggle typeSel={typeSel} on={withGoogle} setOn={setWithGoogle} disabled={busy} />
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 600 }}>Find an account
              <input className={styles.select} value={find} onChange={(e) => setFind(e.target.value)} placeholder="Name or id" style={{ width: 200 }} />
            </label>
            <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13, paddingBottom: 8 }}><input type="checkbox" checked={onlyPlans} onChange={(e) => setOnlyPlans(e.target.checked)} />Only accounts with a plan</label>
          </div>
          {!data.loading && !data.error && <div style={{ fontSize: 13 }}><b>{withPlan}</b> of {data.rows.length} accounts have a plan for {monthLabel(month)}</div>}
        </div>
        {data.loading && <Loader inline label="Looking at your ad accounts…" />}
        {data.error && <div className={styles.error}>{data.error}</div>}
        {!data.loading && !data.error && shown.length === 0 && <span className={styles.muted} style={{ fontSize: 13 }}>{onlyPlans && data.rows.length ? `None of your accounts has a plan for ${monthLabel(month)} yet. Untick “Only accounts with a plan” to see all of them and add one.` : "No ad accounts found."}</span>}
        {shown.length > 0 && (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead><tr style={{ textAlign: "left" }}>
                <th style={{ ...cell, width: 28 }}><input type="checkbox" aria-label="Select all shown" checked={allTicked} onChange={toggleAll} disabled={busy} /></th>
                <th style={cell}>Ad account</th><th style={cell}>Media plan</th>{isCombined && <th style={{ ...cell, minWidth: 190 }}>Google Ads</th>}<th style={cell}>Google Sheet</th><th style={{ ...cell, textAlign: "right" }}>Plan</th>
              </tr></thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.accountId} style={{ borderTop: "1px solid var(--border)", background: sel.has(r.accountId) ? "var(--card)" : "transparent" }}>
                    <td style={cell}><input type="checkbox" aria-label={`Select ${r.name}`} checked={sel.has(r.accountId)} onChange={() => toggle(r.accountId)} disabled={busy} /></td>
                    <td style={cell}><div style={{ fontWeight: 600 }}>{r.name}</div><div className={styles.muted} style={{ fontSize: 11 }}>{r.accountId}</div></td>
                    <td style={cell}>{r.hasPlan
                      ? <><div><span style={{ color: "#16a34a", fontWeight: 700 }}>● Added</span> · budget {rupees(r.plan.budget)}</div><div className={styles.muted} style={{ fontSize: 11 }}>by {r.plan.uploadedBy} · {whenText(r.plan.uploadedAt)}{r.plan.lines > 1 ? ` · ${r.plan.lines} lines` : ""}</div></>
                      : <><div style={{ color: "#b45309", fontWeight: 700 }}>○ No plan yet</div><div className={styles.muted} style={{ fontSize: 11 }}>a report will show delivered numbers only</div></>}</td>
                    {isCombined && <td style={cell}>{pairs[r.accountId]
                      ? <>
                          <div style={{ fontWeight: 600 }}>{pairs[r.accountId].googleName || pairs[r.accountId].googleCustomerId}</div>
                          {r.googlePlan
                            ? <div style={{ fontSize: 12 }}><span style={{ color: "#16a34a", fontWeight: 700 }}>● Plan added</span> · {rupees(r.googlePlan.budget)}</div>
                            : <div style={{ fontSize: 12, color: "#b45309", fontWeight: 700 }}>○ No Google plan</div>}
                          <button type="button" className={styles.btnSecondary} style={{ padding: "3px 12px", fontSize: 12, marginTop: 4, whiteSpace: "nowrap" }} disabled={busy} onClick={() => onGo(r.accountId, "upload", month, "google")}>{r.googlePlan ? "Edit Google plan" : "Add Google plan"}</button>
                        </>
                      : <>
                          <div className={styles.muted} style={{ fontSize: 12 }}>Meta only</div>
                          <button type="button" className={styles.btnSecondary} style={{ padding: "3px 12px", fontSize: 12, marginTop: 4, whiteSpace: "nowrap" }} disabled={busy} onClick={() => onGo(r.accountId, "pairs", month)}>Pair a Google account</button>
                        </>}</td>}
                    <td style={cell}>{r.sheet
                      ? <><a href={r.sheet.url} target="_blank" rel="noopener noreferrer">Open sheet ↗</a><div className={styles.muted} style={{ fontSize: 11 }}>updated {whenText(r.sheet.updatedAt)} by {r.sheet.updatedBy}</div></>
                      : <span className={styles.muted}>Not made yet</span>}</td>
                    <td style={{ ...cell, textAlign: "right", whiteSpace: "nowrap" }}>
                      <button type="button" className={styles.btnSecondary} disabled={busy} onClick={() => onGo(r.accountId, "upload", month)}>{r.hasPlan ? "Edit plan" : "Add plan"}</button>{" "}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {picked.length > 0 && !busy && (
        <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 12, position: "sticky", bottom: 12, zIndex: 20, background: "var(--bg)", border: "1px solid var(--border)", boxShadow: "0 8px 24px rgba(0,0,0,.25)" }}>
          {(
            <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
              <div>
                <strong>{picked.length} account{picked.length === 1 ? "" : "s"} selected</strong>
                <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 13, marginTop: 4 }}>
                  <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="radio" name="sheetMode" checked={updateOld} onChange={() => setUpdateOld(true)} />Update existing sheet</label>
                  <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="radio" name="sheetMode" checked={!updateOld} onChange={() => setUpdateOld(false)} />Create new sheet</label>
                </div>
                {updateOld && picked.some((r) => !r.sheet) && <div className={styles.muted} style={{ fontSize: 12, marginTop: 2 }}>{picked.filter((r) => !r.sheet).length} of {picked.length} {picked.filter((r) => !r.sheet).length === 1 ? "has" : "have"} no sheet yet, so {picked.filter((r) => !r.sheet).length === 1 ? "a new one is" : "new ones are"} created.</div>}
                {openMsg && <div style={{ color: "#b45309", fontSize: 12, marginTop: 2 }}>{openMsg}</div>}
                {isCombined && picked.some((r) => !pairs[r.accountId]) && <div className={styles.muted} style={{ fontSize: 12, marginTop: 2 }}>{picked.filter((r) => !pairs[r.accountId]).length} of {picked.length} {picked.filter((r) => !pairs[r.accountId]).length === 1 ? "has" : "have"} no Google Ads account yet, so {picked.filter((r) => !pairs[r.accountId]).length === 1 ? "gets" : "get"} the Meta report only. Also on Google? <button type="button" className={styles.btnSecondary} style={{ padding: "1px 8px", fontSize: 11 }} onClick={() => onGo(picked.find((r) => !pairs[r.accountId]).accountId, "pairs", month)}>Pair a Google account</button></div>}
                {!isCombined && COMBINED_OF[typeSel] && picked.some((r) => pairs[r.accountId]) && <div className={styles.muted} style={{ fontSize: 12, marginTop: 2 }}>{picked.filter((r) => pairs[r.accountId]).length} of {picked.length} also {picked.filter((r) => pairs[r.accountId]).length === 1 ? "runs" : "run"} on Google. Add the Google Ads report too? <button type="button" className={styles.btnSecondary} style={{ padding: "1px 8px", fontSize: 11 }} onClick={() => setWithGoogle(true)}>Yes, include Google</button></div>}
                {picked.some((r) => !r.hasPlan) && <div className={styles.muted} style={{ fontSize: 12, marginTop: 2 }}>{picked.filter((r) => !r.hasPlan).length} without a plan will get delivered numbers only.</div>}
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button type="button" className={styles.btnSecondary} onClick={() => setSel(new Set())}>Clear</button>
                <button type="button" className={styles.btnSecondary} onClick={() => makeAll("excel")}>Download Excel</button>
                {picked.some((r) => r.sheet) && <button type="button" className={styles.btnSecondary} onClick={() => openAll(picked.filter((r) => r.sheet).map((r) => r.sheet.url))}>Open existing sheet{picked.filter((r) => r.sheet).length === 1 ? "" : "s"}</button>}
                <button type="button" className={styles.btnPrimary} onClick={() => makeAll("sheets")}>{updateOld ? "Update" : "Create"} {picked.length} sheet{picked.length === 1 ? "" : "s"}</button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function ReportTab({ account, accountId, refreshKey, presetMonth, onPairs }) {
  const [pairs, setPairs] = useState(null);
  useEffect(() => { api("/api/lt-plan/pairs").then((r) => setPairs(Object.fromEntries((r.pairs || []).filter((p) => p.canUse !== false).map((p) => [p.metaAccountId, p])))).catch(() => setPairs({})); }, [refreshKey]);
  const [months, setMonths] = useState({ loading: false, list: [], error: "" });
  const [month, setMonth] = useState("");
  const [typeSel, setType] = useRememberedType();
  const type = typeSel;   // this section makes Meta reports only: Google comes with the Overview's combined reports
  const [rep, setRep] = useState({ loading: false, data: null, error: "" });
  const [shareOpen, setShareOpen] = useState(false);

  useEffect(() => {
    setRep({ loading: false, data: null, error: "" });
    if (!accountId) { setMonths({ loading: false, list: [], error: "" }); return; }
    setMonths((m) => ({ ...m, loading: true, error: "" }));
    api(`/api/lt-plan/months?accountId=${accountId}`).then((j) => { const list = reportMonths(j.months || []); setMonths({ loading: false, list, error: "" }); setMonth((cur) => presetMonth && list.some((x) => x.month === presetMonth) ? presetMonth : list.some((x) => x.month === cur) ? cur : (list.find((x) => x.saved) || list.find((x) => x.current) || list[0])?.month || ""); })
      .catch((e) => setMonths({ loading: false, list: [], error: e.message }));
  }, [accountId, refreshKey, presetMonth]);

  async function generate() {
    setRep({ loading: true, data: null, error: "" }); setShareOpen(false);
    try {
      const d = await api(`/api/lt-plan/report?accountId=${accountId}&month=${month}&type=${type}`);
      if (REPORT_TYPES.find((t) => t.id === type)?.combined) await attachGoogle(api, d, pairs?.[accountId]);
      setRep({ loading: false, data: d, error: "" }); track("lt_report_made", { type, google: !!d.google });
    }
    catch (e) { setRep({ loading: false, data: null, error: e.message }); }
  }
  const d = rep.data;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <strong>Make a Meta report</strong>
        {!accountId && <span className={styles.muted} style={{ fontSize: 13 }}>Select an ad account at the top.</span>}
        {months.loading && <Loader inline label="Looking for saved plans…" />}
        {months.error && <div className={styles.error}>{months.error}</div>}
        {months.list.length > 0 && (
          <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "flex-end" }}>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 600 }}>Type of report
              <select className={styles.select} value={typeSel} onChange={(e) => setType(e.target.value)}>{PICKABLE_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select>
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 600 }}>Month
              <select className={styles.select} value={month} onChange={(e) => { setMonth(e.target.value); setRep({ loading: false, data: null, error: "" }); }}>{months.list.map((m) => <option key={m.month} value={m.month}>{monthLabel(m.month)}{m.saved ? "" : " (no plan)"}</option>)}</select>
            </label>
            <button type="button" className={styles.btnPrimary} disabled={!month || rep.loading} onClick={generate}>{rep.loading ? "Making the report…" : "Make the report"}</button>
          </div>
        )}
        {months.list.length > 0 && <span className={styles.muted} style={{ fontSize: 12 }}>{REPORT_TYPES.find((t) => t.id === type)?.description}</span>}
        {months.list.length > 0 && month && !months.list.find((x) => x.month === month)?.saved && <span className={styles.muted} style={{ fontSize: 12 }}>There is no media plan for {monthLabel(month)}, so the report will show delivered numbers only. That is fine for a first month or when you just want to share the raw numbers.</span>}
        {rep.error && <div className={styles.error}>{rep.error}</div>}
      </section>

      {d && (
        <>
          <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "flex-start" }}>
              <div>
                <strong>{d.title} — {d.accountName}</strong>
                <div className={styles.muted} style={{ fontSize: 12 }}>
                  {monthLabel(d.month)} · {d.range.state === "not_started" ? "no complete day yet, so nothing is delivered yet (reports run up to yesterday)" : `delivered ${dayText(d.range.since)} to ${dayText(d.range.through)} (${d.range.days} of ${d.range.monthDays} days${d.range.state === "complete" ? ", month over" : ", up to yesterday"})`}
                  {d.uploadedBy ? ` · plan saved by ${d.uploadedBy}` : ""}
                </div>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button type="button" className={styles.btnPrimary} onClick={() => { setShareOpen(true); track("lt_report_share_opened", { type: d.type }); }}>Review and share</button>
              <button type="button" className={styles.btnSecondary} onClick={() => { downloadXlsx(reportFileName(d), reportWorkbookBytes(d)); track("lt_report_downloaded", { type: d.type }); }}>Download Excel</button>
              </div>
            </div>
            {d.combined && (
              <div style={{ fontSize: 13, padding: "8px 12px", borderRadius: 10, border: "1px solid var(--border)", background: "var(--card)" }}>
                {d.google
                  ? <><strong>Google Ads</strong> · {d.google.accountName} · delivered {formatValue(d.google.totals.cost, "money")} spend, {formatValue(d.google.totals.value, "money")} revenue, {formatValue(d.google.totals.conversions, "count")} orders{d.google.totals.cost ? `, ROAS ${(d.google.totals.value / d.google.totals.cost).toFixed(2)}` : ""} · {d.google.plan ? `Google plan saved by ${d.google.plan.uploadedBy}` : "no Google plan saved, so the Google part shows delivered numbers only"}</>
                  : <span className={styles.muted}>{d.googleNote}</span>}
              </div>
            )}
            <div style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
              {(d.hasPlan === false ? [
                ["Spent so far", d.total.delivered ? formatValue(d.total.delivered.cost, "money") : "—"],
                ["Revenue", d.total.delivered ? formatValue(d.total.delivered.revenue, "money") : "—"],
                ["Orders", d.summary.deliveredOrders != null ? formatValue(d.summary.deliveredOrders, "count") : "—"],
                ["Cost per order", d.summary.deliveredCpo != null ? formatValue(d.summary.deliveredCpo, "money") : "—"],
              ] : [
                ["Planned budget", formatValue(d.summary.plannedBudget, "money")],
                ["Spent so far", d.total.delivered ? formatValue(d.total.delivered.cost, "money") : "—"],
                ["% budget consumed", pctText(d.summary.budgetConsumed)],
                ["% revenue achieved", pctText(d.summary.revenueAchieved)],
                ["Orders: planned → delivered", `${formatValue(d.summary.plannedOrders, "count")} → ${d.summary.deliveredOrders != null ? formatValue(d.summary.deliveredOrders, "count") : "—"}`],
                ["CPO: planned → delivered", `${formatValue(d.summary.plannedCpo, "money")} → ${d.summary.deliveredCpo != null ? formatValue(d.summary.deliveredCpo, "money") : "—"}`],
              ]).map(([k, v]) => (
                <div key={k} style={{ border: "1px solid var(--border)", borderRadius: 12, padding: 12 }}>
                  <div className={styles.muted} style={{ fontSize: 12 }}>{k}</div>
                  <div style={{ fontSize: 18, fontWeight: 800 }}>{v}</div>
                </div>
              ))}
            </div>
            {d.reach?.groups?.length > 0 && <div className={styles.muted} style={{ fontSize: 12 }}>TOF / MOF campaigns (found by those letters in the campaign name) are reported apart: planned {formatValue(d.summary.tofMofPlanned, "money")}, spent {d.summary.tofMofDelivered != null ? formatValue(d.summary.tofMofDelivered, "money") : "—"}. The numbers above are the conversion campaigns only.</div>}
            {d.summary.projectedSpend != null && <div className={styles.muted} style={{ fontSize: 12 }}>At this pace the month ends near {formatValue(d.summary.projectedSpend, "money")} of spend (budget {formatValue(d.summary.plannedBudget, "money")}).</div>}
          </section>

          <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <strong>{d.hasPlan === false ? "Delivered" : "Planned vs delivered"}{d.lines.length > 1 ? " (total of all plan lines)" : ""}</strong>
            {d.lines.length > 1 && <span className={styles.muted} style={{ fontSize: 12 }}>This plan has {d.lines.length} lines. Meta does not say which line a campaign belongs to, so delivered is compared on the total. The Excel file lists each line’s plan.</span>}
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead><tr style={{ textAlign: "left" }}><th style={{ padding: "6px 8px" }}>Metric</th>{d.hasPlan !== false && <th style={{ padding: "6px 8px", textAlign: "right" }}>Planned</th>}<th style={{ padding: "6px 8px", textAlign: "right" }}>Delivered</th></tr></thead>
                <tbody>
                  {METRICS.map((m) => (
                    <tr key={m.key} style={{ borderTop: "1px solid var(--border)" }}>
                      <td style={{ padding: "6px 8px", fontWeight: 600 }}>{m.key === "cost" ? "Spend" : m.label}</td>
                      {d.hasPlan !== false && <td style={{ padding: "6px 8px", textAlign: "right" }}>{formatValue(d.total.planned[m.key], m.kind)}</td>}
                      <td style={{ padding: "6px 8px", textAlign: "right" }}>{d.total.delivered ? formatValue(d.total.delivered[m.key], m.kind) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <span className={styles.muted} style={{ fontSize: 11 }}>{d.type === "meta_lt" ? "Delivered is the whole ad account (all campaigns)" : "Delivered is every campaign WITHOUT TOF or MOF in its name"} for the days above, from Meta: link clicks, landing page views, add to cart, checkouts initiated and purchases as the account's pixel records them.</span>
          </section>
          {d.reach?.groups?.length > 0 && (
            <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <strong>TOF / MOF campaigns</strong>
              <span className={styles.muted} style={{ fontSize: 12 }}>Campaigns with TOF or MOF in their name, planned (the reach plan) against delivered. They are not counted in the table above.</span>
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                  <thead>
                    <tr style={{ textAlign: "left" }}><th style={{ padding: "6px 8px" }}>Metric</th>{d.reach.groups.map((g) => <th key={g.kind} colSpan={2} style={{ padding: "6px 8px", textAlign: "center" }}>{g.label}</th>)}</tr>
                    <tr style={{ textAlign: "right" }}><th /> {d.reach.groups.map((g) => [<th key={`${g.kind}p`} style={{ padding: "2px 8px", fontWeight: 500 }}>Planned</th>, <th key={`${g.kind}d`} style={{ padding: "2px 8px", fontWeight: 500 }}>Delivered</th>])}</tr>
                  </thead>
                  <tbody>
                    {REACH_METRICS.filter((m) => !["frequency", "reach"].includes(m.key)).map((m) => (
                      <tr key={m.key} style={{ borderTop: "1px solid var(--border)" }}>
                        <td style={{ padding: "6px 8px", fontWeight: 600 }}>{m.key === "cost" ? "Spend" : m.label}</td>
                        {d.reach.groups.map((g) => [<td key={`${g.kind}p`} style={{ padding: "6px 8px", textAlign: "right" }}>{g.planned ? formatValue(g.planned[m.key], m.kind) : "—"}</td>, <td key={`${g.kind}d`} style={{ padding: "6px 8px", textAlign: "right" }}>{g.delivered ? formatValue(g.delivered[m.key], m.kind) : "—"}</td>])}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          {shareOpen && (
            <div onClick={() => setShareOpen(false)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 800, padding: 16 }}>
              <div role="dialog" aria-label="Review and share" onClick={(e) => e.stopPropagation()} style={{ background: "var(--bg)", color: "var(--t1)", width: "min(720px, 100%)", maxHeight: "90vh", overflowY: "auto", borderRadius: 14 }}>
                <ShareCard report={d} accountId={accountId} month={d.month} type={d.combined ? type : d.type} accountName={d.accountName} onClose={() => setShareOpen(false)} />
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// Google Ads (the only place Google Ads shows up for now): pick one account and dates, see the summary, export it to Excel or a Google Sheet.
function GoogleAdsTab() {
  const { data: session } = useSession();
  const allowed = !!session?.googleAds;
  const today = new Date(); const iso = (d) => d.toISOString().slice(0, 10);
  const [since, setSince] = useState(iso(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1))));
  const [until, setUntil] = useState(iso(new Date(Date.now() - 86400000)));
  const [accounts, setAccounts] = useState(null), [note, setNote] = useState("");
  const [pick, setPick] = useState("");
  const [data, setData] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(""), [sheet, setSheet] = useState("");
  const [view, setView] = useState("report");
  useEffect(() => {
    if (!allowed) return;
    api("/api/google-ads/accounts").then((r) => { setAccounts(r.accounts); if (!r.accounts.length) setNote(r.roots?.length ? `This Google login can open ${r.roots.length} Google Ads account${r.roots.length === 1 ? "" : "s"} (${r.roots.join(", ")}) but none has advertiser accounts to show. ${(r.notes || []).join(" | ")}` : "No Google Ads accounts were found for this Google login. Check that you signed in with the Google account that has access in Google Ads."); }).catch((e) => { setAccounts([]); setNote(e.message); });
  }, [allowed]);
  const options = (accounts || []).map((a) => ({ id: a.id, name: `${a.name} · ${a.id}` }));
  const chosen = (accounts || []).find((a) => a.id === pick);
  async function load() {
    setBusy(true); setError(""); setData(null); setSheet("");
    try { setData(await api(`/api/google-ads/summary?customerId=${chosen.id}&loginId=${chosen.loginId}&since=${since}&until=${until}`)); track("google_ads_summary_loaded"); }
    catch (e) { setError(e.message); }
    setBusy(false);
  }
  async function makeSheet() {
    setBusy(true); setError("");
    try { const out = await createSheetInMyDrive({ name: googleAdsSheetTitle(data), bytes: googleAdsWorkbookBytes(data) }); setSheet(out.url); track("google_ads_exported", { to: "sheet" }); }
    catch (e) { if (e.message !== "cancelled") setError(e.message); }
    setBusy(false);
  }
  const fmt = (n, d = 0) => Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: d, minimumFractionDigits: d });
  if (!session) return <Loader />;
  if (!allowed) return (
    <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <strong>Allow Google Ads access</strong>
      <div className={styles.muted} style={{ fontSize: 13 }}>Sign in with Google once more and tick the Google Ads permission. Your Facebook connection stays as it is.</div>
      <div><button type="button" className={styles.btnPrimary} onClick={() => signIn("google", { callbackUrl: "/media-plan-new" })}>Sign in with Google</button></div>
    </section>
  );
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "flex-end" }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 600 }}>Google Ads account{accounts ? ` (${accounts.length})` : ""}
            <AccountSelect accounts={options} value={pick} onChange={(id) => { setPick(id); setData(null); }} placeholder="Type a name or id…" loading={!accounts} style={{ minWidth: 320 }} />
          </label>
          {view === "report" && <>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 600 }}>From<input type="date" className={styles.select} value={since} max={until} onChange={(e) => setSince(e.target.value)} /></label>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 600 }}>To<input type="date" className={styles.select} value={until} min={since} onChange={(e) => setUntil(e.target.value)} /></label>
          <button type="button" className={styles.btnPrimary} disabled={!chosen || busy || !since || !until} onClick={load}>{busy && !data ? "Fetching…" : "Fetch data"}</button>
          </>}
        </div>
        {note && <div className={styles.muted} style={{ fontSize: 12 }}>{note}</div>}
        {error && <div className={styles.error}>{error}</div>}
      </section>
      {view === "report" && data && (
        <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
            <div><strong>{data.accountName}</strong><div className={styles.muted} style={{ fontSize: 12 }}>{data.since} to {data.until}{data.currency ? ` · ${data.currency}` : ""} · {data.campaigns.length} campaigns with activity{data.plan ? ` · plan: ${monthLabel(data.plan.month)}, saved by ${data.plan.uploadedBy}` : since.slice(0, 7) === until.slice(0, 7) ? " · no Google media plan saved for this month (see the Media plan tab)" : ""}</div></div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              {sheet && <a href={sheet} target="_blank" rel="noopener noreferrer">Open sheet ↗</a>}
              <button type="button" className={styles.btnSecondary} disabled={busy} onClick={() => { downloadXlsx(googleAdsFileName(data), googleAdsWorkbookBytes(data)); track("google_ads_exported", { to: "excel" }); }}>Download Excel</button>
              {sheetDriveConfigured() && <button type="button" className={styles.btnPrimary} disabled={busy} onClick={makeSheet}>{busy ? "Working…" : "Create Google Sheet"}</button>}
            </div>
          </div>
          <div style={{ display: "flex", gap: 24, flexWrap: "wrap", fontSize: 13 }}>
            {[["Cost", fmt(data.totals.cost, 2)], ["Impressions", fmt(data.totals.impressions)], ["Clicks", fmt(data.totals.clicks)], ["Conversions", fmt(data.totals.conversions, 2)], ["Conv. value", fmt(data.totals.value, 2)], ["ROAS", data.totals.cost ? fmt(data.totals.value / data.totals.cost, 2) : "—"]].map(([k, v]) => <div key={k}><div className={styles.muted} style={{ fontSize: 11 }}>{k}</div><strong>{v}</strong></div>)}
          </div>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead><tr style={{ textAlign: "left" }}><th>Campaign type</th><th>Campaigns</th><th>Cost</th><th>Clicks</th><th>Conversions</th><th>ROAS</th></tr></thead>
              <tbody>{data.byType.map((t) => <tr key={t.type}><td style={{ padding: "6px 8px 6px 0" }}>{t.type}</td><td>{t.campaigns}</td><td>{fmt(t.cost, 2)}</td><td>{fmt(t.clicks)}</td><td>{fmt(t.conversions, 2)}</td><td>{t.cost ? fmt(t.value / t.cost, 2) : "—"}</td></tr>)}</tbody>
            </table>
          </div>
          <div className={styles.muted} style={{ fontSize: 12 }}>The Excel file and the sheet follow the Google part of the MTD report: Summary, Google_Report (one row per ad unit) and Raw_Google (a row per campaign per day). Planned columns stay empty until there is a Google plan.</div>
        </section>
      )}
    </div>
  );
}

// Create a plan > Google Ads: the Google account is the one paired with the Meta account selected at the top (when there is one) or any account of the list.
function GooglePlanTab({ metaAccountId }) {
  const { data: session } = useSession();
  const allowed = !!session?.googleAds;
  const [accounts, setAccounts] = useState(null), [pairOf, setPairOf] = useState({}), [pick, setPick] = useState(""), [note, setNote] = useState("");
  useEffect(() => {
    if (!allowed) return;
    api("/api/google-ads/accounts").then((r) => setAccounts(r.accounts)).catch((e) => { setAccounts([]); setNote(e.message); });
    api("/api/lt-plan/pairs").then((r) => setPairOf(Object.fromEntries((r.pairs || []).filter((p) => p.canUse !== false).map((p) => [p.metaAccountId, p.googleCustomerId])))).catch(() => {});
  }, [allowed]);
  useEffect(() => { const want = pairOf[metaAccountId]; if (want) setPick(want); }, [metaAccountId, pairOf]);
  const options = (accounts || []).map((a) => ({ id: a.id, name: `${a.name} · ${a.id}` }));
  const chosen = (accounts || []).find((a) => a.id === pick);
  if (!session) return <Loader />;
  if (!allowed) return (
    <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <strong>Allow Google Ads access</strong>
      <div className={styles.muted} style={{ fontSize: 13 }}>Sign in with Google once more and tick the Google Ads permission. Your Facebook connection stays as it is.</div>
      <div><button type="button" className={styles.btnPrimary} onClick={() => signIn("google", { callbackUrl: "/media-plan-new" })}>Sign in with Google</button></div>
    </section>
  );
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 600 }}>Google Ads account{accounts ? ` (${accounts.length})` : ""}
          <AccountSelect accounts={options} value={pick} onChange={setPick} placeholder="Type a name or id…" loading={!accounts} style={{ minWidth: 320 }} />
        </label>
        {note && <div className={styles.muted} style={{ fontSize: 12 }}>{note}</div>}
        {metaAccountId && pairOf[metaAccountId] && pick === pairOf[metaAccountId] && <div className={styles.muted} style={{ fontSize: 12 }}>This is the Google account paired with the Meta account selected at the top.</div>}
      </section>
      <GoogleMediaPlan account={chosen} api={api} />
    </div>
  );
}

export default function MediaPlanNewPage() {
  const { adAccounts, accountsLoading, selectedAccountId, setSelectedAccountId } = useAccounts();
  const [tab, setTab] = useState("overview");
  const [refresh, setRefresh] = useState(0);
  const [presetMonth, setPresetMonth] = useState("");
  const [planFor, setPlanFor] = useState("meta");   // Create a plan: "meta" | "google"
  const goTo = (accountId, to, month, platform) => { setSelectedAccountId(accountId); setPresetMonth(month); if (platform) setPlanFor(platform); setTab(to); window.scrollTo?.({ top: 0 }); };
  const showMetaAccount = (tab === "upload" && planFor === "meta") || tab === "reports";
  const account = adAccounts.find((a) => a.id === selectedAccountId);
  return (
    <Layout>
      <Head><title>Media Plan (new) · Facebook Auth Dashboard</title></Head>
      <div className={styles.page}>
        <main className={styles.main} style={{ maxWidth: 1100, margin: "0 auto", display: "flex", flexDirection: "column", gap: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
            <div>
              <h1 className={styles.h1} style={{ margin: 0 }}>Media Plan</h1>
              <p className={styles.sub} style={{ marginTop: 6 }}>Media plans and reports for Meta Ads and Google Ads. Accounts that run on both can be paired, so one workbook covers the brand.</p>
            </div>
            {showMetaAccount && <div className={styles.headerPillRow} style={{ alignItems: "flex-end" }}>
              <LabeledPill label="Meta ad account">
                <AccountSelect accounts={adAccounts} value={selectedAccountId} onChange={setSelectedAccountId} placeholder="Select an ad account…" inputClassName={styles.headerPillSelect} inputStyle={{ width: 150, fontSize: 13 }} loading={accountsLoading} />
              </LabeledPill>
            </div>}
          </div>
          <div role="tablist" style={{ display: "flex", gap: 8 }}>
            {[["overview", "Overview"], ["upload", "Create a plan"], ["reports", "Meta Ads"], ["google", "Google Ads"], ["pairs", "Account pairs"]].map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={tab === k ? `${styles.tab} ${styles.tabActive}` : styles.tab} style={{ margin: 0, padding: "8px 16px", fontWeight: 700 }}>{label}</button>
            ))}
          </div>
          {tab === "upload" && (
            <div role="tablist" style={{ display: "flex", gap: 8 }}>
              {[["meta", "Meta Ads plan"], ["google", "Google Ads plan"]].map(([k, label]) => (
                <button key={k} type="button" role="tab" aria-selected={planFor === k} onClick={() => setPlanFor(k)} className={planFor === k ? `${styles.tab} ${styles.tabActive}` : styles.tab} style={{ margin: 0, padding: "6px 14px", fontWeight: 700, fontSize: 13 }}>{label}</button>
              ))}
            </div>
          )}
          <div hidden={tab !== "upload" || planFor !== "meta"}><UploadTab account={account} accountId={selectedAccountId} onSaved={() => setRefresh((n) => n + 1)} presetMonth={presetMonth} /></div>
          {tab === "upload" && planFor === "google" && <GooglePlanTab metaAccountId={selectedAccountId} />}
          {tab === "overview" && <OverviewTab onGo={goTo} refreshKey={refresh} />}
          {tab === "google" && <GoogleAdsTab />}
          {tab === "pairs" && <AccountPairs adAccounts={adAccounts} api={api} accountsLoading={accountsLoading} />}
          {tab === "reports" && <ReportTab account={account} accountId={selectedAccountId} refreshKey={refresh} presetMonth={presetMonth} onPairs={() => setTab("pairs")} />}
        </main>
      </div>
    </Layout>
  );
}

export async function getServerSideProps(context) {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session) return { redirect: { destination: "/", permanent: false } };
  return { props: { session: publicSession(session) } };
}
