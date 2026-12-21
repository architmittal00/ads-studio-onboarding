import { METRICS } from "./metrics";
import { buildWorkbook } from "../xlsxWriter";
import { mtdSheets } from "./mtdWorkbook";
import { combinedSheets, combinedFileName } from "./combinedWorkbook";
import { googleAdsSheets } from "../googleAdsWorkbook";

// The Excel file of a Meta reporting for LT report: the three sheets of the Studio Bagru workbook (Summary, Media Plan, Meta Report), built with live
// formulas the way that workbook is: the plan's calculated columns work out from the eight typed-in ones, the Meta Report's planned side points at the
// Media Plan sheet, its delivered ratios work out from the delivered amounts, and the Summary points at both. Every formula cell also carries its value,
// so readers that do not calculate still show numbers. `report` is what buildMetaLtReport returns.

const FMT = { money: "#,##0.00", count: "#,##0", rate: "0.00%", ratio: "0.00" };
const HEAD = "D9E2F3", SUB = "F2F2F2", TOTAL = "C9DAF8";
const KIND = Object.fromEntries(METRICS.map((m) => [m.key, m.kind]));
const col = (i) => { let n = i + 1, s = ""; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; };
const num = (v) => (v == null || !Number.isFinite(v) ? null : v);
const n = (v, kind, extra = {}) => ({ v: num(v), fmt: FMT[kind], ...extra });
/** A formula cell: its text and the number it works out to. */
const f = (formula, v, kind, extra = {}) => ({ f: formula, v: num(v), fmt: FMT[kind], ...extra });
/** A table cell in the report look: centred, in a thin box. Empty spacer cells (null) stay bare. */
const boxed = (c) => (c == null ? null : { ...(typeof c === "object" ? c : { v: c }), center: true, border: true });
const h = (v, fill = HEAD) => ({ v, bold: true, fill });
const monthLabel = (key) => new Date(`${key}-01T00:00:00Z`).toLocaleString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
const dateLabel = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");
const close = (a, b) => a != null && b != null && Math.abs(a - b) <= 1e-3 * Math.max(Math.abs(a), Math.abs(b), 1e-9);

// ── the Media Plan sheet: column letters are the original's (F = planned cost … X = CVR), data rows from row 4
const MP_FIRST = 5; // zero-based column of the first metric (F)
const MP = Object.fromEntries(METRICS.map((m, i) => [m.key, col(MP_FIRST + i)]));
// how each calculated plan column follows from the typed-in ones, on row r
const PLAN_FORMULAS = {
  clicks: (r) => `${MP.cost}${r}/${MP.cpc}${r}`, impressions: (r) => `${MP.clicks}${r}/${MP.ctr}${r}`, cpm: (r) => `${MP.cost}${r}/${MP.impressions}${r}*1000`,
  lpv: (r) => `${MP.clicks}${r}*${MP.clickToLpv}${r}`, atc: (r) => `${MP.clicks}${r}*${MP.clickToAtc}${r}`, ic: (r) => `${MP.atc}${r}*${MP.atcToIc}${r}`,
  purchases: (r) => `${MP.ic}${r}*${MP.icToPur}${r}`, revenue: (r) => `${MP.aov}${r}*${MP.purchases}${r}`, roas: (r) => `${MP.revenue}${r}/${MP.cost}${r}`,
  cpp: (r) => `${MP.cost}${r}/${MP.purchases}${r}`, cvr: (r) => `${MP.purchases}${r}/${MP.clicks}${r}`,
};
// the Total row: amounts are sums, ratios are worked out again from the sums
const SUMS = new Set(["cost", "impressions", "clicks", "lpv", "atc", "ic", "purchases", "revenue"]);
const TOTAL_FORMULAS = {
  ctr: (r) => `${MP.clicks}${r}/${MP.impressions}${r}`, cpc: (r) => `${MP.cost}${r}/${MP.clicks}${r}`, cpm: (r) => `${MP.cost}${r}/${MP.impressions}${r}*1000`,
  clickToLpv: (r) => `${MP.lpv}${r}/${MP.clicks}${r}`, clickToAtc: (r) => `${MP.atc}${r}/${MP.clicks}${r}`, atcToIc: (r) => `${MP.ic}${r}/${MP.atc}${r}`,
  icToPur: (r) => `${MP.purchases}${r}/${MP.ic}${r}`, roas: (r) => `${MP.revenue}${r}/${MP.cost}${r}`, cpp: (r) => `${MP.cost}${r}/${MP.purchases}${r}`,
  aov: (r) => `${MP.revenue}${r}/${MP.purchases}${r}`, cvr: (r) => `${MP.purchases}${r}/${MP.clicks}${r}`,
};

