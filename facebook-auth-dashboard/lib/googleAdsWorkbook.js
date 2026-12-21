// The Google Ads export, laid out like the Google side of the "MTD report" workbook (Shesha Ayurveda): Summary, Google_Report (sales ad units, then the Video /
// reach block, Planned | Delivered per metric; delivered = SUMIFS over Raw_Google between the start and end date) and Raw_Google (a row per campaign per day).
// With a saved Google media plan for the month (lib/googlePlan) the Planned columns are filled and a Media Plan sheet is added. Without one the Planned
// columns are left out altogether. `googleAdsSheets(report).refs` tells the combined Meta + Google report (ltplan/combinedWorkbook.js) where the totals are.
import { buildWorkbook } from "./xlsxWriter";
import { plannedByUnit, AD_UNITS as AD_UNIT_ORDER } from "./googlePlan/metrics";

const col = (i) => { let n = i + 1, s = ""; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; };
const serial = (iso) => Math.round((Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 86400000);
const MONTH = (iso) => new Date(`${iso.slice(0, 7)}-01T00:00:00Z`).toLocaleString("en-GB", { month: "long", timeZone: "UTC" });
const FILL = { title: "C9DAF8", head: "FFF2CC" };
const PLATFORM = { SERP: "Search", Dgen: "Demand Gen", Perfmax: "Performance Max", Shopping: "Shopping", Video: "Video", Display: "Display" };
const isVideo = (u) => u === "Video";
const IFE = (e, empty = '""') => `IFERROR(${e},${empty})`;

export function googleAdsSheets(report) {
  const days = report.daily || [];
  // ---------- Raw_Google ----------
  const RH = ["Brand", "Date", "Campaign ID", "Campaign Name", "Campaign Type", "Report Row", "Status", "Spend", "Impressions", "Clicks", "CTR", "Avg CPC", "Avg CPM", "Orders", "Revenue", "ROAS", "AOV", "CPP", "CVR", "SOI", "Video Views", "VTR"];
  const raw = [RH.map((v) => ({ v, bold: true }))];
  days.forEach((d, i) => {
    const r = i + 2;
    raw.push([
      report.accountName, { v: d.date ? serial(d.date) : "", fmt: "dd-mmm-yy" }, d.id, d.name, d.channel.toLowerCase(), d.adUnit, d.status,
      { v: d.cost, fmt: "#,##0.00" }, d.impressions, d.clicks,
      { v: d.impressions ? d.clicks / d.impressions : 0, f: IFE(`J${r}/I${r}`, "0"), fmt: "0.00%" },
      { v: d.clicks ? d.cost / d.clicks : 0, f: IFE(`H${r}/J${r}`, "0"), fmt: "#,##0.00" },
      { v: d.impressions ? (d.cost / d.impressions) * 1000 : 0, f: IFE(`H${r}/I${r}*1000`, "0"), fmt: "#,##0.00" },
      { v: d.conversions, fmt: "#,##0.00" }, { v: d.value, fmt: "#,##0.00" },
      { v: d.cost ? d.value / d.cost : 0, f: IFE(`O${r}/H${r}`, "0"), fmt: "#,##0.00" },
      { v: d.conversions ? d.value / d.conversions : 0, f: IFE(`O${r}/N${r}`, "0"), fmt: "#,##0.00" },
      { v: d.conversions ? d.cost / d.conversions : 0, f: IFE(`H${r}/N${r}`, "0"), fmt: "#,##0.00" },
      { v: d.clicks ? d.conversions / d.clicks : 0, f: IFE(`N${r}/J${r}`, "0"), fmt: "0.00%" },
      null,
      d.videoViews || 0,
      { v: d.impressions ? (d.videoViews || 0) / d.impressions : 0, f: IFE(`U${r}/I${r}`, "0"), fmt: "0.00%" },
    ]);
  });
  const last = Math.max(2, days.length + 1);
  const R = (c) => `Raw_Google!$${c}$2:$${c}$${last}`;

  // ---------- which ad units, with and without a plan ----------
  const plan = report.plan?.lines?.length ? report.plan : null;
  const P = !!plan, stride = P ? 2 : 1;
  const planned = plannedByUnit(plan?.lines);
  const delivered = Object.fromEntries((report.byAdUnit || []).map((u) => [u.adUnit, u]));
  const rank = (u) => { const i = AD_UNIT_ORDER.indexOf(u); return i < 0 ? 99 : i; };
  const names = [...new Set([...Object.keys(planned), ...Object.keys(delivered)])].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const unit = (n) => ({ adUnit: n, ...(delivered[n] || { cost: 0, impressions: 0, clicks: 0, conversions: 0, value: 0, videoViews: 0, type: n }) });
  const salesUnits = names.filter((n) => !isVideo(n)).map(unit), videoUnits = names.filter(isVideo).map(unit);
  const hd = (v, extra = {}) => ({ v, bold: true, fill: FILL.head, center: true, border: true, wrap: true, ...extra });
  const labels = ["Ad Unit", "Placement", "Platform", "Targeting", "Product", "Location", "Month", "Start Date", "End Date"];
  const cx = (i, off) => 10 + i * stride + (P ? off : 0);     // column index of metric i (off 0 = Planned, 1 = Delivered)
  const at = (i, off) => col(cx(i, off));
  const pairs = (cells) => cells.flatMap(([p, d]) => (P ? [p, d] : [d]));
  const headPairs = (names2) => [names2.flatMap((h) => (P ? [hd(h), hd("")] : [hd(h)])), names2.flatMap(() => (P ? [hd("Planned"), hd("Delivered")] : [hd("Delivered")]))];
  const g = [[]];
  g.push([null, { v: `Google Media Plan-${MONTH(report.since)}`, bold: true, fill: FILL.title }]);
  const SALES_HEAD = ["Total Cost", "Impressions", "Clicks", "CTR", "CPC", "CPM", "Purchases", "Revenue", "ROAS", "CPP", "AOV", "CVR"];
  const [sh1, sh2] = headPairs(SALES_HEAD);
  g.push([null, ...labels.map((l) => hd(l)), ...sh1]); g.push([null, ...labels.map(() => hd("")), ...sh2]);
  const first = g.length + 1;
  const lineOf = (u) => (plan?.lines || []).find((l) => l.labels?.adUnit === u);
  const lead = (u) => { const pl = lineOf(u.adUnit); return [u.adUnit, pl?.labels?.placement || "", pl?.labels?.platform || PLATFORM[u.adUnit] || u.type, pl?.labels?.targeting || "", "", "", MONTH(report.since), { v: serial(report.since), fmt: "dd-mmm-yy" }, { v: serial(report.until), fmt: "dd-mmm-yy" }]; };
  const sumifs = (rc, r) => `SUMIFS(${R(rc)},${R("F")},B${r},${R("B")},">="&I${r},${R("B")},"<="&J${r})`;
  // one side (off) of a sales row: x = { cost, impr, clk, pur, rev }; src(i, value, fmt) gives the first-level cell
  const salesSide = (off, r, x, src) => [
    src(0, x.cost, "#,##0"), src(1, x.impr, "#,##0"), src(2, x.clk, "#,##0"),
    { f: IFE(`${at(2, off)}${r}/${at(1, off)}${r}`, "0"), v: x.impr ? x.clk / x.impr : 0, fmt: "0.00%" },
    { f: IFE(`${at(0, off)}${r}/${at(2, off)}${r}`), v: x.clk ? x.cost / x.clk : "", fmt: "#,##0.00" },
    { f: IFE(`(${at(0, off)}${r}/${at(1, off)}${r})*1000`), v: x.impr ? (x.cost / x.impr) * 1000 : "", fmt: "#,##0.00" },
    src(6, x.pur, "#,##0"), src(7, x.rev, "#,##0"),
    { f: IFE(`${at(7, off)}${r}/${at(0, off)}${r}`), v: x.cost ? x.rev / x.cost : "", fmt: "#,##0.0" },
    { f: IFE(`${at(0, off)}${r}/${at(6, off)}${r}`, "0"), v: x.pur ? x.cost / x.pur : 0, fmt: "#,##0" },
    { f: IFE(`${at(7, off)}${r}/${at(6, off)}${r}`), v: x.pur ? x.rev / x.pur : "", fmt: "#,##0" },
    { f: IFE(`${at(6, off)}${r}/${at(2, off)}${r}`), v: x.clk ? x.pur / x.clk : "", fmt: "0.00%" },
  ];
  const RAW = { 0: "H", 1: "I", 2: "J", 6: "N", 7: "O" };
  const plOf = (n) => planned[n] || { cost: 0, impressions: 0, clicks: 0, orders: 0, revenue: 0, videoViews: 0, reach: 0 };
  const salesRow = (u, r) => {
    const pl = plOf(u.adUnit), has = !!planned[u.adUnit];
    const p = P ? salesSide(0, r, { cost: pl.cost, impr: pl.impressions, clk: pl.clicks, pur: pl.orders, rev: pl.revenue }, (i, v, fmt) => (has ? { v, fmt } : null)).map((c) => (has ? c : null)) : [];
    const d = salesSide(1, r, { cost: u.cost, impr: u.impressions, clk: u.clicks, pur: u.conversions, rev: u.value }, (i, v, fmt) => ({ f: sumifs(RAW[i], r), v, fmt }));
    return [null, ...lead(u), ...pairs(d.map((c, i) => [p[i] ?? null, c]))];
  };
  salesUnits.forEach((u, k) => g.push(salesRow(u, first + k)));
  const lastSales = first + salesUnits.length - 1, salesTot = lastSales + 1;
  const sumOf = (list, f) => list.reduce((a, u) => a + f(u), 0);
  const TD = { cost: sumOf(salesUnits, (u) => u.cost), impr: sumOf(salesUnits, (u) => u.impressions), clk: sumOf(salesUnits, (u) => u.clicks), pur: sumOf(salesUnits, (u) => u.conversions), rev: sumOf(salesUnits, (u) => u.value) };
  const TP = { cost: sumOf(salesUnits, (u) => plOf(u.adUnit).cost), impr: sumOf(salesUnits, (u) => plOf(u.adUnit).impressions), clk: sumOf(salesUnits, (u) => plOf(u.adUnit).clicks), pur: sumOf(salesUnits, (u) => plOf(u.adUnit).orders), rev: sumOf(salesUnits, (u) => plOf(u.adUnit).revenue) };
  const tsum = (off, rowA, rowB, tr) => (i, v, fmt) => ({ f: `SUM(${at(i, off)}${rowA}:${at(i, off)}${rowB})`, v, fmt, bold: true });
  const tpC = P ? salesSide(0, salesTot, TP, tsum(0, first, lastSales)) : [];
  const tdC = salesSide(1, salesTot, TD, tsum(1, first, lastSales));
  g.push([null, { v: "Total", bold: true }, ...Array(8).fill(null), ...pairs(tdC.map((c, i) => [tpC[i] ?? null, c]))]);

  // ---- the Video / reach block ----
  let videoTot = null; const VD = { cost: 0, impr: 0, views: 0, clk: 0 }, VP = { cost: 0, impr: 0, views: 0, reach: 0 };
  if (videoUnits.length) {
    g.push([]);
    g.push([null, { v: "Google Plan", bold: true, fill: FILL.title }, null, null, { v: "Objective - Reach", bold: true }]);
    const VHEAD = ["Total Cost", "Impressions", "Reach", "CTR", "Video Views", "CPV", "CPC", "VTR"];
    const [vh1, vh2] = headPairs(VHEAD);
    g.push([null, ...labels.map((l) => hd(l)), ...vh1]); g.push([null, ...labels.map(() => hd("")), ...vh2]);
    const vFirst = g.length + 1;
    const vSide = (off, r, x, src) => [
      src(0, x.cost, "#,##0"), src(1, x.impr, "#,##0"), src(2, x.reach, "#,##0"),
      off === 0 ? { v: x.ctrP ?? "", fmt: "0.00%" } : { f: IFE(`${sumifs("J", r)}/${at(1, 1)}${r}`, "0"), v: x.impr ? x.clk / x.impr : 0, fmt: "0.00%" },
      src(4, x.views, "#,##0"),
      { f: IFE(`${at(0, off)}${r}/${at(4, off)}${r}`), v: x.views ? x.cost / x.views : "", fmt: "#,##0.00" },
      off === 0 ? { f: IFE(`${at(0, off)}${r}/(${at(1, off)}${r}*${at(3, off)}${r})`), v: x.impr && x.ctrP ? x.cost / (x.impr * x.ctrP) : "", fmt: "#,##0.00" } : { f: IFE(`${at(0, off)}${r}/${sumifs("J", r)}`), v: x.clk ? x.cost / x.clk : "", fmt: "#,##0.00" },
      { f: IFE(`${at(4, off)}${r}/${at(1, off)}${r}`), v: x.impr ? x.views / x.impr : "", fmt: "0.00%" },
    ];
    const vRaw = { 0: "H", 1: "I", 4: "U" };
    videoUnits.forEach((u, k) => {
      const r = vFirst + k, pl = plOf(u.adUnit), has = !!planned[u.adUnit];
      const ctrP = pl.impressions ? pl.clicks / pl.impressions : null;
      const p = P ? vSide(0, r, { cost: pl.cost, impr: pl.impressions, reach: pl.reach || "", views: pl.videoViews, ctrP, clk: 0 }, (i, v, fmt) => ({ v, fmt })).map((c) => (has ? c : null)) : [];
      const d = vSide(1, r, { cost: u.cost, impr: u.impressions, reach: "", views: u.videoViews || 0, clk: u.clicks }, (i, v, fmt) => (i === 2 ? { v: "", fmt } : { f: sumifs(vRaw[i], r), v, fmt }));
      g.push([null, ...lead(u), ...pairs(d.map((c, i) => [p[i] ?? null, c]))]);
      VD.cost += u.cost; VD.impr += u.impressions; VD.views += u.videoViews || 0; VD.clk += u.clicks; VP.cost += pl.cost; VP.impr += pl.impressions; VP.views += pl.videoViews; VP.reach += pl.reach;
    });
    const vLast = vFirst + videoUnits.length - 1; videoTot = vLast + 1;
    const vs = (off) => (i, v, fmt) => ({ f: `SUM(${at(i, off)}${vFirst}:${at(i, off)}${vLast})`, v, fmt, bold: true });
    const tp2 = P ? vSide(0, videoTot, { cost: VP.cost, impr: VP.impr, reach: VP.reach || "", views: VP.views, ctrP: VP.impr ? 0 : null }, vs(0)).map((c, i) => (i === 3 || i === 6 ? null : c)) : [];
    const td2 = vSide(1, videoTot, { cost: VD.cost, impr: VD.impr, reach: "", views: VD.views, clk: VD.clk }, vs(1)).map((c, i) => (i === 3 || i === 6 || i === 2 ? null : c));
    g.push([null, { v: "Total", bold: true }, ...Array(8).fill(null), ...pairs(td2.map((c, i) => [tp2[i] ?? null, c]))]);
  }

  // ---------- Media Plan (the saved plan, laid out like the MTD report's Media Plan sheet) ----------
  const mp = [];
  if (plan) {
    mp.push([]);
    const sales = plan.lines.filter((l) => (l.kind || "sales") !== "video"), video = plan.lines.filter((l) => l.kind === "video");
    const end = serial(`${plan.month}-${String(new Date(Date.UTC(+plan.month.slice(0, 4), +plan.month.slice(5, 7), 0)).getUTCDate()).padStart(2, "0")}`);
    const lab = (l, k) => l.labels?.[k] || "";
    const mlead = (l) => [lab(l, "adUnit"), lab(l, "placement"), lab(l, "platform"), lab(l, "targeting"), lab(l, "category"), lab(l, "buyType"), MONTH(`${plan.month}-01`), { v: serial(`${plan.month}-01`), fmt: "dd-mmm-yy" }, { v: end, fmt: "dd-mmm-yy" }];
    if (sales.length) {
      mp.push([null, { v: "Google Media Plan- (Conversion)", bold: true, fill: FILL.title }, null, null, { v: "Objective - Sales", bold: true }]);
      mp.push([null, ...["Ad Unit", "Placement", "Platform", "Targeting", "Category", "Buy Type", "Month", "Start Date", "End Date", "Total Cost", "IMPRESSIONS", "CLICKS", "CTR", "CPC", "Orders", "AOV", "CPM", "CPP", "Revenue", "ROAS", "SOI", "Conv Rate"].map((h) => hd(h))]);
      for (const l of sales) {
        const r = mp.length + 1, v = l.values || {};
        mp.push([null, ...mlead(l), { v: v.cost, fmt: "#,##0" },
          { f: IFE(`M${r}/N${r}`), v: v.impressions ?? "", fmt: "#,##0" }, { f: IFE(`K${r}/O${r}`), v: v.clicks ?? "", fmt: "#,##0" },
          { v: v.ctr ?? "", fmt: "0.00%" }, { v: v.cpc ?? "", fmt: "#,##0.00" },
          { f: IFE(`T${r}/Q${r}`), v: v.orders ?? "", fmt: "#,##0" }, { v: v.aov ?? "", fmt: "#,##0" },
          { f: IFE(`(K${r}/L${r})*1000`), v: v.cpm ?? "", fmt: "#,##0.00" }, { f: IFE(`K${r}/P${r}`), v: v.cpp ?? "", fmt: "#,##0.00" },
          { f: IFE(`K${r}*U${r}`), v: v.revenue ?? "", fmt: "#,##0" }, { v: v.roas ?? "", fmt: "#,##0.0" }, { v: v.soi ?? "", fmt: "0.00%" },
          { f: IFE(`P${r}/M${r}`), v: v.cvr ?? "", fmt: "0.00%" }]);
      }
      mp.push([]);
    }
    if (video.length) {
      mp.push([null, { v: "Google Plan", bold: true, fill: FILL.title }, null, null, { v: "Objective - Reach", bold: true }]);
      mp.push([null, ...["Ad Unit", "Placement", "Platform", "Targeting", "Category", "Buy Type", "Month", "Start Date", "End Date", "Total Cost", "IMPRESSIONS", "Reach", "CTR", "Video Views", "CPV", "CPC", "VTR"].map((h) => hd(h))]);
      for (const l of video) {
        const r = mp.length + 1, v = l.values || {};
        mp.push([null, ...mlead(l), { v: v.cost, fmt: "#,##0" }, { v: v.impressions, fmt: "#,##0" }, { v: v.reach ?? "", fmt: "#,##0" }, { v: v.ctr ?? "", fmt: "0.00%" }, { v: v.videoViews ?? "", fmt: "#,##0" },
          { f: IFE(`K${r}/O${r}`), v: v.cpv ?? "", fmt: "#,##0.00" }, { f: IFE(`K${r}/(L${r}*N${r})`), v: v.cpc ?? "", fmt: "#,##0.00" }, { f: IFE(`O${r}/L${r}`), v: v.vtr ?? "", fmt: "0.00%" }]);
      }
    }
  }

  // ---------- Summary ----------
  const sm = [[]];
  sm.push([null, { v: `${report.accountName} · Google Ads summary`, bold: true, fill: FILL.title, size: 12 }]);
  sm.push([null, "Reporting period", { v: `${report.since} to ${report.until}` }]);
  sm.push([null, "Amounts in", report.currency || "account currency"]);
  if (plan) sm.push([null, "Media plan", { v: `${MONTH(`${plan.month}-01`)} plan, saved by ${plan.uploadedBy || "someone"}` }]);
  sm.push([]);
  sm.push([null, hd("Metrics"), ...(P ? [hd("Planned")] : []), hd("Delivered")]);
  const dl = (i) => `Google_Report!${at(i, 1)}${salesTot}`, pf = (i) => `Google_Report!${at(i, 0)}${salesTot}`;
  const both = (label, fd, vd, fp, vp, fmt) => [null, { v: label, border: true }, ...(P ? [{ f: fp, v: vp, fmt, border: true }] : []), { f: fd, v: vd, fmt, border: true }];
  const qd = (x) => ({ cpo: x.pur ? x.cost / x.pur : 0, roas: x.cost ? x.rev / x.cost : "", ctr: x.impr ? x.clk / x.impr : 0 });
  sm.push(both("Spends", dl(0), TD.cost, pf(0), TP.cost, "#,##0"));
  if (videoTot) sm.push(both("Spend (Video)", `Google_Report!${at(0, 1)}${videoTot}`, VD.cost, `Google_Report!${at(0, 0)}${videoTot}`, VP.cost, "#,##0"));
  sm.push(both("Platform Revenue", dl(7), TD.rev, pf(7), TP.rev, "#,##0"));
  sm.push(both("Orders", dl(6), TD.pur, pf(6), TP.pur, "#,##0"));
  sm.push(both("CPO", IFE(`${dl(0)}/${dl(6)}`, "0"), qd(TD).cpo, IFE(`${pf(0)}/${pf(6)}`, "0"), qd(TP).cpo, "#,##0"));
  sm.push(both("ROAS", IFE(`${dl(7)}/${dl(0)}`), qd(TD).roas, IFE(`${pf(7)}/${pf(0)}`), qd(TP).roas, "#,##0.00"));
  sm.push(both("Impressions", dl(1), TD.impr, pf(1), TP.impr, "#,##0"));
  sm.push(both("Clicks", dl(2), TD.clk, pf(2), TP.clk, "#,##0"));
  sm.push(both("CTR", IFE(`${dl(2)}/${dl(1)}`, "0"), qd(TD).ctr, IFE(`${pf(2)}/${pf(1)}`, "0"), qd(TP).ctr, "0.00%"));
  if (P) sm.push([null, { v: "% budget consumed", border: true }, { v: "", border: true }, { f: IFE(`${dl(0)}/${pf(0)}`), v: TP.cost ? TD.cost / TP.cost : "", fmt: "0.0%", border: true }]);
  sm.push([]);
  sm.push([null, hd("By ad unit"), hd("Spends"), hd("Orders"), hd("Revenue"), hd("ROAS")]);
  const allUnits = [...salesUnits.map((u, k) => [u, first + k]), ...(videoUnits.length ? videoUnits.map((u, k) => [u, videoTot - videoUnits.length + k]) : [])];
  allUnits.forEach(([u, r]) => sm.push([null, { v: u.adUnit, border: true }, { f: `Google_Report!${at(0, 1)}${r}`, v: u.cost, fmt: "#,##0", border: true }, isVideo(u.adUnit) ? { v: "", border: true } : { f: `Google_Report!${at(6, 1)}${r}`, v: u.conversions, fmt: "#,##0", border: true }, isVideo(u.adUnit) ? { v: "", border: true } : { f: `Google_Report!${at(7, 1)}${r}`, v: u.value, fmt: "#,##0", border: true }, isVideo(u.adUnit) ? { v: "", border: true } : { f: IFE(`Google_Report!${at(7, 1)}${r}/Google_Report!${at(0, 1)}${r}`), v: u.cost ? u.value / u.cost : "", fmt: "#,##0.00", border: true }]));

  const sheets = [
    { name: "Summary", rows: sm, widths: [6, 22, 16, 16, 16, 16], grid: false },
    { name: "Google_Report", rows: g, widths: [3, 12, 12, 18, 18, 12, 10, 11, 11, 11, ...Array(24).fill(12)], merges: [], freeze: { rows: 4 }, grid: false },
    ...(plan ? [{ name: "Media Plan", rows: mp, widths: [3, 12, 14, 18, 30, 12, 10, 11, 11, 11, 13, 13, 11, 9, 9, 11, 9, 9, 9, 12, 9, 9, 10], grid: false }] : []),
    { name: "Raw_Google", rows: raw, widths: [18, 11, 14, 60, 18, 11, 10, 12, 12, 10, 8, 9, 9, 9, 12, 8, 9, 9, 8, 8, 11, 8], freeze: { rows: 1 } },
  ];
  // where the totals sit, for the combined Meta + Google Summary: { f: "Google_Report!L10", v } per side
  const ref = (i, v, off) => ({ f: `Google_Report!${at(i, off)}${salesTot}`, v });
  sheets.refs = {
    hasPlan: P,
    sales: { cost: { p: P ? ref(0, TP.cost, 0) : null, d: ref(0, TD.cost, 1) }, revenue: { p: P ? ref(7, TP.rev, 0) : null, d: ref(7, TD.rev, 1) }, impressions: { p: P ? ref(1, TP.impr, 0) : null, d: ref(1, TD.impr, 1) }, clicks: { p: P ? ref(2, TP.clk, 0) : null, d: ref(2, TD.clk, 1) }, purchases: { p: P ? ref(6, TP.pur, 0) : null, d: ref(6, TD.pur, 1) } },
    video: videoTot ? { p: P ? { f: `Google_Report!${at(0, 0)}${videoTot}`, v: VP.cost } : null, d: { f: `Google_Report!${at(0, 1)}${videoTot}`, v: VD.cost } } : null,
  };
  return sheets;
}
export const googleAdsWorkbookBytes = (report) => buildWorkbook({ sheets: googleAdsSheets(report) });
export const googleAdsFileName = (report) => `Google Ads report - ${report.accountName} - ${report.since} to ${report.until}.xlsx`.replace(/[\\/:*?"<>|]/g, " ");
/** Name for the Google Sheet copy. */
export const googleAdsSheetTitle = (report) => `${report.accountName} Google Ads Report - ${report.since} to ${report.until}`.replace(/[\\/:*?"<>|]/g, " ");
