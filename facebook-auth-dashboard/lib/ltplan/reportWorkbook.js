import { METRICS } from "./metrics";
import { buildWorkbook } from "../xlsxWriter";

// The Excel file of a Meta reporting for LT report: the three sheets of the Studio Bagru workbook (Summary, Media Plan, Meta Report), with the
// plan and delivered values written as numbers. `report` is what buildMetaLtReport returns.

const FMT = { money: "#,##0.00", count: "#,##0", rate: "0.00%", ratio: "0.00" };
const HEAD = "D9E2F3", SUB = "F2F2F2";
const n = (v, kind, extra = {}) => ({ v: v == null || !Number.isFinite(v) ? null : v, fmt: FMT[kind], ...extra });
const h = (v, fill = HEAD) => ({ v, bold: true, fill });
const monthLabel = (key) => new Date(`${key}-01T00:00:00Z`).toLocaleString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
const dateLabel = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");
const COLS = Object.fromEntries(METRICS.map((m) => [m.key, m]));

export function reportSheets(report) {
  const { total, lines, summary, range } = report;
  const P = total.planned, D = total.delivered;

  // ── Summary
  const metricRows = [
    ["Spends", "cost", "money"], ["Platform revenue", "revenue", "money"], ["Impressions", "impressions", "count"], ["Clicks", "clicks", "count"],
    ["CPM", "cpm", "money"], ["CTR", "ctr", "rate"], ["Purchases", "purchases", "count"], ["AOV", "aov", "money"], ["CPP", "cpp", "money"], ["ROAS", "roas", "ratio"], ["Conv rate", "cvr", "rate"],
  ];
  const summaryRows = [
    [],
    [null, h(`${report.accountName} Media Summary`, HEAD), h("", HEAD)],
    [null, h("Account"), h("Planned budget"), h("Orders"), h("CPO")],
    [null, "Meta", n(summary.plannedBudget, "money"), n(summary.plannedOrders, "count"), n(summary.plannedCpo, "money")],
    [null, { v: "Total", bold: true }, n(summary.plannedBudget, "money", { bold: true }), n(summary.plannedOrders, "count", { bold: true }), n(summary.plannedCpo, "money", { bold: true })],
    [],
    [null, h("Metrics"), h("Planned"), h("Delivered"), null, null, null, null, null, h("Report till date", SUB), { v: range.through ? dateLabel(range.through) : "Not started" }],
    ...metricRows.map(([label, key, kind], i) => [null, label, n(P[key], kind), n(D?.[key], kind), ...(i === 0 ? [null, null, null, null, null, h("% budget consumed", SUB), n(summary.budgetConsumed, "rate")] : i === 1 ? [null, null, null, null, null, h("% revenue achieved", SUB), n(summary.revenueAchieved, "rate")] : [])]),
  ];

  // ── Media Plan
  const planHead = ["Objective", "Platform", "Targeting", "Month", ...METRICS.map((m) => (m.key === "cost" ? "Planned Cost" : m.label))];
  const labelCells = (l) => [l.labels.objective || "", l.labels.platform || "", l.labels.targeting || "", l.labels.month || monthLabel(report.month)];
  const planRows = [
    [],
    [null, h("Meta Media Plan", HEAD)],
    [null, ...planHead.map((x) => h(x))],
    ...lines.map((l) => [null, ...labelCells(l), ...METRICS.map((m) => n(l.planned[m.key], m.kind))]),
    [null, { v: "Total", bold: true }, "", "", "", ...METRICS.map((m) => n(P[m.key], m.kind, { bold: true }))],
  ];

  // ── Meta Report: every metric has a Planned and a Delivered column
  const rHead1 = ["Objective", "Platform", "Targeting", "Month", "Start date", "End date"];
  const group = METRICS.flatMap((m) => [h(m.key === "cost" ? "Total cost" : m.label), h("")]);
  const sub = METRICS.flatMap(() => [h("Planned", SUB), h("Delivered", SUB)]);
  const merges = METRICS.map((_, i) => { const c = 6 + i * 2; const col = (x) => { let k = x + 1, s = ""; while (k > 0) { const r = (k - 1) % 26; s = String.fromCharCode(65 + r) + s; k = Math.floor((k - 1) / 26); } return s; }; return `${col(c)}1:${col(c + 1)}1`; });
  const dateCells = [dateLabel(range.since), dateLabel(range.through || range.until)];
  const rowFor = (labels, planned, delivered, bold) => [labels.objective || "", labels.platform || "", labels.targeting || "", labels.month || monthLabel(report.month), ...dateCells, ...METRICS.flatMap((m) => [n(planned[m.key], m.kind, bold ? { bold: true } : {}), n(delivered?.[m.key], m.kind, bold ? { bold: true } : {})])];
  const reportRows = [
    [...rHead1.map(() => h("")), ...group],
    [...rHead1.map((x) => h(x)), ...sub],
    ...lines.map((l) => rowFor(l.labels, l.planned, l.delivered, false)),
    ...(lines.length > 1 ? [rowFor({ objective: "Total" }, P, D, true)] : []),
  ];
  // the header texts sit in the first row; the Planned / Delivered captions in the second
  reportRows[0] = [...rHead1.map((x) => h(x)), ...group];
  reportRows[1] = [...rHead1.map(() => h("", SUB)), ...sub];

  const mpWidths = [3, 14, 12, 34, 12, ...METRICS.map(() => 14)];
  return [
    { name: "Summary", rows: summaryRows, widths: [3, 22, 18, 18, 14, 4, 4, 4, 4, 22, 16] },
    { name: "Media Plan", rows: planRows, widths: mpWidths, freeze: { rows: 3 } },
    { name: "Meta Report", rows: reportRows, widths: [14, 12, 34, 12, 13, 13, ...METRICS.flatMap(() => [14, 14])], merges: merges.slice(0), freeze: { rows: 2, cols: 4 } },
  ];
}

export const reportWorkbookBytes = (report) => buildWorkbook({ sheets: reportSheets(report) });
export const reportFileName = (report) => `Meta reporting for LT - ${report.accountName} - ${report.month}.xlsx`.replace(/[\\/:*?"<>|]/g, " ");