// ── the Meta Report sheet: six label columns, then a Planned and a Delivered column per metric
const MR_FIRST = 6;
const MR = Object.fromEntries(METRICS.map((m, i) => [m.key, { p: col(MR_FIRST + i * 2), d: col(MR_FIRST + i * 2 + 1) }]));
// delivered ratios from the delivered amounts on the same row (wrapped so an empty month shows blank, not #DIV/0!)
const D = (k, r) => `${MR[k].d}${r}`;
const DELIVERED_FORMULAS = {
  ctr: (r) => `${D("clicks", r)}/${D("impressions", r)}`, cpc: (r) => `${D("cost", r)}/${D("clicks", r)}`, cpm: (r) => `${D("cost", r)}/${D("impressions", r)}*1000`,
  clickToLpv: (r) => `${D("lpv", r)}/${D("clicks", r)}`, clickToAtc: (r) => `${D("atc", r)}/${D("clicks", r)}`, atcToIc: (r) => `${D("ic", r)}/${D("atc", r)}`,
  icToPur: (r) => `${D("purchases", r)}/${D("ic", r)}`, roas: (r) => `${D("revenue", r)}/${D("cost", r)}`, cpp: (r) => `${D("cost", r)}/${D("purchases", r)}`,
  aov: (r) => `${D("revenue", r)}/${D("purchases", r)}`, cvr: (r) => `${D("purchases", r)}/${D("clicks", r)}`,
};

// The plan as the workbook will hold it: wherever a calculated column still follows from the typed-in ones (within 0.1%), its number is replaced by exactly what the
// formula gives, in dependency order, so every stored value agrees with its own formula. A column the person typed over keeps their number (and no formula).
const ORDER = ["clicks", "impressions", "cpm", "lpv", "atc", "ic", "purchases", "revenue", "roas", "cpp", "cvr"];
function consistent(values) {
  const cur = { ...values }; const follows = {};
  for (const k of ORDER) { const fv = formulaValue(k, cur); if (close(cur[k], fv)) { cur[k] = fv; follows[k] = true; } }
  return { values: cur, follows };
}
/** The Total row's numbers: amounts added, ratios worked out again from the sums. */
function totalsOf(list) {
  const sum = (k) => list.reduce((t, v) => t + (v[k] || 0), 0);
  const t = {}; for (const k of SUMS) t[k] = sum(k);
  const d = (a, b) => (b ? a / b : null);
  Object.assign(t, { ctr: d(t.clicks, t.impressions), cpc: d(t.cost, t.clicks), cpm: t.impressions ? (t.cost / t.impressions) * 1000 : null, clickToLpv: d(t.lpv, t.clicks), clickToAtc: d(t.atc, t.clicks), atcToIc: d(t.ic, t.atc), icToPur: d(t.purchases, t.ic), roas: d(t.revenue, t.cost), cpp: d(t.cost, t.purchases), aov: d(t.revenue, t.purchases), cvr: d(t.purchases, t.clicks) });
  return t;
}

