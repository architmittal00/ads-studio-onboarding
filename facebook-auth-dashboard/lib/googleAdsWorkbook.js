// The Google Ads export, laid out like the Google side of the "MTD report" workbook (Shesha Ayurveda): Summary, Google_Report (a row per ad unit,
// Planned | Delivered per metric; delivered = SUMIFS over Raw_Google between the start and end date) and Raw_Google (a row per campaign per day).
// There is no Google media plan in the tool yet, so the Planned columns stay empty, ready to be filled.
import { buildWorkbook } from "./xlsxWriter";

const col = (i) => { let n = i + 1, s = ""; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; };
const serial = (iso) => Math.round((Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 86400000);
const MONTH = (iso) => new Date(`${iso.slice(0, 7)}-01T00:00:00Z`).toLocaleString("en-GB", { month: "long", timeZone: "UTC" });
const FILL = { title: "C9DAF8", head: "FFF2CC", plan: "FFF2CC" };
const PLATFORM = { SERP: "Search", Dgen: "Demand Gen", Perfmax: "Performance Max", Shopping: "Shopping", Video: "Video", Display: "Display" };

export function googleAdsSheets(report) {
  const days = report.daily || [];
  // ---------- Raw_Google ----------
  const RH = ["Brand", "Date", "Campaign ID", "Campaign Name", "Campaign Type", "Report Row", "Status", "Spend", "Impressions", "Clicks", "CTR", "Avg CPC", "Avg CPM", "Orders", "Revenue", "ROAS", "AOV", "CPP", "CVR"];
  const raw = [RH.map((v) => ({ v, bold: true }))];
  days.forEach((d, i) => {
    const r = i + 2;
    raw.push([
      report.accountName, { v: d.date ? serial(d.date) : "", fmt: "dd-mmm-yy" }, d.id, d.name, d.channel.toLowerCase(), d.adUnit, d.status,
      { v: d.cost, fmt: "#,##0.00" }, d.impressions, d.clicks,
      { v: d.impressions ? d.clicks / d.impressions : 0, f: `IFERROR(J${r}/I${r},0)`, fmt: "0.00%" },
      { v: d.clicks ? d.cost / d.clicks : 0, f: `IFERROR(H${r}/J${r},0)`, fmt: "#,##0.00" },
      { v: d.impressions ? (d.cost / d.impressions) * 1000 : 0, f: `IFERROR(H${r}/I${r}*1000,0)`, fmt: "#,##0.00" },
      { v: d.conversions, fmt: "#,##0.00" }, { v: d.value, fmt: "#,##0.00" },
      { v: d.cost ? d.value / d.cost : 0, f: `IFERROR(O${r}/H${r},0)`, fmt: "#,##0.00" },
      { v: d.conversions ? d.value / d.conversions : 0, f: `IFERROR(O${r}/N${r},0)`, fmt: "#,##0.00" },
      { v: d.conversions ? d.cost / d.conversions : 0, f: `IFERROR(H${r}/N${r},0)`, fmt: "#,##0.00" },
      { v: d.clicks ? d.conversions / d.clicks : 0, f: `IFERROR(N${r}/J${r},0)`, fmt: "0.00%" },
    ]);
  });
  const last = Math.max(2, days.length + 1);
  const R = (c) => `Raw_Google!$${c}$2:$${c}$${last}`;

  // ---------- Google_Report ----------
  const units = report.byAdUnit || [];
  const heads = [["Total Cost", "#,##0"], ["Impressions", "#,##0"], ["Clicks", "#,##0"], ["CTR", "0.00%"], ["CPC", "#,##0.00"], ["CPM", "#,##0.00"], ["Purchases", "#,##0"], ["Revenue", "#,##0"], ["ROAS", "#,##0.0"], ["CPP", "#,##0"], ["AOV", "#,##0"], ["CVR", "0.00%"]];
  const labels = ["Ad Unit", "Placement", "Platform", "Targeting", "Product", "Location", "Month", "Start Date", "End Date"];
  const hd = (v, extra = {}) => ({ v, bold: true, fill: FILL.head, center: true, border: true, wrap: true, ...extra });
  const g = [];
  g.push([]);
  g.push([null, { v: `Google Media Plan-${MONTH(report.since)}`, bold: true, fill: FILL.title }]);
  g.push([null, ...labels.map((l) => hd(l)), ...heads.flatMap(([h]) => [hd(h), hd("")])]);
  g.push([null, ...labels.map(() => hd("")), ...heads.flatMap(() => [hd("Planned"), hd("Delivered")])]);
  const first = g.length + 1;
  const dcol = (i) => 10 + i * 2 + 1;   // zero-based column index of the Delivered cell of metric i (K=10 planned, L=11 delivered, ...)
  units.forEach((u, k) => {
    const r = first + k;
    const sum = (rc) => ({ f: `SUMIFS(${R(rc)},${R("F")},B${r},${R("B")},">="&I${r},${R("B")},"<="&J${r})` });
    const cost = u.cost, impr = u.impressions, clk = u.clicks, pur = u.conversions, rev = u.value;
    const at = (i) => col(dcol(i));
    const cells = [
      { ...sum("H"), v: cost, fmt: "#,##0" }, { ...sum("I"), v: impr, fmt: "#,##0" }, { ...sum("J"), v: clk, fmt: "#,##0" },
      { f: `IFERROR(${at(2)}${r}/${at(1)}${r},0)`, v: impr ? clk / impr : 0, fmt: "0.00%" },
      { f: `IFERROR(${at(0)}${r}/${at(2)}${r},"")`, v: clk ? cost / clk : "", fmt: "#,##0.00" },
      { f: `IFERROR((${at(0)}${r}/${at(1)}${r})*1000,"")`, v: impr ? (cost / impr) * 1000 : "", fmt: "#,##0.00" },
      { ...sum("N"), v: pur, fmt: "#,##0" }, { ...sum("O"), v: rev, fmt: "#,##0" },
      { f: `IFERROR(${at(7)}${r}/${at(0)}${r},"")`, v: cost ? rev / cost : "", fmt: "#,##0.0" },
      { f: `IFERROR(${at(0)}${r}/${at(6)}${r},0)`, v: pur ? cost / pur : 0, fmt: "#,##0" },
      { f: `IFERROR(${at(7)}${r}/${at(6)}${r},"")`, v: pur ? rev / pur : "", fmt: "#,##0" },
      { f: `IFERROR(${at(6)}${r}/${at(2)}${r},"")`, v: clk ? pur / clk : "", fmt: "0.00%" },
    ];
    g.push([null, u.adUnit, "", PLATFORM[u.adUnit] || u.type, "", "", "", MONTH(report.since),
      { v: serial(report.since), fmt: "dd-mmm-yy" }, { v: serial(report.until), fmt: "dd-mmm-yy" },
      ...cells.flatMap((c) => [null, c])]);
  });
  const lastRow = first + units.length - 1;
  const T = units.reduce((a, u) => ({ cost: a.cost + u.cost, impr: a.impr + u.impressions, clk: a.clk + u.clicks, pur: a.pur + u.conversions, rev: a.rev + u.value }), { cost: 0, impr: 0, clk: 0, pur: 0, rev: 0 });
  const tr = lastRow + 1, at = (i) => col(dcol(i));
  const tot = (i, v, fmt) => ({ f: `SUM(${at(i)}${first}:${at(i)}${lastRow})`, v, fmt, bold: true });
  const trow = [
    tot(0, T.cost, "#,##0"), tot(1, T.impr, "#,##0"), tot(2, T.clk, "#,##0"),
    { f: `IFERROR(${at(2)}${tr}/${at(1)}${tr},0)`, v: T.impr ? T.clk / T.impr : 0, fmt: "0.00%" },
    { f: `IFERROR(${at(0)}${tr}/${at(2)}${tr},"")`, v: T.clk ? T.cost / T.clk : "", fmt: "#,##0.00" },
    { f: `IFERROR((${at(0)}${tr}/${at(1)}${tr})*1000,"")`, v: T.impr ? (T.cost / T.impr) * 1000 : "", fmt: "#,##0.00" },
    tot(6, T.pur, "#,##0"), tot(7, T.rev, "#,##0"),
    { f: `IFERROR(${at(7)}${tr}/${at(0)}${tr},"")`, v: T.cost ? T.rev / T.cost : "", fmt: "#,##0.0" },
    { f: `IFERROR(${at(0)}${tr}/${at(6)}${tr},0)`, v: T.pur ? T.cost / T.pur : 0, fmt: "#,##0" },
    { f: `IFERROR(${at(7)}${tr}/${at(6)}${tr},"")`, v: T.pur ? T.rev / T.pur : "", fmt: "#,##0" },
    { f: `IFERROR(${at(6)}${tr}/${at(2)}${tr},"")`, v: T.clk ? T.pur / T.clk : "", fmt: "0.00%" },
  ];
  g.push([null, { v: "Total", bold: true }, ...Array(8).fill(null), ...trow.flatMap((c) => [null, c])]);

  // ---------- Summary ----------
  const sm = [];
  sm.push([]);
  sm.push([null, { v: `${report.accountName} · Google Ads summary`, bold: true, fill: FILL.title, size: 12 }]);
  sm.push([null, "Reporting period", { v: `${report.since} to ${report.until}` }]);
  sm.push([null, "Amounts in", report.currency || "account currency"]);
  sm.push([]);
  sm.push([null, hd("Metrics"), hd("Planned"), hd("Delivered")]);
  const dl = (i) => `Google_Report!${at(i)}${tr}`;
  const row = (label, f, v, fmt) => [null, { v: label, border: true }, { v: "", border: true }, { f, v, fmt, border: true }];
  sm.push(row("Spends", dl(0), T.cost, "#,##0"));
  sm.push(row("Platform Revenue", dl(7), T.rev, "#,##0"));
  sm.push(row("Orders", dl(6), T.pur, "#,##0"));
  sm.push(row("CPO", `IFERROR(${dl(0)}/${dl(6)},0)`, T.pur ? T.cost / T.pur : 0, "#,##0"));
  sm.push(row("ROAS", `IFERROR(${dl(7)}/${dl(0)},"")`, T.cost ? T.rev / T.cost : "", "#,##0.00"));
  sm.push(row("Impressions", dl(1), T.impr, "#,##0"));
  sm.push(row("Clicks", dl(2), T.clk, "#,##0"));
  sm.push(row("CTR", `IFERROR(${dl(2)}/${dl(1)},0)`, T.impr ? T.clk / T.impr : 0, "0.00%"));
  sm.push([]);
  sm.push([null, hd("By ad unit"), hd("Spends"), hd("Orders"), hd("Revenue"), hd("ROAS")]);
  units.forEach((u, k) => { const r = first + k; sm.push([null, { v: u.adUnit, border: true }, { f: `Google_Report!${at(0)}${r}`, v: u.cost, fmt: "#,##0", border: true }, { f: `Google_Report!${at(6)}${r}`, v: u.conversions, fmt: "#,##0", border: true }, { f: `Google_Report!${at(7)}${r}`, v: u.value, fmt: "#,##0", border: true }, { f: `IFERROR(Google_Report!${at(7)}${r}/Google_Report!${at(0)}${r},"")`, v: u.cost ? u.value / u.cost : "", fmt: "#,##0.00", border: true }]); });

  const mw = [6, 20, 16, 16, 16, 16];
  return [
    { name: "Summary", rows: sm, widths: mw, grid: false },
    { name: "Google_Report", rows: g, widths: [3, 12, 12, 18, 18, 12, 10, 11, 11, 11, ...Array(24).fill(12)], merges: [], freeze: { rows: 4 }, grid: false },
    { name: "Raw_Google", rows: raw, widths: [18, 11, 14, 60, 18, 11, 10, 12, 12, 10, 8, 9, 9, 9, 12, 8, 9, 9, 8], freeze: { rows: 1 } },
  ];
}
export const googleAdsWorkbookBytes = (report) => buildWorkbook({ sheets: googleAdsSheets(report) });
export const googleAdsFileName = (report) => `Google Ads report - ${report.accountName} - ${report.since} to ${report.until}.xlsx`.replace(/[\\/:*?"<>|]/g, " ");
/** Name for the Google Sheet copy. */
export const googleAdsSheetTitle = (report) => `${report.accountName} Google Ads Report - ${report.since} to ${report.until}`.replace(/[\\/:*?"<>|]/g, " ");
