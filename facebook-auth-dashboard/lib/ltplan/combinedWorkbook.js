// One workbook for a brand that advertises on Meta and on Google: the Meta MTD report's sheets (Media Plan, Meta_Report, Meta Funnel) and the Google ones
// (Google_Report, Google Media Plan, Raw_Google) behind a shared Summary like the "India Media Summary" of the Shesha MTD workbook: a Meta block, a Google block and
// an overall block (Meta + Google). A Planned column only exists where a plan was saved: a platform without one shows Delivered only, and the overall block shows
// Planned only when every platform in it has a plan. With one platform the report is simply that platform's own workbook.
import { buildWorkbook } from "../xlsxWriter";
import { mtdSheets } from "./mtdWorkbook";
import { googleAdsSheets } from "../googleAdsWorkbook";

const col = (i) => { let n = i + 1, s = ""; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; };
const ACC = '_(* #,##0_);_(* \\(#,##0\\);_(* "-"??_);_(@_)';
const INR = '_ [$₹-4009]\\ * #,##0_ ;_ [$₹-4009]\\ * \\-#,##0_ ;_ [$₹-4009]\\ * "-"??_ ;_ @_ ';
const CREAM = "FFF2CC", SILVER = "CCCCCC";
const monthName = (key) => new Date(`${key}-01T00:00:00Z`).toLocaleString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
const dateLabel = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");
const serial = (iso) => (iso ? (Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 86400000 : null);
const nz = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const div = (a, b) => (nz(a) != null && nz(b) ? a / b : null);

const ROWS = [
  [9, "Spends", "cost", ACC], [10, "Spend (MOF+TOF / Video)", "reach", ACC], [11, "Platform Revenue ", "revenue", ACC], [12, "Shopify Revenue ", null, ACC], [13, "IMPRESSIONS", "impressions", ACC],
  [14, "CLICKS", "clicks", ACC], [15, "CTR", null, "0.0%"], [16, "CPM", null, ACC], [17, "Purchases", "purchases", ACC], [18, "AOV ", null, ACC], [19, "CPP ", null, ACC],
  [20, "Platform ROAS", null, "#,##0.0"], [21, "Website ROAS", null, "#,##0.0"], [22, "Conversion rate", null, "0.00%"],
];
const RATIO = { 15: (c) => [`${c}14/${c}13`, (v) => div(v[14], v[13])], 16: (c) => [`${c}9/${c}13*1000`, (v) => (v[13] ? (v[9] / v[13]) * 1000 : null)], 18: (c) => [`${c}11/${c}17`, (v) => div(v[11], v[17])], 19: (c) => [`${c}9/${c}17`, (v) => div(v[9], v[17])], 20: (c) => [`${c}11/${c}9`, (v) => div(v[11], v[9])], 22: (c) => [`${c}17/${c}14`, (v) => div(v[17], v[14])] };

/** The Summary sheet from each platform's refs (see `.refs` on mtdSheets / googleAdsSheets). Either may be null. */
function summarySheet({ metaRefs, googleRefs, brand, month, end }) {
  const platforms = [metaRefs && { name: "Meta", r: metaRefs, get: (k) => (k === "reach" ? metaRefs.reach : metaRefs.conv[k]), plan: metaRefs.hasPlan }, googleRefs && { name: "Google", r: googleRefs, get: (k) => (k === "reach" ? (googleRefs.video ? { p: googleRefs.video.p, d: googleRefs.video.d } : null) : googleRefs.sales[k]), plan: googleRefs.hasPlan }].filter(Boolean);
  const allPlan = platforms.every((p) => p.plan);
  const cells = new Map(); const merges = [];
  const put = (ref, v, o = {}) => cells.set(ref, { v: v ?? null, ...o });
  const f = (ref, v, formula, o = {}) => cells.set(ref, { v: nz(v), f: formula, ...o });
  put("B2", `${brand} Media Summary`, { fill: CREAM, bold: true }); put("C2", "", { fill: CREAM }); merges.push("B2:C2");
  [["H2", "Current Month", "I2", monthName(month), null], ["H3", "Updated till", "I3", dateLabel(end), null], ["H4", "Reporting Date", "I4", serial(end), "mm-dd-yyyy"]].forEach(([hr, hv, vr, vv, fmt]) => { put(hr, hv, { fill: SILVER, bold: true }); put(vr, vv, { fmt }); });

  // a platform's block: label column, [Planned], Delivered
  const blockAt = (start, name, plan) => ({ name, label: col(start), p: plan ? col(start + 1) : null, d: col(start + (plan ? 2 : 1)), plan });
  let cursor = 10; // K
  const blocks = platforms.map((p) => { const b = blockAt(cursor, p.name, p.plan); cursor += (p.plan ? 3 : 2) + 2; return { ...p, ...b }; });
  const values = {};   // block name -> { p: {row: value}, d: {row: value} }
  for (const b of blocks) {
    put(`${b.label}7`, b.name, { bold: true }); put(`${b.d}7`, ""); put(`${b.label}7`, b.name, { bold: true }); merges.push(`${b.label}7:${b.d}7`);
    put(`${b.label}8`, " Metrics", { fill: CREAM, bold: true });
    if (b.p) put(`${b.p}8`, "Planned Metrics", { fill: CREAM, bold: true });
    put(`${b.d}8`, "Delivered Metrics", { fill: CREAM, bold: true });
    values[b.name] = { p: {}, d: {} };
    for (const [row, label, key, fmt] of ROWS) {
      put(`${b.label}${row}`, label, { wrap: true, align: "left" });
      for (const side of b.p ? ["p", "d"] : ["d"]) {
        const c = b[side], o = { fmt, align: "right" };
        if (key) {
          const ref = b.get(key)?.[side];
          if (ref) { f(`${c}${row}`, ref.v, ref.f, o); values[b.name][side][row] = nz(ref.v); } else put(`${c}${row}`, null, o);
        } else if (RATIO[row]) { const [fo, ev] = RATIO[row](c); const val = ev(values[b.name][side]); f(`${c}${row}`, val, `IFERROR(${fo},"")`, o); values[b.name][side][row] = val; }
        else put(`${c}${row}`, null, o);   // Shopify revenue and Website ROAS are filled in by hand
      }
    }
  }
  // the overall block (B:D): the platforms added up; ratios from its own cells
  const oc = { label: "B", p: allPlan ? "C" : null, d: allPlan ? "D" : "C" };
  put("B8", " Metrics", { fill: CREAM, bold: true });
  if (oc.p) put("C8", "Planned Metrics", { fill: CREAM, bold: true });
  put(`${oc.d}8`, "Delivered Metrics", { fill: CREAM, bold: true });
  const ov = { p: {}, d: {} };
  for (const [row, label, key, fmt] of ROWS) {
    put(`B${row}`, label, { wrap: true, align: "left" });
    for (const side of oc.p ? ["p", "d"] : ["d"]) {
      const c = oc[side], o = { fmt, align: "right" };
      if (key) {
        const parts = blocks.filter((b) => nz(values[b.name][side][row]) != null || b.get(key)?.[side]);
        const val = parts.reduce((t, b) => t + (values[b.name][side][row] || 0), 0);
        if (parts.length) { f(`${c}${row}`, val, parts.map((b) => `${b[side]}${row}`).join("+"), o); ov[side][row] = val; } else put(`${c}${row}`, null, o);
      } else if (RATIO[row]) { const [fo, ev] = RATIO[row](c); const val = ev(ov[side]); f(`${c}${row}`, val, `IFERROR(${fo},"")`, o); ov[side][row] = val; }
      else if (row === 12 && side === "p") { const val = nz(ov.p[11]) != null ? ov.p[11] * 0.86 : null; f(`${c}${row}`, val, `${c}11-14%*${c}11`, o); ov.p[12] = val; }
      else if (row === 21 && side === "p") { const val = ov.p[12] != null && ov.p[9] ? ov.p[12] / (ov.p[9] * 1.18) : null; f(`${c}${row}`, val, `IFERROR(${c}12/(${c}9+18%*${c}9),"")`, o); }
      else put(`${c}${row}`, null, o);
    }
  }
  // platform table (B3:E6): planned budget (or spends, when not every platform has a plan), orders, cost per order
  put("B3", "Platform", { bold: true, align: "left" }); put("C3", allPlan ? "Planned Budget" : "Spends", { bold: true }); put("D3", "Order", { bold: true }); put("E3", "CPO", { bold: true });
  const side = allPlan ? "p" : "d";
  blocks.forEach((b, i) => {
    const r = 4 + i;
    put(`B${r}`, `${b.name} `, { align: "left" });
    f(`C${r}`, values[b.name][side][9], `${b[side]}9`, { fmt: INR }); f(`D${r}`, values[b.name][side][17], `${b[side]}17`, { fmt: ACC });
    f(`E${r}`, div(values[b.name][side][9], values[b.name][side][17]), `IFERROR(C${r}/D${r},"")`, { fmt: INR, align: "right" });
  });
  const tr = 4 + blocks.length;
  put(`B${tr}`, "Total ", { align: "left" });
  f(`C${tr}`, ov[side][9], `SUM(C4:C${tr - 1})`, { fmt: INR }); f(`D${tr}`, ov[side][17], `SUM(D4:D${tr - 1})`, { fmt: ACC });
  f(`E${tr}`, div(ov[side][9], ov[side][17]), `IFERROR(C${tr}/D${tr},"")`, { fmt: INR, align: "right" });

  let maxR = 0, maxC = 0; const at = [];
  for (const [ref, cell] of cells) { const m = /^([A-Z]+)(\d+)$/.exec(ref); let c = 0; for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64; c -= 1; at.push([+m[2] - 1, c, cell]); maxR = Math.max(maxR, +m[2] - 1); maxC = Math.max(maxC, c); }
  const rows = Array.from({ length: maxR + 1 }, () => Array(maxC + 1).fill(null));
  for (const [r, c, cell] of at) rows[r][c] = cell;
  return { name: "Summary", rows, merges, widths: [3, 23.2, 17.1, 15.2, 12, 4, 4, 22.8, 15.8, 4, ...Array(maxC - 9).fill(15)], grid: false };
}

/** meta: a Meta MTD report (buildMtdReport) | null; google: a Google Ads report (accountSummary + plan) | null. -> the sheets of one workbook. */
export function combinedSheets({ meta, google, brand }) {
  const ms = meta ? mtdSheets(meta) : null, gs = google ? googleAdsSheets(google) : null;
  if (ms && !gs) return ms;
  if (gs && !ms) return gs;
  const name = brand || meta.accountName || google.accountName;
  const sum = summarySheet({ metaRefs: ms.refs, googleRefs: gs.refs, brand: name, month: meta.month, end: ms.refs.end || google.until });
  const metaRest = ms.filter((s) => s.name !== "Summary");
  const googleRest = gs.filter((s) => s.name !== "Summary").map((s) => (s.name === "Media Plan" ? { ...s, name: "Google Media Plan" } : s));
  const byName = (n) => [...metaRest, ...googleRest].find((s) => s.name === n);
  const order = ["Media Plan", "Google Media Plan", "Meta_Report", "Google_Report", "Meta Funnel", "Raw_Google"];
  const sheets = [sum, ...order.map(byName).filter(Boolean)];
  sheets.refs = { meta: ms.refs, google: gs.refs };
  return sheets;
}
export const combinedWorkbookBytes = (parts) => buildWorkbook({ sheets: combinedSheets(parts) });
/** Name of the Excel file. */
export const combinedFileName = ({ meta, google, brand }) => `${meta && google ? (meta.type === "meta_lt" ? "Meta reporting for LT + Google" : "Meta + Google MTD report") : meta ? (meta.type === "meta_lt" ? "Meta reporting for LT" : "Meta MTD report") : "Google Ads report"} - ${brand || meta?.accountName || google?.accountName} - ${meta?.month || google?.since?.slice(0, 7)}.xlsx`.replace(/[\\/:*?"<>|]/g, " ");