// A report with no media plan (a brand's first month, or someone who only wants the raw numbers): Delivered only, no Planned columns and no Media Plan sheet.
// Meta Report is one row: Platform, Month, Start date, End date, then one column per metric; its ratio columns work out from the amounts beside them, and the
// Summary points at that row.
function deliveredOnlySheets(report) {
  const { range } = report;
  const Dv = report.total.delivered;
  const FIRST = 4;
  const C = Object.fromEntries(METRICS.map((m, i) => [m.key, col(FIRST + i)]));
  const at = (k) => `${C[k]}2`;
  const RATIO = {
    ctr: `${at("clicks")}/${at("impressions")}`, cpc: `${at("cost")}/${at("clicks")}`, cpm: `${at("cost")}/${at("impressions")}*1000`, clickToLpv: `${at("lpv")}/${at("clicks")}`,
    clickToAtc: `${at("atc")}/${at("clicks")}`, atcToIc: `${at("ic")}/${at("atc")}`, icToPur: `${at("purchases")}/${at("ic")}`, roas: `${at("revenue")}/${at("cost")}`,
    cpp: `${at("cost")}/${at("purchases")}`, aov: `${at("revenue")}/${at("purchases")}`, cvr: `${at("purchases")}/${at("clicks")}`,
  };
  const reportRows = [
    [h("Platform"), h("Month"), h("Start date"), h("End date"), ...METRICS.map((m) => h(m.key === "cost" ? "Total cost" : m.label))],
    ["Meta", monthLabel(report.month), dateLabel(range.since), dateLabel(range.through || range.until),
      ...METRICS.map((m) => (!Dv ? n(null, m.kind) : RATIO[m.key] ? f(`IFERROR(${RATIO[m.key]},"")`, Dv[m.key], m.kind) : n(Dv[m.key], m.kind)))],
  ];
  const SUMMARY_ROWS = [["Spends", "cost", "money"], ["Platform revenue", "revenue", "money"], ["Impressions", "impressions", "count"], ["Clicks", "clicks", "count"],
    ["CPM", "cpm", "money"], ["CTR", "ctr", "rate"], ["Purchases", "purchases", "count"], ["AOV", "aov", "money"], ["CPP", "cpp", "money"], ["ROAS", "roas", "ratio"], ["Conv rate", "cvr", "rate"]];
  const summaryRows = [
    [],
    [null, h(`${report.accountName} Media Summary`, HEAD), h("", HEAD)],
    [],
    [null, h("Metrics"), h("Delivered"), null, null, null, null, null, null, h("Report till date", SUB), { v: range.through ? dateLabel(range.through) : "Not started" }],
    ...SUMMARY_ROWS.map(([label, key, kind]) => [null, label, Dv ? f(`'Meta Report'!${C[key]}2`, Dv[key], kind) : n(null, kind)]),
  ];
  const sheets = [
    { name: "Summary", rows: summaryRows, widths: [6, 22, 18, 6, 6, 6, 6, 6, 6, 22, 16], merges: ["B2:C2"] },
    { name: "Meta Report", rows: reportRows, widths: [11, 12, 13, 13, ...METRICS.map((m) => (m.key === "icToPur" || m.key === "cpp" ? 22 : 14))], freeze: { rows: 1, cols: 4 } },
  ];
  return sheets.map((sh) => ({ ...sh, grid: false, rows: sh.rows.map((row) => row.map(boxed)) }));
}

