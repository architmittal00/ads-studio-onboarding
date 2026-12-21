import { METRICS, REACH_METRICS } from "./metrics";

// The Excel file of the "Meta MTD report", built the way the Shesha Ayurveda MTD workbook is: Summary, Media Plan (a Conversion block and a TOF / MOF block),
// Meta_Report (conversion campaigns apart from TOF / MOF campaigns) and, for the day-on-day type, Meta Funnel. Formulas follow that workbook: the plan's
// calculated columns come from the typed-in ones (impressions = cost / CPM x 1000, clicks = impressions x CTR, ...), Meta_Report's planned side points at the Media Plan
// sheet, its delivered ratios work out from the delivered amounts beside them, and the Summary points at Meta_Report. Every formula cell also carries its value.
// Delivered amounts are numbers (the reference holds them as SUMIFS over a raw data sheet, which this file does not have).
// `report` is what buildMtdReport returns.

const FM = {
  cost: "#,##0", impressions: "#,##0", clicks: "#,##0", ctr: "0.00%", cpc: "#,##0.00", cpm: "#,##0.00", lpv: "#,##0", clickToLpv: "0.00%", atc: "#,##0", clickToAtc: "0.00%",
  ic: "#,##0", atcToIc: "0.00%", icToPur: "0.00%", purchases: "#,##0", revenue: "#,##0", roas: "#,##0.0", cpp: "#,##0.00", aov: "#,##0", cvr: "0.00%", frequency: "#,##0.0", reach: "#,##0",
};
const ACC = '_(* #,##0_);_(* \\(#,##0\\);_(* "-"??_);_(@_)';
const INR = '_ [$₹-4009]\\ * #,##0_ ;_ [$₹-4009]\\ * \\-#,##0_ ;_ [$₹-4009]\\ * "-"??_ ;_ @_ ';
const NAVY = "2F5496", GREY = "7F7F7F", HEAD = "D8D8D8", CREAM = "FFF2CC", BLUE = "C9DAF8", PINK = "F3C2BD", GOLD = "FFD966", SAND = "FFE599", PALE = "F3F3F3", GREEN = "D9EAD3", SILVER = "CCCCCC";
const col = (i) => { let n = i + 1, s = ""; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; };
const num = (v) => (v == null || !Number.isFinite(v) ? null : v);
const close = (a, b) => a != null && b != null && Math.abs(a - b) <= 1e-3 * Math.max(Math.abs(a), Math.abs(b), 1e-9);
const serial = (iso) => (iso ? (Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 86400000 : null);
const monthName = (key) => new Date(`${key}-01T00:00:00Z`).toLocaleString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
const monthShort = (key) => new Date(`${key}-01T00:00:00Z`).toLocaleString("en-IN", { month: "short", timeZone: "UTC" });
const dateLabel = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");

/** A sheet built cell by cell ("K6") and read out as rows. */
class Grid {
  constructor() { this.cells = new Map(); this.merges = []; }
  set(ref, cell) { this.cells.set(ref, cell); return this; }
  merge(range) { this.merges.push(range); }
  rows() {
    let maxR = 0, maxC = 0; const at = [];
    for (const [ref, cell] of this.cells) {
      const m = /^([A-Z]+)(\d+)$/.exec(ref); let c = 0; for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64; c -= 1; const r = +m[2] - 1;
      at.push([r, c, cell]); maxR = Math.max(maxR, r); maxC = Math.max(maxC, c);
    }
    const out = Array.from({ length: maxR + 1 }, () => Array(maxC + 1).fill(null));
    for (const [r, c, cell] of at) out[r][c] = cell;
    return out;
  }
}
// a table cell: centred, thin black box, in the given font. `f` makes it a formula cell (v is the value it works out to).
const T = (font, size) => (v, o = {}) => ({ ...(o.f ? { f: o.f } : {}), v: o.f ? num(v) : typeof v === "number" ? num(v) : v, fmt: o.fmt, fill: o.fill, bold: o.bold, color: o.color, wrap: o.wrap, align: o.align, center: o.align ? false : true, border: true, font, size });
const cal10 = T("Calibri", 10), cal11 = T("Calibri", 11), ar10 = T("Arial", 10);

// ── plan values that follow the sheet's own formulas (a column the person typed over keeps their number and loses its formula)
const CONV_FORMULA = {
  impressions: (v) => (v.cpm ? (v.cost / v.cpm) * 1000 : null), clicks: (v) => v.impressions * v.ctr, cpc: (v) => (v.clicks ? v.cost / v.clicks : null), lpv: (v) => v.clicks * v.clickToLpv,
  atc: (v) => v.clicks * v.clickToAtc, ic: (v) => v.atc * v.atcToIc, purchases: (v) => v.ic * v.icToPur, revenue: (v) => v.aov * v.purchases, roas: (v) => (v.cost ? v.revenue / v.cost : null),
  cpp: (v) => (v.purchases ? v.cost / v.purchases : null), cvr: (v) => (v.clicks ? v.purchases / v.clicks : null),
};
const REACH_FORMULA = {
  impressions: (v) => (v.cpm ? (v.cost / v.cpm) * 1000 : null), clicks: (v) => v.impressions * v.ctr, cpc: (v) => (v.clicks ? v.cost / v.clicks : null),
  lpv: (v) => (v.clickToLpv != null ? v.clicks * v.clickToLpv : null), reach: (v) => (v.frequency ? v.impressions / v.frequency : null),
};
function consistent(values, FORMULA) {
  const cur = { ...values }; const follows = {};
  for (const k of Object.keys(FORMULA)) { const fv = FORMULA[k](cur); if (fv != null && Number.isFinite(fv) && close(cur[k], fv)) { cur[k] = fv; follows[k] = true; } }
  return { values: cur, follows };
}
const d0 = (a, b) => (b ? a / b : null);
/** Totals of a block's lines: amounts added, ratios worked out again from the sums. */
function convTotals(list) {
  const sum = (k) => list.reduce((t, v) => t + (v[k] || 0), 0);
  const t = {}; for (const k of ["cost", "impressions", "clicks", "lpv", "atc", "ic", "purchases", "revenue"]) t[k] = sum(k);
  return Object.assign(t, { ctr: d0(t.clicks, t.impressions), cpc: d0(t.cost, t.clicks), cpm: t.impressions ? (t.cost / t.impressions) * 1000 : null, clickToLpv: d0(t.lpv, t.clicks), clickToAtc: d0(t.atc, t.clicks), atcToIc: d0(t.ic, t.atc), icToPur: d0(t.purchases, t.ic), roas: d0(t.revenue, t.cost), cpp: d0(t.cost, t.purchases), aov: d0(t.revenue, t.purchases), cvr: d0(t.purchases, t.clicks) });
}
function reachSum(list) {
  const sum = (k) => { const v = list.map((x) => x[k]).filter((x) => typeof x === "number"); return v.length ? v.reduce((t, x) => t + x, 0) : null; };
  const t = { cost: sum("cost"), impressions: sum("impressions"), clicks: sum("clicks"), lpv: sum("lpv"), reach: sum("reach") };
  return Object.assign(t, { ctr: d0(t.clicks, t.impressions), cpc: d0(t.cost, t.clicks), cpm: t.impressions ? (t.cost / t.impressions) * 1000 : null, clickToLpv: t.lpv != null ? d0(t.lpv, t.clicks) : null, frequency: t.reach ? d0(t.impressions, t.reach) : null });
}

// ── Meta_Report columns: A..J labels, then a Planned and a Delivered column for each metric (the reference leaves "IC to Pur" out of this sheet)
const PLAN_HEAD = { cost: "Planned Cost", impressions: "Impressions", clicks: "Clicks", ctr: "CTR", cpc: "CPC", cpm: "CPM", lpv: "LP View", clickToLpv: "Click to LPV", atc: "ATC", clickToAtc: "Click To ATC", ic: "Checkout Initiated", atcToIc: "ATC to IC", icToPur: "IC to Pur", purchases: "Purchases", revenue: "Revenue", roas: "ROAS", cpp: "CPP", aov: "AOV", cvr: "CVR" };
const MR_LIST = METRICS.filter((m) => m.key !== "icToPur");
const MR_HEAD = { cost: "Total Cost", impressions: "Impressions", clicks: "Clicks", ctr: "CTR", cpc: "CPC", cpm: "CPM", lpv: "LP View", clickToLpv: "Click to LPV", atc: "ATC", clickToAtc: "Click To ATC", ic: "Checkout Initiated", atcToIc: "ATC to CI", purchases: "Purchases", revenue: "Revenue", roas: "ROAS", cpp: "CPP", aov: "AOV", cvr: "CVR" };
const MR = Object.fromEntries(MR_LIST.map((m, i) => [m.key, { p: col(10 + i * 2), d: col(11 + i * 2) }]));
const MR_REACH = ["cost", "impressions", "clicks", "ctr", "cpc", "cpm", "lpv", "clickToLpv"];
const LABEL_HEAD = ["Account Name ", "Ad Unit", "Objective", "Platform", "Targeting", "Product", "Location ", "Month", "Start Date", "End Date"];

// ratios of a row from the amounts beside them: key -> formula text for the given column map and row
const RATIOS = (c, r) => ({
  ctr: `${c.clicks}${r}/${c.impressions}${r}`, cpc: `${c.cost}${r}/${c.clicks}${r}`, cpm: `${c.cost}${r}/${c.impressions}${r}*1000`, clickToLpv: `${c.lpv}${r}/${c.clicks}${r}`,
  clickToAtc: `${c.atc}${r}/${c.clicks}${r}`, atcToIc: `${c.ic}${r}/${c.atc}${r}`, icToPur: `${c.purchases}${r}/${c.ic}${r}`, roas: `${c.revenue}${r}/${c.cost}${r}`,
  cpp: `${c.cost}${r}/${c.purchases}${r}`, aov: `${c.revenue}${r}/${c.purchases}${r}`, cvr: `${c.purchases}${r}/${c.clicks}${r}`,
});

export function mtdSheets(report) {
  if (report.hasPlan === false) return deliveredOnly(report);
  const { range } = report;
  const conv = report.lines || [];
  const groups = report.reach?.groups || [];
  const Dconv = report.total?.delivered || null;
  const planLines = conv.map((l) => ({ ...l, ...(() => { const c = consistent(l.planned, CONV_FORMULA); return { planned: c.values, follows: c.follows }; })() }));
  const start = range.since, end = range.through || range.until;

  // ── Media Plan: the Conversion block, then the TOF / MOF block
  const mp = new Grid();
  const PC = Object.fromEntries(METRICS.map((m, i) => [m.key, col(10 + i)]));
  const RC = Object.fromEntries(REACH_METRICS.map((m, i) => [m.key, col(10 + i)]));
  const monthText = monthName(report.month);
  const convTotal = 5 + planLines.length; // when there are conversion lines
  const convFirst = 5, convLast = 4 + planLines.length;
  let convTotalRow = null;
  let r = 3;
  const blockTitle = (row, title, objective, width) => {
    mp.set(`B${row}`, cal10(title, { fill: NAVY, bold: true, color: "FFFFFF" })); mp.set(`C${row}`, cal10("", { fill: NAVY })); mp.set(`D${row}`, cal10("", { fill: NAVY })); mp.merge(`B${row}:D${row}`);
    mp.set(`E${row}`, cal10(objective, { fill: GREY, color: "FFFFFF" })); for (const x of ["F", "G", "H"]) mp.set(`${x}${row}`, cal10("", { fill: GREY })); mp.merge(`E${row}:H${row}`);
  };
  const labelHead = ["Ad Unit", "Objective", "Platform", "Targeting", "Product", "Location", "Month", "Start Date", "End Date"];
  const labelCells = (row, l, objective) => {
    const lab = l.labels || {};
    [["B", "Display", true], ["C", objective || lab.objective || "", true], ["D", lab.platform || "Meta", false], ["E", lab.targeting || "", false], ["F", lab.product || "", false], ["G", lab.location || "", false]]
      .forEach(([x, v, bold]) => mp.set(`${x}${row}`, cal10(v, { bold })));
    mp.set(`H${row}`, cal10(monthText)); mp.set(`I${row}`, cal10(serial(start), { fmt: "d-mmm-yy" })); mp.set(`J${row}`, cal10(serial(report.range.until), { fmt: "d-mmm-yy" }));
  };
  if (planLines.length) {
    blockTitle(r, "Meta-Media Plan- (Conversion)", "Objective- Sales");
    labelHead.forEach((x, i) => mp.set(`${col(1 + i)}${r + 1}`, cal10(x, { fill: HEAD, bold: true, wrap: true })));
    METRICS.forEach((m, i) => mp.set(`${col(10 + i)}${r + 1}`, cal10(PLAN_HEAD[m.key], { fill: HEAD, bold: true, wrap: true })));
    const first = r + 2, last = r + 1 + planLines.length, total = last + 1; convTotalRow = total;
    planLines.forEach((l, i) => {
      const row = first + i;
      labelCells(row, l, "Conversion");
      const F = {
        impressions: `IFERROR((${PC.cost}${row}/${PC.cpm}${row})*1000,"")`, clicks: `IFERROR(${PC.impressions}${row}*${PC.ctr}${row},"")`, cpc: `IFERROR(${PC.cost}${row}/${PC.clicks}${row},"")`,
        lpv: `IFERROR(${PC.clickToLpv}${row}*${PC.clicks}${row},"")`, atc: `IFERROR(${PC.clicks}${row}*${PC.clickToAtc}${row},"")`, ic: `IFERROR(${PC.atc}${row}*${PC.atcToIc}${row},"")`,
        purchases: `IFERROR(${PC.ic}${row}*${PC.icToPur}${row},"")`, revenue: `${PC.aov}${row}*${PC.purchases}${row}`, roas: `${PC.revenue}${row}/${PC.cost}${row}`,
        cpp: `IFERROR(${PC.cost}${row}/${PC.purchases}${row},"")`, cvr: `IFERROR(${PC.purchases}${row}/${PC.clicks}${row},"")`,
      };
      METRICS.forEach((m) => mp.set(`${PC[m.key]}${row}`, cal10(l.planned[m.key], { fmt: FM[m.key], ...(F[m.key] && l.follows[m.key] ? { f: F[m.key] } : {}) })));
    });
    const P = convTotals(planLines.map((l) => l.planned));
    mp.set(`B${total}`, ar10("Total", { fill: GOLD, bold: true })); for (const x of ["C", "D", "E", "F", "G", "H", "I", "J"]) mp.set(`${x}${total}`, ar10("", { fill: GOLD, bold: true })); mp.merge(`B${total}:J${total}`);
    const TF = RATIOS(PC, total);
    METRICS.forEach((m) => {
      const sums = ["cost", "impressions", "clicks", "lpv", "atc", "ic", "purchases", "revenue"].includes(m.key);
      mp.set(`${PC[m.key]}${total}`, ar10(P[m.key], { fmt: FM[m.key], fill: GOLD, bold: true, f: sums ? `SUM(${PC[m.key]}${first}:${PC[m.key]}${last})` : `IFERROR(${TF[m.key]},"")` }));
    });
    r = total + 3;
  }
  let reachBlock = null;
  if (groups.some((g) => g.lines.length)) {
    blockTitle(r, "Meta-Media Plan ", "Objective- Reach");
    labelHead.forEach((x, i) => mp.set(`${col(1 + i)}${r + 1}`, cal10(x, { fill: HEAD, bold: true, wrap: true })));
    REACH_METRICS.forEach((m, i) => mp.set(`${col(10 + i)}${r + 1}`, cal10(m.key === "cost" ? "Planned Cost" : m.key === "lpv" ? "LP View" : m.label, { fill: HEAD, bold: true, wrap: true })));
    const flat = groups.flatMap((g) => g.lines.map((l) => ({ ...l, kind: g.label, ...(() => { const c = consistent(l.planned, REACH_FORMULA); return { planned: c.values, follows: c.follows }; })() })));
    const first = r + 2, last = r + 1 + flat.length, total = last + 1;
    flat.forEach((l, i) => {
      const row = first + i;
      labelCells(row, l, l.kind);
      const F = {
        impressions: `IFERROR((${RC.cost}${row}/${RC.cpm}${row})*1000,"")`, clicks: `IFERROR(${RC.impressions}${row}*${RC.ctr}${row},"")`, cpc: `IFERROR(${RC.cost}${row}/${RC.clicks}${row},"")`,
        lpv: `IFERROR(${RC.clickToLpv}${row}*${RC.clicks}${row},"")`, reach: `IFERROR(${RC.impressions}${row}/${RC.frequency}${row},"")`,
      };
      REACH_METRICS.forEach((m) => mp.set(`${RC[m.key]}${row}`, cal10(l.planned[m.key], { fmt: FM[m.key], ...(F[m.key] && l.follows[m.key] ? { f: F[m.key] } : {}) })));
    });
    const P = reachSum(flat.map((l) => l.planned));
    mp.set(`B${total}`, cal10("Total", { bold: true })); for (const x of ["C", "D", "E", "F", "G", "H", "I", "J"]) mp.set(`${x}${total}`, cal10("", { bold: true })); mp.merge(`B${total}:J${total}`);
    const sumF = (k) => `SUM(${RC[k]}${first}:${RC[k]}${last})`;
    const TFR = { ctr: `${RC.clicks}${total}/${RC.impressions}${total}`, cpc: `${RC.cost}${total}/${RC.clicks}${total}`, cpm: `(${RC.cost}${total}/${RC.impressions}${total})*1000`, clickToLpv: `${RC.lpv}${total}/${RC.clicks}${total}`, frequency: `${RC.impressions}${total}/${RC.reach}${total}` };
    REACH_METRICS.forEach((m) => mp.set(`${RC[m.key]}${total}`, cal10(P[m.key], { fmt: FM[m.key], bold: true, f: ["cost", "impressions", "clicks", "lpv", "reach"].includes(m.key) ? sumF(m.key) : `IFERROR(${TFR[m.key]},"")` })));
    reachBlock = { first, last, total, flat };
  }

  // ── Meta_Report
  const mr = new Grid();
  const headRows = (row, title, fill, cols) => {
    mr.set(`A${row}`, cal10(title, { fill, bold: true })); for (let i = 1; i < 10; i++) mr.set(`${col(i)}${row}`, cal10("", { fill })); mr.merge(`A${row}:J${row}`);
    LABEL_HEAD.forEach((x, i) => { mr.set(`${col(i)}${row + 1}`, cal10(x, { fill: CREAM, bold: true })); mr.set(`${col(i)}${row + 2}`, cal10("", { fill: CREAM, bold: true })); mr.merge(`${col(i)}${row + 1}:${col(i)}${row + 2}`); });
    cols.forEach((k, i) => {
      const p = col(10 + i * 2), d = col(11 + i * 2);
      mr.set(`${p}${row + 1}`, cal10(MR_HEAD[k], { fill: BLUE, bold: true })); mr.set(`${d}${row + 1}`, cal10("", { fill: BLUE, bold: true })); mr.merge(`${p}${row + 1}:${d}${row + 1}`);
      mr.set(`${p}${row + 2}`, cal10("Planned", { fill: PINK, bold: true })); mr.set(`${d}${row + 2}`, cal10("Delivered", { bold: true }));
    });
  };
  // section 1: conversion campaigns (every campaign without TOF / MOF in its name)
  headRows(3, "Meta Report  - SR Account (excluding TOF & MOF campaigns)", BLUE, MR_LIST.map((m) => m.key));
  const row1 = 6;
  const first = conv[0]?.labels || {};
  const joined = (k) => [...new Set(conv.map((l) => l.labels?.[k]).filter(Boolean))].join(" | ");
  [["A", report.accountName], ["B", "Display"], ["C", "Conversion"], ["D", first.platform || "Meta"], ["E", joined("targeting")], ["F", joined("product")], ["G", first.location || "India"], ["H", monthShort(report.month)]]
    .forEach(([x, v]) => mr.set(`${x}${row1}`, cal10(v)));
  mr.set(`I${row1}`, cal10(serial(start), { fmt: "m/d/yyyy" })); mr.set(`J${row1}`, cal10(serial(end), { fmt: "m/d/yyyy" }));
  const Pc = convTotalRow ? convTotals(planLines.map((l) => l.planned)) : null;
  const pcol = Object.fromEntries(MR_LIST.map((m) => [m.key, MR[m.key].p])), dcol = Object.fromEntries(MR_LIST.map((m) => [m.key, MR[m.key].d]));
  const PR = RATIOS(pcol, row1), DR = RATIOS(dcol, row1);
  const AMOUNT = new Set(["cost", "impressions", "clicks", "lpv", "atc", "ic", "purchases", "revenue"]);
  MR_LIST.forEach((m) => {
    const planned = !Pc ? cal10(null, { fmt: FM[m.key] }) : AMOUNT.has(m.key) ? cal10(Pc[m.key], { fmt: FM[m.key], f: `'Media Plan'!${PC[m.key]}${convTotalRow}` }) : cal10(Pc[m.key], { fmt: FM[m.key], f: `IFERROR(${PR[m.key]},"")` });
    const delivered = !Dconv ? cal10(null, { fmt: FM[m.key] }) : AMOUNT.has(m.key) ? cal10(Dconv[m.key], { fmt: FM[m.key], align: undefined }) : cal10(Dconv[m.key], { fmt: FM[m.key], f: `IFERROR(${DR[m.key]},"")` });
    mr.set(`${MR[m.key].p}${row1}`, planned); mr.set(`${MR[m.key].d}${row1}`, delivered);
  });
  // section 2: TOF / MOF campaigns
  let reachRows = null;
  if (groups.length) {
    const top = 8;
    headRows(top, "Meta Report- only TOF/MOF campaigns", SAND, MR_REACH);
    const g0 = top + 3;
    groups.forEach((g, i) => {
      const row = g0 + i;
      const lab = g.lines[0]?.labels || {};
      [["A", report.accountName], ["B", "Display"], ["C", g.label], ["D", lab.platform || "Meta"], ["E", [...new Set(g.lines.map((l) => l.labels?.targeting).filter(Boolean))].join(" | ")], ["F", [...new Set(g.lines.map((l) => l.labels?.product).filter(Boolean))].join(" | ")], ["G", lab.location || "India"], ["H", monthShort(report.month)]]
        .forEach(([x, v]) => mr.set(`${x}${row}`, cal10(v)));
      mr.set(`I${row}`, cal10(serial(start), { fmt: "m/d/yyyy" })); mr.set(`J${row}`, cal10(serial(end), { fmt: "m/d/yyyy" }));
      const pc2 = Object.fromEntries(MR_REACH.map((k) => [k, MR[k].p])), dc2 = Object.fromEntries(MR_REACH.map((k) => [k, MR[k].d]));
      const PRr = { ctr: `${pc2.clicks}${row}/${pc2.impressions}${row}`, cpc: `${pc2.cost}${row}/${pc2.clicks}${row}`, cpm: `${pc2.cost}${row}/${pc2.impressions}${row}*1000`, clickToLpv: `${pc2.lpv}${row}/${pc2.clicks}${row}` };
      const DRr = { ctr: `${dc2.clicks}${row}/${dc2.impressions}${row}`, cpc: `${dc2.cost}${row}/${dc2.clicks}${row}`, cpm: `${dc2.cost}${row}/${dc2.impressions}${row}*1000`, clickToLpv: `${dc2.lpv}${row}/${dc2.clicks}${row}` };
      const planRows = reachBlock ? reachBlock.flat.map((l, idx) => ({ l, idx })).filter((x) => x.l.kind === g.label) : [];
      MR_REACH.forEach((k) => {
        const pAmount = ["cost", "impressions", "clicks", "lpv"].includes(k);
        let planned;
        if (!g.planned) planned = cal10(null, { fmt: FM[k] });
        else if (pAmount && planRows.length) planned = cal10(g.planned[k], { fmt: FM[k], f: `SUMIF('Media Plan'!$C$${reachBlock.first}:$C$${reachBlock.last},"${g.label}",'Media Plan'!${RC[k]}$${reachBlock.first}:${RC[k]}$${reachBlock.last})` });
        else planned = cal10(g.planned[k], { fmt: FM[k], f: `IFERROR(${PRr[k]},"")` });
        const dv = g.delivered;
        const delivered = !dv ? cal10(null, { fmt: FM[k] }) : pAmount ? cal10(dv[k], { fmt: FM[k] }) : cal10(dv[k], { fmt: FM[k], f: `IFERROR(${DRr[k]},"")` });
        mr.set(`${MR[k].p}${row}`, planned); mr.set(`${MR[k].d}${row}`, delivered);
      });
    });
    const tot = g0 + groups.length, lastG = tot - 1;
    mr.set(`A${tot}`, ar10("Total", { fill: PALE, bold: true, size: 11 })); for (let i = 1; i < 10; i++) mr.set(`${col(i)}${tot}`, ar10("", { fill: PALE })); mr.merge(`A${tot}:J${tot}`);
    const dTot = groups.some((g) => g.delivered) ? (() => { const t = { cost: 0, impressions: 0, clicks: 0, lpv: 0 }; for (const g of groups) if (g.delivered) for (const k of Object.keys(t)) t[k] += g.delivered[k] || 0; return t; })() : null;
    const pTot = reachSum(groups.filter((g) => g.planned).map((g) => g.planned));
    const pcT = Object.fromEntries(MR_REACH.map((k) => [k, MR[k].p])), dcT = Object.fromEntries(MR_REACH.map((k) => [k, MR[k].d]));
    MR_REACH.forEach((k) => {
      const amount = ["cost", "impressions", "clicks", "lpv"].includes(k);
      const rp = { ctr: `${pcT.clicks}${tot}/${pcT.impressions}${tot}`, cpc: `${pcT.cost}${tot}/${pcT.clicks}${tot}`, cpm: `${pcT.cost}${tot}/${pcT.impressions}${tot}*1000`, clickToLpv: `${pcT.lpv}${tot}/${pcT.clicks}${tot}` };
      const rd = { ctr: `${dcT.clicks}${tot}/${dcT.impressions}${tot}`, cpc: `${dcT.cost}${tot}/${dcT.clicks}${tot}`, cpm: `${dcT.cost}${tot}/${dcT.impressions}${tot}*1000`, clickToLpv: `${dcT.lpv}${tot}/${dcT.clicks}${tot}` };
      const dVal = dTot ? (amount ? dTot[k] : { ctr: d0(dTot.clicks, dTot.impressions), cpc: d0(dTot.cost, dTot.clicks), cpm: dTot.impressions ? (dTot.cost / dTot.impressions) * 1000 : null, clickToLpv: d0(dTot.lpv, dTot.clicks) }[k]) : null;
      mr.set(`${MR[k].p}${tot}`, cal10(pTot[k], { fmt: FM[k], f: amount ? `SUM(${MR[k].p}${g0}:${MR[k].p}${lastG})` : `IFERROR(${rp[k]},"")` }));
      mr.set(`${MR[k].d}${tot}`, cal10(dVal, { fmt: FM[k], f: amount ? `SUM(${MR[k].d}${g0}:${MR[k].d}${lastG})` : `IFERROR(${rd[k]},"")` }));
    });
    reachRows = { total: tot };
  }

  // ── Summary: a Meta block (K:M) that points at Meta_Report and Media Plan, and the overall block (B:D) that points at the Meta block (Google is not part of this report)
  const sm = new Grid();
  const planned = !!Pc;
  sm.set("B2", cal11(`${report.accountName} Media Summary`, { fill: CREAM, bold: true })); sm.set("C2", cal11("", { fill: CREAM })); sm.merge("B2:C2");
  [["H2", "Current Month", "I2", monthText, null], ["H3", "Updated till", "I3", end ? dateLabel(end) : "", null], ["H4", "Reporting Date", "I4", serial(end), "mm-dd-yyyy"]]
    .forEach(([hr, hv, vr, vv, fmt]) => { sm.set(hr, cal11(hv, { fill: SILVER, bold: true })); sm.set(vr, cal11(vv, { fmt })); });
  ["Platform", "Planned Budget", "Order", "CPO"].forEach((x, i) => sm.set(`${col(1 + i)}3`, cal11(x, { bold: true, align: i ? undefined : "left" })));
  const cpo = Pc ? d0(Pc.cost, Pc.purchases) : null;
  sm.set("B4", cal11("Meta ", { align: "left" })); sm.set("C4", cal11(Pc?.cost, { fmt: INR, f: "L9" })); sm.set("D4", cal11(Pc?.purchases, { fmt: ACC, f: "L17" })); sm.set("E4", cal11(cpo, { fmt: INR, f: 'IFERROR(C4/D4,"")', align: "right" }));
  sm.set("B5", cal11("Total ", { align: "left" })); sm.set("C5", cal11(Pc?.cost, { fmt: INR, f: "SUM(C4:C4)" })); sm.set("D5", cal11(Pc?.purchases, { fmt: ACC, f: "SUM(D4:D4)" })); sm.set("E5", cal11(cpo, { fmt: INR, f: 'IFERROR(C5/D5,"")', align: "right" }));
  sm.set("K7", cal11("Meta", { bold: true })); sm.set("L7", cal11("")); sm.set("M7", cal11("")); sm.merge("K7:M7");
  for (const [c0, c1, c2] of [["B", "C", "D"], ["K", "L", "M"]]) { sm.set(`${c0}8`, cal11(" Metrics", { fill: CREAM, bold: true })); sm.set(`${c1}8`, cal11("Planned Metrics", { fill: CREAM, bold: true })); sm.set(`${c2}8`, cal11("Delivered Metrics", { fill: CREAM, bold: true })); }
  const Dc = Dconv || null;
  const tofPlan = groups.reduce((t, g) => t + (g.planned?.cost || 0), 0) || null;
  const tofDel = groups.length && report.summary.tofMofDelivered != null ? report.summary.tofMofDelivered : null;
  // [label, Meta_Report metric (direct pull), the Totals key for its value, number format]
  const ROWS = [
    [9, "Spends", "cost", ACC], [10, "Spend (MOF+TOF)", null, ACC], [11, "Platform Revenue ", "revenue", ACC], [12, "Shopify Revenue ", null, ACC], [13, "IMPRESSIONS", "impressions", ACC], [14, "CLICKS", "clicks", ACC],
    [15, "CTR", null, "0.0%"], [16, "CPM", null, ACC], [17, "Purchases", "purchases", ACC], [18, "AOV ", null, ACC], [19, "CPP ", null, ACC], [20, "Platform ROAS", null, "#,##0.0"], [21, "Website ROAS", null, "#,##0.0"], [22, "Conv Rate", null, "0.0%"],
  ];
  const VAL = { 9: "cost", 11: "revenue", 13: "impressions", 14: "clicks", 15: "ctr", 16: "cpm", 17: "purchases", 18: "aov", 19: "cpp", 20: "roas", 22: "cvr" };
  const RATIO = { 15: (c) => `${c}14/${c}13`, 16: (c) => `${c}9/${c}13*1000`, 18: (c) => `${c}11/${c}17`, 19: (c) => `${c}9/${c}17`, 20: (c) => `${c}11/${c}9`, 21: (c) => `${c}12/${c}9`, 22: (c) => `${c}17/${c}14` };
  const valueOf = (src, row) => (src && VAL[row] ? src[VAL[row]] ?? null : null);
  for (const [row, label, direct, fmt] of ROWS) {
    sm.set(`K${row}`, cal11(label, { wrap: true, align: "left" })); sm.set(`B${row}`, cal11(label, { wrap: true, align: "left" }));
    const o = { fmt, align: "right" };
    // Meta block: L = planned, M = delivered
    for (const [c, side, src] of [["L", "p", Pc], ["M", "d", Dc]]) {
      if (side === "p" && !planned) { sm.set(`${c}${row}`, cal11(null, o)); continue; }
      if (direct) sm.set(`${c}${row}`, cal11(valueOf(src, row), { ...o, f: `Meta_Report!${MR[direct][side]}${row1}` }));
      else if (row === 10) {
        const f = side === "p" ? (reachBlock ? `'Media Plan'!${RC.cost}${reachBlock.total}` : null) : (reachRows ? `Meta_Report!${MR.cost.d}${reachRows.total}` : null);
        sm.set(`${c}${row}`, cal11(side === "p" ? tofPlan : tofDel, { ...o, ...(f ? { f } : {}) }));
      } else if (row === 12) sm.set(`${c}${row}`, cal11(null, o));
      else if (row === 21) sm.set(`${c}${row}`, cal11(src ? 0 : null, { ...o, f: `IFERROR(${RATIO[21](c)},"")` }));
      else sm.set(`${c}${row}`, cal11(valueOf(src, row), { ...o, f: `IFERROR(${RATIO[row](c)},"")` }));
    }
    // overall block: C = planned, D = delivered
    for (const [c, from, src] of [["C", "L", Pc], ["D", "M", Dc]]) {
      if (c === "C" && !planned) { sm.set(`${c}${row}`, cal11(null, o)); continue; }
      if (direct || row === 10) sm.set(`${c}${row}`, cal11(row === 10 ? (c === "C" ? tofPlan : tofDel) : valueOf(src, row), { ...o, f: `${from}${row}` }));
      else if (row === 12) sm.set(`${c}${row}`, c === "C" ? cal11(Pc ? Pc.revenue * 0.86 : null, { ...o, f: `${c}11-14%*${c}11` }) : cal11(null, o));
      else if (row === 21) sm.set(`${c}${row}`, cal11(c === "C" && Pc ? d0(Pc.revenue * 0.86, Pc.cost * 1.18) : null, { ...o, f: `IFERROR(${c}12/(${c}9+18%*${c}9),"")` }));
      else sm.set(`${c}${row}`, cal11(valueOf(src, row), { ...o, f: `IFERROR(${RATIO[row](c)},"")` }));
    }
  }

  const sheets = [
    { name: "Summary", rows: sm.rows(), merges: sm.merges, widths: [3, 23.2, 17.1, 15.2, 12, 4, 4, 22.8, 15.8, 4, 19.2, 14, 16], grid: false },
    { name: "Media Plan", rows: mp.rows(), merges: mp.merges, widths: [3, 11, 13, 11, 34, 16, 12, 16, 12, 12, ...METRICS.map((m) => (m.key === "cost" ? 13 : 12))], grid: false },
    { name: "Meta_Report", rows: mr.rows(), merges: mr.merges, widths: [30.8, 8.5, 12.8, 9.4, 35, 11.4, 10.2, 8.2, 11, 11, ...MR_LIST.flatMap(() => [11, 11])], grid: false },
  ];
  if (report.dod) sheets.push(funnelSheet(report));
  // where the totals sit, for the combined Meta + Google Summary: { f: "Meta_Report!K6", v } per side (the conversion campaigns' row, and TOF + MOF spend)
  const mref = (k, side) => ({ f: `Meta_Report!${MR[k][side]}${row1}`, v: (side === "p" ? Pc : Dc)?.[k] ?? null });
  sheets.refs = {
    hasPlan: planned, month: report.month, end,
    conv: Object.fromEntries(["cost", "revenue", "impressions", "clicks", "purchases"].map((k) => [k, { p: planned && Pc ? mref(k, "p") : null, d: Dc ? mref(k, "d") : null }])),
    reach: { p: planned && reachBlock ? { f: `'Media Plan'!${RC.cost}${reachBlock.total}`, v: tofPlan } : null, d: reachRows ? { f: `Meta_Report!${MR.cost.d}${reachRows.total}`, v: tofDel } : null },
  };
  return sheets;
}

// ── Meta Funnel: the conversion campaigns' numbers for every day of the month (a total row on top, then one row per day)
const FUNNEL_HEAD = ["Date", "Spends", "Revenue", "ROAS", "CPM", "CTR%", "CPC", "LPV%", "Landing Page Views", "Add to Cart", "ATC%", "Cost per ATC", "Checkout Initiated", "Cost Per CI", "Purchases", "AOV", "ATC to CI%", "Adds of Payment % ", "IC to Purchase%", "IC%", "Clicks", "Impressions", "Adds of payment "];
const FUNNEL_FMT = ["mm/dd/yyyy", "#,##0.00", "#,##0", "0.0", "0", "0.00%", "0.00", "0.00%", "#,##0", "#,##0", "0.00%", "#,##0", "#,##0", "#,##0", "General", "0", "0.00%", "0.00%", "0.00%", "0.00%", "General", "General", "General"];
function funnelSheet(report) {
  const g = new Grid();
  const [y, m] = report.month.split("-").map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const byDay = new Map((report.daily || []).map((d) => [d.date, d]));
  const last = 2 + days;
  FUNNEL_HEAD.forEach((x, i) => g.set(`${col(i)}1`, ar10(x, { fill: GREEN, bold: true, wrap: true })));
  // source amounts by column letter: B spends, C revenue, I LPV, J ATC, M checkouts, O purchases, U clicks, V impressions, W adds of payment
  const SRC = { B: "spend", C: "revenue", I: "lpv", J: "atc", M: "ic", O: "purchases", U: "linkClicks", V: "impressions", W: "addPayment" };
  const ratios = (r) => ({
    D: `IFERROR(C${r}/B${r},"")`, E: `IFERROR((B${r}/V${r})*1000,"")`, F: `IFERROR((U${r}/V${r}),"")`, G: `IFERROR(B${r}/U${r},"")`, H: `IFERROR(I${r}/U${r},"")`, K: `IFERROR(J${r}/I${r},"")`, L: `IFERROR(B${r}/J${r},"")`,
    N: `IFERROR(B${r}/M${r},"")`, P: `IFERROR(C${r}/O${r},"")`, Q: `IFERROR(M${r}/J${r},"")`, R: `IFERROR(W${r}/M${r},"")`, S: `IFERROR(O${r}/M${r},"")`, T: `IFERROR(M${r}/I${r},"")`,
  });
  const val = (row, L) => {
    if (!row) return null;
    const t = row; const dv = (a, b) => (b ? a / b : null);
    return { D: dv(t.revenue, t.spend), E: t.impressions ? (t.spend / t.impressions) * 1000 : null, F: dv(t.linkClicks, t.impressions), G: dv(t.spend, t.linkClicks), H: dv(t.lpv, t.linkClicks), K: dv(t.atc, t.lpv), L: dv(t.spend, t.atc), N: dv(t.spend, t.ic), P: dv(t.revenue, t.purchases), Q: dv(t.ic, t.atc), R: dv(t.addPayment, t.ic), S: dv(t.purchases, t.ic), T: dv(t.ic, t.lpv) }[L] ?? null;
  };
  // total row
  const totals = { spend: 0, revenue: 0, lpv: 0, atc: 0, ic: 0, purchases: 0, linkClicks: 0, impressions: 0, addPayment: 0 };
  for (const d of report.daily || []) for (const k of Object.keys(totals)) totals[k] += d[k] || 0;
  g.set("A2", ar10(`${monthName(report.month).split(" ")[0]} Total`, { fill: GOLD, bold: true }));
  FUNNEL_HEAD.forEach((_, i) => {
    const L = col(i); if (i === 0) return;
    const sum = SRC[L], f = sum ? `SUM(${L}3:${L}${last})` : `IFERROR(${ratios(2)[L].replace(/^IFERROR\(|,""\)$/g, "")},"")`;
    g.set(`${L}2`, ar10(sum ? totals[sum] : val(totals, L), { fmt: FUNNEL_FMT[i], fill: GOLD, bold: true, f: sum ? f : ratios(2)[L] }));
  });
  for (let d = 1; d <= days; d++) {
    const r = 2 + d, iso = `${report.month}-${String(d).padStart(2, "0")}`;
    const row = byDay.get(iso);
    g.set(`A${r}`, ar10(serial(iso), { fmt: "mm/dd/yyyy", bold: true }));
    FUNNEL_HEAD.forEach((_, i) => {
      const L = col(i); if (i === 0) return;
      if (SRC[L]) g.set(`${L}${r}`, ar10(row ? row[SRC[L]] : null, { fmt: FUNNEL_FMT[i] }));
      else g.set(`${L}${r}`, ar10(row ? val(row, L) : null, { fmt: FUNNEL_FMT[i], f: ratios(r)[L], bold: L === "D" }));
    });
  }
  return { name: "Meta Funnel", rows: g.rows(), merges: [], widths: FUNNEL_HEAD.map((x, i) => (i === 0 ? 12 : 11.5)), freeze: { rows: 2 }, grid: true };
}

// ── no media plan at all: delivered numbers only (Summary, Meta_Report one row per campaign group, Meta Funnel for the day-on-day type)
function deliveredOnly(report) {
  const { range } = report;
  const D = { conversion: report.total.delivered, tof: null, mof: null };
  for (const g of report.reach?.groups || []) D[g.kind] = g.delivered;
  const sm = new Grid(), mr = new Grid();
  const end = range.through || range.until;
  sm.set("B2", cal11(`${report.accountName} Media Summary`, { fill: CREAM, bold: true })); sm.set("C2", cal11("", { fill: CREAM })); sm.merge("B2:C2");
  sm.set("B3", cal11("Metrics", { fill: CREAM, bold: true })); sm.set("C3", cal11("Delivered Metrics", { fill: CREAM, bold: true }));
  sm.set("E3", cal11("Report till date", { fill: SILVER, bold: true })); sm.set("F3", cal11(range.through ? dateLabel(range.through) : "Not started"));
  const rows = [["Spends", "cost", ACC], ["Platform Revenue ", "revenue", ACC], ["IMPRESSIONS", "impressions", ACC], ["CLICKS", "clicks", ACC], ["CTR", "ctr", "0.0%"], ["CPM", "cpm", ACC], ["Purchases", "purchases", ACC], ["AOV ", "aov", ACC], ["CPP ", "cpp", ACC], ["Platform ROAS", "roas", "#,##0.0"], ["Conv Rate", "cvr", "0.0%"]];
  rows.forEach(([label, k, fmt], i) => { sm.set(`B${4 + i}`, cal11(label, { align: "left" })); sm.set(`C${4 + i}`, cal11(D.conversion?.[k], { fmt, align: "right", f: `Meta_Report!${MRC_ROW(k)}4` })); });
  const lab = ["Objective", "Platform", "Month", "Start Date", "End Date"];
  lab.forEach((x, i) => { mr.set(`${col(i)}3`, cal10(x, { fill: CREAM, bold: true })); });
  MR_LIST.forEach((m, i) => mr.set(`${col(5 + i)}3`, cal10(MR_HEAD[m.key], { fill: BLUE, bold: true })));
  const RR = (r) => RATIOS(Object.fromEntries(MR_LIST.map((m) => [m.key, MRC_ROW(m.key)])), r);
  function MRC_ROW(k) { return col(5 + MR_LIST.findIndex((m) => m.key === k)); }
  const kinds = [["Conversion (excl. TOF & MOF)", "conversion"], ["TOF", "tof"], ["MOF", "mof"]];
  kinds.forEach(([name, key], idx) => {
    const r = 4 + idx; const d = D[key];
    if (idx && !d) return;
    [name, "Meta", monthShort(report.month), dateLabel(range.since), dateLabel(end)].forEach((v, i) => mr.set(`${col(i)}${r}`, cal10(v)));
    const ratios = RR(r);
    MR_LIST.forEach((m) => {
      const amount = ["cost", "impressions", "clicks", "lpv", "atc", "ic", "purchases", "revenue"].includes(m.key);
      mr.set(`${MRC_ROW(m.key)}${r}`, cal10(d ? d[m.key] : null, { fmt: FM[m.key], ...(d && !amount ? { f: `IFERROR(${ratios[m.key]},"")` } : {}) }));
    });
  });
  const sheets = [
    { name: "Summary", rows: sm.rows(), merges: sm.merges, widths: [3, 23.2, 18, 4, 16, 16], grid: false },
    { name: "Meta_Report", rows: mr.rows(), merges: [], widths: [28, 9, 9, 13, 13, ...MR_LIST.map(() => 12)], grid: false },
  ];
  if (report.dod) sheets.push(funnelSheet(report));
  const cell = (k, r, v) => ({ f: `Meta_Report!${MRC_ROW(k)}${r}`, v: v ?? null });
  const reachCells = [1, 2].filter((i) => D[kinds[i][1]]);
  sheets.refs = {
    hasPlan: false, month: report.month, end,
    conv: Object.fromEntries(["cost", "revenue", "impressions", "clicks", "purchases"].map((k) => [k, { p: null, d: D.conversion ? cell(k, 4, D.conversion[k]) : null }])),
    reach: { p: null, d: reachCells.length ? { f: reachCells.map((i) => `Meta_Report!${MRC_ROW("cost")}${4 + i}`).join("+"), v: reachCells.reduce((t, i) => t + (D[kinds[i][1]].cost || 0), 0) } : null },
  };
  return sheets;
}
