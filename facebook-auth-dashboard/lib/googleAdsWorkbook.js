// The Google Ads export: one "Summary" sheet (account totals, split by campaign type, then every campaign), derived columns are live formulas.
import { buildWorkbook } from "./xlsxWriter";

const HEAD = ["Cost", "Impressions", "Clicks", "CTR", "Avg. CPC", "CPM", "Conversions", "Conv. value", "Cost / conv.", "ROAS"];
const FMT = { cost: "#,##0.00", int: "#,##0", pct: "0.00%", dec: "#,##0.00" };

export function googleAdsSheets(report) {
  const h = (v) => ({ v, bold: true, fill: "2F5496", color: "FFFFFF", center: true, border: true, wrap: true });
  const b = (v, fmt, extra = {}) => ({ v, fmt, border: true, ...extra });
  // columns after the label(s): C cost, D impr, E clicks, F ctr, G cpc, H cpm, I conv, J value, K cost/conv, L roas   (label columns are A:B, so metrics start at C)
  const metricCells = (r, row, bold = false) => {
    const o = { bold };
    return [
      b(r.cost, FMT.cost, o), b(r.impressions, FMT.int, o), b(r.clicks, FMT.int, o),
      { v: r.impressions ? r.clicks / r.impressions : null, f: `IF(D${row}=0,"",E${row}/D${row})`, fmt: FMT.pct, border: true, ...o },
      { v: r.clicks ? r.cost / r.clicks : null, f: `IF(E${row}=0,"",C${row}/E${row})`, fmt: FMT.dec, border: true, ...o },
      { v: r.impressions ? (r.cost / r.impressions) * 1000 : null, f: `IF(D${row}=0,"",C${row}/D${row}*1000)`, fmt: FMT.dec, border: true, ...o },
      b(r.conversions, FMT.dec, o), b(r.value, FMT.dec, o),
      { v: r.conversions ? r.cost / r.conversions : null, f: `IF(I${row}=0,"",C${row}/I${row})`, fmt: FMT.dec, border: true, ...o },
      { v: r.cost ? r.value / r.cost : null, f: `IF(C${row}=0,"",J${row}/C${row})`, fmt: FMT.dec, border: true, ...o },
    ];
  };
  const rows = [];
  rows.push([{ v: `${report.accountName} · Google Ads`, bold: true, size: 14 }]);
  rows.push([{ v: `${report.since} to ${report.until}${report.currency ? ` · amounts in ${report.currency}` : ""}`, color: "7F7F7F" }]);
  rows.push([]);
  rows.push([h("Account total"), h(""), ...HEAD.map(h)]);
  const totalRow = rows.length + 1;
  rows.push([b("All campaigns", null, { bold: true }), b(`${report.campaigns.length} campaigns`, null), ...metricCells(report.totals, totalRow, true)]);
  rows.push([]);
  rows.push([h("By campaign type"), h("Campaigns"), ...HEAD.map(h)]);
  for (const t of report.byType) { const row = rows.length + 1; rows.push([b(t.type, null), b(t.campaigns, FMT.int), ...metricCells(t, row)]); }
  rows.push([]);
  rows.push([h("Campaign"), h("Type · Status"), ...HEAD.map(h)]);
  for (const c of report.campaigns) { const row = rows.length + 1; rows.push([b(c.name, null), b(`${c.type} · ${String(c.status).toLowerCase()}`, null), ...metricCells(c, row)]); }
  return [{ name: "Summary", rows, widths: [38, 24, 14, 14, 11, 9, 11, 11, 13, 14, 13, 9], freeze: { rows: 0 }, grid: false }];
}
export const googleAdsWorkbookBytes = (report) => buildWorkbook({ sheets: googleAdsSheets(report) });
export const googleAdsFileName = (report) => `Google Ads summary - ${report.accountName} - ${report.since} to ${report.until}.xlsx`.replace(/[\\/:*?"<>|]/g, " ");
/** Name for the Google Sheet copy. */
export const googleAdsSheetTitle = (report) => `${report.accountName} Google Ads Summary - ${report.since} to ${report.until}`.replace(/[\\/:*?"<>|]/g, " ");
