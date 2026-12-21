// The Google Ads export, laid out like the Google side of the "MTD report" workbook (Shesha Ayurveda): Summary, Google_Report (a row per ad unit,
// Planned | Delivered per metric; delivered = SUMIFS over Raw_Google between the start and end date) and Raw_Google (a row per campaign per day).
// With a saved Google media plan for the month (lib/googlePlan) the Planned columns are filled and a Media Plan sheet is added; without one they stay empty.
import { buildWorkbook } from "./xlsxWriter";
import { plannedByUnit, AD_UNITS as AD_UNIT_ORDER } from "./googlePlan/metrics";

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
  const plan = report.plan?.lines?.length ? report.plan : null;
  const planned = plannedByUnit(plan?.lines);
  const delivered = Object.fromEntries((report.byAdUnit || []).map((u) => [u.adUnit, u]));
  const rank = (u) => { const i = AD_UNIT_ORDER.indexOf(u); return i < 0 ? 99 : i; };
  const unitNames = [...new Set([...Object.keys(planned), ...Object.keys(delivered)])].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const units = unitNames.map((n) => ({ adUnit: n, ...(delivered[n] || { cost: 0, impressions: 0, clicks: 0, conversions: 0, value: 0, type: n }) }));
  const heads = [["Total Cost", "#,##0"], ["Impressions", "#,##0"], ["Clicks", "#,##0"], ["CTR", "0.00%"], ["CPC", "#,##0.00"], ["CPM", "#,##0.00"], ["Purchases", "#,##0"], ["Revenue", "#,##0"], ["ROAS", "#,##0.0"], ["CPP", "#,##0"], ["AOV", "#,##0"], ["CVR", "0.00%"]];
  const labels = ["Ad Unit", "Placement", "Platform", "Targeting", "Product", "Location", "Month", "Start Date", "End Date"];
  const hd = (v, extra = {}) => ({ v, bold: true, fill: FILL.head, center: true, border: true, wrap: true, ...extra });
  const g = [];
  g.push([]);
  g.push([null, { v: `Google Media Plan-${MONTH(report.since)}`, bold: true, fill: FILL.title }]);
  g.push([null, ...labels.map((l) => hd(l)), ...heads.flatMap(([h]) => [hd(h), hd("")])]);
  g.push([null, ...labels.map(() => hd("")), ...heads.flatMap(() => [hd("Planned"), hd("Delivered")])]);
  const first = g.length + 1;
  const at = (i, off) => col(10 + i * 2 + off);   // column letter of metric i: off 0 = Planned, 1 = Delivered
  // the 12 cells of one side (Planned or Delivered) of a row; `x` = { cost, impr, clk, pur, rev } and `src(i)` gives the first-level cell
  const side = (off, r, x, src) => [
    src(0, x.cost, "#,##0"), src(1, x.impr, "#,##0"), src(2, x.clk, "#,##0"),
    { f: `IFERROR(${at(2, off)}${r}/${at(1, off)}${r},0)`, v: x.impr ? x.clk / x.impr : 0, fmt: "0.00%" },
    { f: `IFERROR(${at(0, off)}${r}/${at(2, off)}${r},"")`, v: x.clk ? x.cost / x.clk : "", fmt: "#,##0.00" },
    { f: `IFERROR((${at(0, off)}${r}/${at(1, off)}${r})*1000,"")`, v: x.impr ? (x.cost / x.impr) * 1000 : "", fmt: "#,##0.00" },
    src(6, x.pur, "#,##0"), src(7, x.rev, "#,##0"),
    { f: `IFERROR(${at(7, off)}${r}/${at(0, off)}${r},"")`, v: x.cost ? x.rev / x.cost : "", fmt: "#,##0.0" },
    { f: `IFERROR(${at(0, off)}${r}/${at(6, off)}${r},0)`, v: x.pur ? x.cost / x.pur : 0, fmt: "#,##0" },
    { f: `IFERROR(${at(7, off)}${r}/${at(6, off)}${r},"")`, v: x.pur ? x.rev / x.pur : "", fmt: "#,##0" },
    { f: `IFERROR(${at(6, off)}${r}/${at(2, off)}${r},"")`, v: x.clk ? x.pur / x.clk : "", fmt: "0.00%" },
  ];
  const interleave = (p, dl) => p.flatMap((c, i) => [c, dl[i]]);
  const hasPlan = (u) => !!planned[u];
  units.forEach((u, k) => {
    const r = first + k;
    const sum = (rc) => `SUMIFS(${R(rc)},${R("F")},B${r},${R("B")},">="&I${r},${R("B")},"<="&J${r})`;
    const rawCol = { 0: "H", 1: "I", 2: "J", 6: "N", 7: "O" };
    const dsrc = (i, v, fmt) => ({ f: sum(rawCol[i]), v, fmt });
    const pl = planned[u.adUnit] || { cost: 0, impressions: 0, clicks: 0, orders: 0, revenue: 0 };
    const psrc = (i, v, fmt) => (hasPlan(u.adUnit) ? { v, fmt } : null);
    const pcells = side(0, r, { cost: pl.cost, impr: pl.impressions, clk: pl.clicks, pur: pl.orders, rev: pl.revenue }, psrc).map((c) => (hasPlan(u.adUnit) ? c : null));
    const dcells = side(1, r, { cost: u.cost, impr: u.impressions, clk: u.clicks, pur: u.conversions, rev: u.value }, dsrc);
    const pline = (plan?.lines || []).find((l) => l.labels?.adUnit === u.adUnit);
    g.push([null, u.adUnit, pline?.labels?.placement || "", pline?.labels?.platform || PLATFORM[u.adUnit] || u.type, pline?.labels?.targeting || "", "", "", MONTH(report.since),
      { v: serial(report.since), fmt: "dd-mmm-yy" }, { v: serial(report.until), fmt: "dd-mmm-yy" }, ...interleave(pcells, dcells)]);
  });
  const lastRow = first + units.length - 1;
  const sumOf = (f) => units.reduce((a, u) => a + f(u), 0);
  const TD = { cost: sumOf((u) => u.cost), impr: sumOf((u) => u.impressions), clk: sumOf((u) => u.clicks), pur: sumOf((u) => u.conversions), rev: sumOf((u) => u.value) };
  const TP = { cost: sumOf((u) => planned[u.adUnit]?.cost || 0), impr: sumOf((u) => planned[u.adUnit]?.impressions || 0), clk: sumOf((u) => planned[u.adUnit]?.clicks || 0), pur: sumOf((u) => planned[u.adUnit]?.orders || 0), rev: sumOf((u) => planned[u.adUnit]?.revenue || 0) };
  const T = TD, tr = lastRow + 1;
  const tsum = (off) => (i, v, fmt) => ({ f: `SUM(${at(i, off)}${first}:${at(i, off)}${lastRow})`, v, fmt, bold: true });
  const tp = plan ? side(0, tr, TP, tsum(0)) : Array(12).fill(null);
  g.push([null, { v: "Total", bold: true }, ...Array(8).fill(null), ...interleave(tp, side(1, tr, TD, tsum(1)))]);

  // ---------- Media Plan (the saved plan, laid out like the MTD report's Media Plan sheet) ----------
  const mp = [];
  if (plan) {
    mp.push([]);
    const sales = plan.lines.filter((l) => (l.kind || "sales") !== "video"), video = plan.lines.filter((l) => l.kind === "video");
    const mh = (v) => hd(v);
    const start = serial(`${plan.month}-01`), end = serial(`${plan.month}-${String(new Date(Date.UTC(+plan.month.slice(0, 4), +plan.month.slice(5, 7), 0)).getUTCDate()).padStart(2, "0")}`);
    const lab = (l, k) => l.labels?.[k] || "";
    const lead = (l) => [lab(l, "adUnit"), lab(l, "placement"), lab(l, "platform"), lab(l, "targeting"), lab(l, "category"), lab(l, "buyType"), MONTH(`${plan.month}-01`), { v: start, fmt: "dd-mmm-yy" }, { v: end, fmt: "dd-mmm-yy" }];
    if (sales.length) {
      mp.push([null, { v: "Google Media Plan- (Conversion)", bold: true, fill: FILL.title }, null, null, { v: "Objective - Sales", bold: true }]);
      mp.push([null, ...["Ad Unit", "Placement", "Platform", "Targeting", "Category", "Buy Type", "Month", "Start Date", "End Date", "Total Cost", "IMPRESSIONS", "CLICKS", "CTR", "CPC", "Orders", "AOV", "CPM", "CPP", "Revenue", "ROAS", "SOI", "Conv Rate"].map(mh)]);
      for (const l of sales) {
        const r = mp.length + 1, v = l.values || {};
        mp.push([null, ...lead(l), { v: v.cost, fmt: "#,##0" },
          { f: `IFERROR(M${r}/N${r},"")`, v: v.impressions ?? "", fmt: "#,##0" }, { f: `IFERROR(K${r}/O${r},"")`, v: v.clicks ?? "", fmt: "#,##0" },
          { v: v.ctr ?? "", fmt: "0.00%" }, { v: v.cpc ?? "", fmt: "#,##0.00" },
          { f: `IFERROR(T${r}/Q${r},"")`, v: v.orders ?? "", fmt: "#,##0" }, { v: v.aov ?? "", fmt: "#,##0" },
          { f: `IFERROR((K${r}/L${r})*1000,"")`, v: v.cpm ?? "", fmt: "#,##0.00" }, { f: `IFERROR(K${r}/P${r},"")`, v: v.cpp ?? "", fmt: "#,##0.00" },
          { f: `IFERROR(K${r}*U${r},"")`, v: v.revenue ?? "", fmt: "#,##0" }, { v: v.roas ?? "", fmt: "#,##0.0" }, { v: v.soi ?? "", fmt: "0.00%" },
          { f: `IFERROR(P${r}/M${r},"")`, v: v.cvr ?? "", fmt: "0.00%" }]);
      }
      mp.push([]);
    }
    if (video.length) {
      mp.push([null, { v: "Google Plan", bold: true, fill: FILL.title }, null, null, { v: "Objective - Reach", bold: true }]);
      mp.push([null, ...["Ad Unit", "Placement", "Platform", "Targeting", "Category", "Buy Type", "Month", "Start Date", "End Date", "Total Cost", "IMPRESSIONS", "Reach", "CTR", "Video Views", "CPV", "CPC", "VTR"].map(mh)]);
      for (const l of video) {
        const r = mp.length + 1, v = l.values || {};
        mp.push([null, ...lead(l), { v: v.cost, fmt: "#,##0" }, { v: v.impressions, fmt: "#,##0" }, { v: v.reach ?? "", fmt: "#,##0" }, { v: v.ctr ?? "", fmt: "0.00%" }, { v: v.videoViews ?? "", fmt: "#,##0" },
          { f: `IFERROR(K${r}/O${r},"")`, v: v.cpv ?? "", fmt: "#,##0.00" }, { f: `IFERROR(K${r}/(L${r}*N${r}),"")`, v: v.cpc ?? "", fmt: "#,##0.00" }, { f: `IFERROR(O${r}/L${r},"")`, v: v.vtr ?? "", fmt: "0.00%" }]);
      }
    }
  }

  // ---------- Summary ----------
  const sm = [];
  sm.push([]);
  sm.push([null, { v: `${report.accountName} · Google Ads summary`, bold: true, fill: FILL.title, size: 12 }]);
  sm.push([null, "Reporting period", { v: `${report.since} to ${report.until}` }]);
  sm.push([null, "Amounts in", report.currency || "account currency"]);
  if (plan) sm.push([null, "Media plan", { v: `${MONTH(`${plan.month}-01`)} plan, saved by ${plan.uploadedBy || "someone"}` }]);
  sm.push([]);
  sm.push([null, hd("Metrics"), hd("Planned"), hd("Delivered")]);
  const dl = (i) => `Google_Report!${at(i, 1)}${tr}`, pf = (i) => `Google_Report!${at(i, 0)}${tr}`;
  const both = (label, fd, vd, fp, vp, fmt) => [null, { v: label, border: true }, plan ? { f: fp, v: vp, fmt, border: true } : { v: "", border: true }, { f: fd, v: vd, fmt, border: true }];
  const q = (x) => ({ cpo: x.pur ? x.cost / x.pur : 0, roas: x.cost ? x.rev / x.cost : "", ctr: x.impr ? x.clk / x.impr : 0 });
  sm.push(both("Spends", dl(0), T.cost, pf(0), TP.cost, "#,##0"));
  sm.push(both("Platform Revenue", dl(7), T.rev, pf(7), TP.rev, "#,##0"));
  sm.push(both("Orders", dl(6), T.pur, pf(6), TP.pur, "#,##0"));
  sm.push(both("CPO", `IFERROR(${dl(0)}/${dl(6)},0)`, q(TD).cpo, `IFERROR(${pf(0)}/${pf(6)},0)`, q(TP).cpo, "#,##0"));
  sm.push(both("ROAS", `IFERROR(${dl(7)}/${dl(0)},"")`, q(TD).roas, `IFERROR(${pf(7)}/${pf(0)},"")`, q(TP).roas, "#,##0.00"));
  sm.push(both("Impressions", dl(1), T.impr, pf(1), TP.impr, "#,##0"));
  sm.push(both("Clicks", dl(2), T.clk, pf(2), TP.clk, "#,##0"));
  sm.push(both("CTR", `IFERROR(${dl(2)}/${dl(1)},0)`, q(TD).ctr, `IFERROR(${pf(2)}/${pf(1)},0)`, q(TP).ctr, "0.00%"));
  if (plan) { sm.push(both("% budget consumed", `IFERROR(${dl(0)}/${pf(0)},"")`, TP.cost ? TD.cost / TP.cost : "", `IFERROR(${dl(0)}/${pf(0)},"")`, TP.cost ? TD.cost / TP.cost : "", "0.0%").map((c, i) => (i === 2 ? { v: "", border: true } : c))); }
  sm.push([]);
  sm.push([null, hd("By ad unit"), hd("Spends"), hd("Orders"), hd("Revenue"), hd("ROAS")]);
  units.forEach((u, k) => { const r = first + k; sm.push([null, { v: u.adUnit, border: true }, { f: `Google_Report!${at(0, 1)}${r}`, v: u.cost, fmt: "#,##0", border: true }, { f: `Google_Report!${at(6, 1)}${r}`, v: u.conversions, fmt: "#,##0", border: true }, { f: `Google_Report!${at(7, 1)}${r}`, v: u.value, fmt: "#,##0", border: true }, { f: `IFERROR(Google_Report!${at(7, 1)}${r}/Google_Report!${at(0, 1)}${r},"")`, v: u.cost ? u.value / u.cost : "", fmt: "#,##0.00", border: true }]); });

  const mw = [6, 20, 16, 16, 16, 16];
  return [
    { name: "Summary", rows: sm, widths: mw, grid: false },
    { name: "Google_Report", rows: g, widths: [3, 12, 12, 18, 18, 12, 10, 11, 11, 11, ...Array(24).fill(12)], merges: [], freeze: { rows: 4 }, grid: false },
    ...(plan ? [{ name: "Media Plan", rows: mp, widths: [3, 12, 14, 18, 30, 12, 10, 11, 11, 11, 13, 13, 11, 9, 9, 11, 9, 9, 9, 12, 9, 9, 10], grid: false }] : []),
    { name: "Raw_Google", rows: raw, widths: [18, 11, 14, 60, 18, 11, 10, 12, 12, 10, 8, 9, 9, 9, 12, 8, 9, 9, 8], freeze: { rows: 1 } },
  ];
}
export const googleAdsWorkbookBytes = (report) => buildWorkbook({ sheets: googleAdsSheets(report) });
export const googleAdsFileName = (report) => `Google Ads report - ${report.accountName} - ${report.since} to ${report.until}.xlsx`.replace(/[\\/:*?"<>|]/g, " ");
/** Name for the Google Sheet copy. */
export const googleAdsSheetTitle = (report) => `${report.accountName} Google Ads Report - ${report.since} to ${report.until}`.replace(/[\\/:*?"<>|]/g, " ");