export function reportSheets(report) {
  if (report.combined) {
    // the MTD reports share one Summary with Google; the basic LT report keeps its own sheets and gets the Google sheets after them
    if (report.type === "meta_mtd" || report.type === "meta_mtd_dod") return combinedSheets({ meta: report, google: report.google || null });
    const lt = reportSheets({ ...report, combined: false });
    if (!report.google) return lt;
    return [...lt, ...googleAdsSheets(report.google).map((x) => ({ ...x, name: x.name === "Summary" ? "Google Summary" : x.name === "Media Plan" ? "Google Media Plan" : x.name }))];
  }
  if (report.type === "meta_mtd" || report.type === "meta_mtd_dod") return mtdSheets(report);
  if (report.hasPlan === false) return deliveredOnlySheets(report);
  const { range } = report;
  const Dv = report.total.delivered;
  const cons = report.lines.map((l) => consistent(l.planned));
  const lines = report.lines.map((l, i) => ({ ...l, planned: cons[i].values, follows: cons[i].follows }));
  const P = totalsOf(lines.map((l) => l.planned));
  const summary = { plannedBudget: P.cost, plannedOrders: P.purchases, plannedCpo: P.cpp, budgetConsumed: Dv && P.cost > 0 ? Dv.cost / P.cost : null, revenueAchieved: Dv && P.revenue > 0 ? Dv.revenue / P.revenue : null };
  const many = lines.length > 1;
  const mpTotalRow = 4 + lines.length;            // Media Plan: the Total row
  const mrTotalRow = many ? 3 + lines.length : 3; // Meta Report: the row that carries the whole delivered picture (the Total row, or the only line)

  // ── Media Plan
  const planHead = ["Objective", "Platform", "Targeting", "Month", ...METRICS.map((m) => (m.key === "cost" ? "Planned Cost" : m.label))];
  const labelCells = (l) => [l.labels.objective || "", l.labels.platform || "", l.labels.targeting || "", l.labels.month || monthLabel(report.month)];
  const planRows = [
    [],
    [null, h("Meta Media Plan", HEAD), h("", HEAD)],
    [null, ...planHead.map((x) => h(x))],
    ...lines.map((l, i) => {
      const r = 4 + i;
      return [null, ...labelCells(l), ...METRICS.map((m) => {
        const ff = PLAN_FORMULAS[m.key];
        // a calculated column keeps its formula unless the person typed over it (then its stored number no longer follows from the others)
        return ff && l.follows[m.key] ? f(ff(r), l.planned[m.key], m.kind) : n(l.planned[m.key], m.kind);
      })];
    }),
    [null, { v: "Total", bold: true, fill: TOTAL }, "", "", "", ...METRICS.map((m) => {
      const first = MP[m.key] + "4", last = MP[m.key] + (3 + lines.length);
      if (SUMS.has(m.key)) return f(`SUM(${first}:${last})`, P[m.key], m.kind, { bold: true });
      const tf = TOTAL_FORMULAS[m.key];
      return tf ? f(tf(mpTotalRow), P[m.key], m.kind, { bold: true }) : n(P[m.key], m.kind, { bold: true });
    })],
  ];

  // ── Meta Report
  const rHead1 = ["Objective", "Platform", "Targeting", "Month", "Start date", "End date"];
  const group = METRICS.flatMap((m) => [h(m.key === "cost" ? "Total cost" : m.label), h("")]);
  const sub = METRICS.flatMap(() => [h("Planned", SUB), h("Delivered", SUB)]);
  const merges = [...rHead1.map((_, i) => `${col(i)}1:${col(i)}2`), ...METRICS.map((_, i) => `${col(MR_FIRST + i * 2)}1:${col(MR_FIRST + i * 2 + 1)}1`)];
  const dateCells = [dateLabel(range.since), dateLabel(range.through || range.until)];
  // planned = the Media Plan sheet's cell; delivered amounts are numbers, delivered ratios are formulas
  const rowFor = (labels, planRow, delivered, sheetRow, bold) => [
    labels.objective || "", labels.platform || "", labels.targeting || "", labels.month || monthLabel(report.month), ...dateCells,
    ...METRICS.flatMap((m) => {
      const planned = planRow.values;
      const pc = f(`'Media Plan'!${MP[m.key]}${planRow.row}`, planned[m.key], m.kind, bold ? { bold: true } : {});
      let dc;
      if (!delivered) dc = n(null, m.kind);
      else if (DELIVERED_FORMULAS[m.key]) dc = f(`IFERROR(${DELIVERED_FORMULAS[m.key](sheetRow)},"")`, delivered[m.key], m.kind, bold ? { bold: true } : {});
      else dc = n(delivered[m.key], m.kind, bold ? { bold: true } : {});
      return [pc, dc];
    }),
  ];
  const reportRows = [
    [...rHead1.map((x) => h(x)), ...group],
    [...rHead1.map(() => h("", HEAD)), ...sub],
    ...lines.map((l, i) => rowFor(l.labels, { values: l.planned, row: 4 + i }, l.delivered || null, 3 + i, false)),
    ...(many ? [rowFor({ objective: "Total" }, { values: P, row: mpTotalRow }, Dv, mrTotalRow, true)] : []),
  ];

  // ── Summary: points at the Media Plan total row and the Meta Report row that carries delivered
  const MPT = (k) => `'Media Plan'!${MP[k]}${mpTotalRow}`;
  const MRD = (k) => `'Meta Report'!${MR[k].d}${mrTotalRow}`;
  const SUMMARY_ROWS = [["Spends", "cost", "money"], ["Platform revenue", "revenue", "money"], ["Impressions", "impressions", "count"], ["Clicks", "clicks", "count"],
    ["CPM", "cpm", "money"], ["CTR", "ctr", "rate"], ["Purchases", "purchases", "count"], ["AOV", "aov", "money"], ["CPP", "cpp", "money"], ["ROAS", "roas", "ratio"], ["Conv rate", "cvr", "rate"]];
  const ROW0 = 8; // the first metric row (Spends) of the table
  const at = (key) => ROW0 + SUMMARY_ROWS.findIndex((x) => x[1] === key);
  // ratios inside the Summary work out from its own cells, as in the original
  const SUMMARY_RATIOS = {
    cpm: (c) => `${c}${at("cost")}/${c}${at("impressions")}*1000`, ctr: (c) => `${c}${at("clicks")}/${c}${at("impressions")}`, aov: (c) => `${c}${at("revenue")}/${c}${at("purchases")}`,
    cpp: (c) => `${c}${at("cost")}/${c}${at("purchases")}`, roas: (c) => `${c}${at("revenue")}/${c}${at("cost")}`, cvr: (c) => `${c}${at("purchases")}/${c}${at("clicks")}`,
  };
  const cell = (c, key, kind, source, value) => {
    if (value == null && c === "D") return n(null, kind);
    return SUMMARY_RATIOS[key] ? f(SUMMARY_RATIOS[key](c), value, kind) : f(source(key), value, kind);
  };
  const summaryRows = [
    [],
    [null, h(`${report.accountName} Media Summary`, HEAD), h("", HEAD), h("", HEAD), h("", HEAD)],
    [null, h("Account"), h("Planned budget"), h("Orders"), h("CPO")],
    [null, "Meta", f(MPT("cost"), summary.plannedBudget, "money"), f(MPT("purchases"), summary.plannedOrders, "count"), f("C4/D4", summary.plannedCpo, "money")],
    [null, { v: "Total", bold: true }, f("SUM(C4)", summary.plannedBudget, "money", { bold: true }), f("SUM(D4)", summary.plannedOrders, "count", { bold: true }), f("C5/D5", summary.plannedCpo, "money", { bold: true })],
    [],
    [null, h("Metrics"), h("Planned"), h("Delivered"), null, null, null, null, null, h("Report till date", SUB), { v: range.through ? dateLabel(range.through) : "Not started" }],
    ...SUMMARY_ROWS.map(([label, key, kind], i) => [
      null, label, cell("C", key, kind, MPT, P[key]), cell("D", key, kind, MRD, Dv?.[key]),
      ...(i === 0 ? [null, null, null, null, null, h("% budget consumed", SUB), Dv ? f(`D${at("cost")}/C4`, summary.budgetConsumed, "rate") : n(null, "rate")]
        : i === 1 ? [null, null, null, null, null, h("% revenue achieved", SUB), Dv ? f(`D${at("revenue")}/C${at("revenue")}`, summary.revenueAchieved, "rate") : n(null, "rate")] : []),
    ]),
  ];

  // The look of the Studio Bagru workbook: every filled cell of a table is centred in a thin black box, the Total label spans B:E, gridlines are off
  const mpMerges = ["B2:C2", `B${mpTotalRow}:E${mpTotalRow}`];
  const sheets = [
    { name: "Summary", rows: summaryRows, widths: [6, 22, 18, 18, 14, 6, 6, 6, 6, 22, 16], merges: ["B2:E2"] },
    { name: "Media Plan", rows: planRows, widths: [6, 16, 12, 41, 10, 13, ...METRICS.slice(1).map((m) => (m.key === "icToPur" || m.key === "cpp" ? 20 : 12))], merges: mpMerges, freeze: { rows: 3 } },
    { name: "Meta Report", rows: reportRows, widths: [11, 10, 41, 11, 12, 12, ...METRICS.flatMap((m) => (m.key === "icToPur" || m.key === "cpp" || m.key === "atcToIc" ? [11, 11] : [10, 10]))], merges, freeze: { rows: 2, cols: 4 } },
  ];
  return sheets.map((sh) => ({ ...sh, grid: false, rows: sh.rows.map((row) => row.map(boxed)) }));
}

// what a calculated plan column should equal given the others (used to decide whether its formula still holds)
function formulaValue(key, v) {
  const d = (a, b) => (b ? a / b : null);
  switch (key) {
    case "clicks": return d(v.cost, v.cpc);
    case "impressions": return d(v.clicks, v.ctr);
    case "cpm": return v.impressions ? (v.cost / v.impressions) * 1000 : null;
    case "lpv": return v.clicks * v.clickToLpv;
    case "atc": return v.clicks * v.clickToAtc;
    case "ic": return v.atc * v.atcToIc;
    case "purchases": return v.ic * v.icToPur;
    case "revenue": return v.aov * v.purchases;
    case "roas": return d(v.revenue, v.cost);
    case "cpp": return d(v.cost, v.purchases);
    case "cvr": return d(v.purchases, v.clicks);
    default: return null;
  }
}

export const reportWorkbookBytes = (report) => buildWorkbook({ sheets: reportSheets(report) });
export const reportFileName = (report) => report.combined ? combinedFileName({ meta: report, google: report.google || null }) : `${report.type === "meta_mtd" || report.type === "meta_mtd_dod" ? "Meta MTD report" : "Meta reporting for LT"} - ${report.accountName} - ${report.month}.xlsx`.replace(/[\\/:*?"<>|]/g, " ");

/** Name of the Google Sheet: "<Account> Media Plan & Report - December 2026 - 21 Dec 2026" (the last part is the day it was made or refreshed). */
export const sheetTitle = (report, today = new Date()) => {
  const month = new Date(`${report.month}-01T00:00:00Z`).toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  const day = today.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  return `${report.accountName} Media Plan & Report - ${month} - ${day}`.replace(/[\\/:*?"<>|]/g, " ");
};
