import { METRICS, LABELS, classifyHeader, parseValue } from "./metrics";

// From the rows of an uploaded file to "this is what we understood": which sheet, which block, which line of the Meta plan, and for each of its
// columns the value, where it came from (read from the sheet / calculated from other columns / missing, to be typed by the person).
// Pure functions, no fetching.

const colName = (i) => { let n = i + 1, s = ""; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; };
const text = (v) => (typeof v === "string" ? v.trim() : v == null ? "" : String(v));

/** The sheet that sounds like a media plan. -> { sheet } | { error, names } */
export function pickPlanSheet(sheets) {
  const names = (sheets || []).map((s) => s.name);
  const like = (sheets || []).filter((s) => /media\s*-?\s*plan/i.test(s.name));
  if (like.length) return { sheet: like.find((s) => /^media\s*-?\s*plan$/i.test(s.name.trim())) || like[0], others: like.length - 1 };
  if ((sheets || []).length === 1) return { sheet: sheets[0], others: 0, note: `The sheet is called "${sheets[0].name}", not like "Media Plan"; it was read anyway because it is the only one.` };
  return { error: `I could not find a sheet named like "Media Plan". The sheets in this file are: ${names.join(", ") || "none"}.`, names };
}

/** The Meta block of a media plan sheet: its header row and its lines. */
export function extractMetaPlan(rows) {
  const warnings = [];
  const R = rows || [];
  // the block title ("Meta Media Plan"), when the sheet has more than one block (Meta, Google)
  let start = 0; let title = null;
  for (let r = 0; r < R.length && !title; r++) for (const v of R[r] || []) if (/meta/i.test(text(v)) && /plan/i.test(text(v))) { title = text(v); start = r; break; }
  // the header row: the first row after the title where several cells are known column names
  let header = -1; let cols = [];
  for (let r = start; r < Math.min(R.length, start + 40); r++) {
    const found = (R[r] || []).map((v, c) => ({ c, hit: classifyHeader(v), raw: v })).filter((x) => x.hit);
    if (found.filter((x) => x.hit.type === "metric").length >= 3 && found.some((x) => x.hit.key === "cost")) { header = r; cols = found; break; }
  }
  if (header < 0) return { error: title ? `I found "${title}" but not its column headings (Planned Cost, Impressions, Clicks, CTR…).` : "I could not find the media plan's column headings (Planned Cost, Impressions, Clicks, CTR…) in this sheet.", warnings };
  // a Google plan has "Placement" / "Buy Type" headings: that is not the Meta plan
  const headerTexts = (R[header] || []).map((v) => text(v).toLowerCase());
  if (!title && (headerTexts.includes("placement") || headerTexts.includes("buy type"))) return { error: "The only plan I found in this sheet looks like the Google media plan (it has Placement / Buy Type columns). Only the Meta plan is supported for now.", warnings };
  const seen = new Set(); const metricCols = {}; const labelCols = {};
  for (const x of cols) {
    const key = `${x.hit.type}:${x.hit.key}`;
    if (seen.has(key)) { warnings.push(`The column "${text(x.raw)}" (${colName(x.c)}) repeats ${x.hit.key}; the first one is used.`); continue; }
    seen.add(key);
    (x.hit.type === "metric" ? metricCols : labelCols)[x.hit.key] = x.c;
  }
  const unknownHeaders = (R[header] || []).map((v, c) => ({ c, raw: text(v) })).filter((x) => x.raw && !classifyHeader(x.raw));
  const lines = []; let sheetTotal = null;
  for (let r = header + 1; r < R.length; r++) {
    const row = R[r] || [];
    if (!row.some((v) => v != null && text(v) !== "")) { if (lines.length || sheetTotal) break; continue; }
    const first = text(row.find((v) => v != null && text(v) !== ""));
    if (/media\s*plan|google/i.test(first) && !Object.values(metricCols).some((c) => typeof row[c] === "number")) break; // the next block's title
    const labels = {};
    for (const l of LABELS) if (labelCols[l.key] != null && text(row[labelCols[l.key]])) labels[l.key] = text(row[labelCols[l.key]]);
    const raw = {};
    for (const [key, c] of Object.entries(metricCols)) if (row[c] != null && text(row[c]) !== "") raw[key] = { raw: row[c], cell: `${colName(c)}${r + 1}` };
    if (!Object.keys(raw).length) continue;
    if (!Object.keys(labels).length || /^total/i.test(first)) { sheetTotal = { row: r + 1, raw }; if (lines.length) break; continue; }
    lines.push({ row: r + 1, labels, raw });
  }
  if (!lines.length) return { error: "The plan's column headings were found, but no plan line under them.", warnings };
  return { title, headerRow: header + 1, lines, sheetTotal, unknownHeaders: unknownHeaders.map((x) => `${x.raw} (${colName(x.c)})`), warnings };
}

// How one column can be worked out from others (the Media Plan sheet's own formulae, run both ways). A rule needs every column it names.
const RULES = [
  ["clicks", ["cost", "cpc"], (v) => v.cost / v.cpc, "planned cost ÷ CPC"],
  ["clicks", ["impressions", "ctr"], (v) => v.impressions * v.ctr, "impressions × CTR"],
  ["clicks", ["lpv", "clickToLpv"], (v) => v.lpv / v.clickToLpv, "LP views ÷ click to LPV"],
  ["clicks", ["atc", "clickToAtc"], (v) => v.atc / v.clickToAtc, "add to cart ÷ click to ATC"],
  ["clicks", ["purchases", "cvr"], (v) => v.purchases / v.cvr, "purchases ÷ CVR"],
  ["impressions", ["clicks", "ctr"], (v) => v.clicks / v.ctr, "clicks ÷ CTR"],
  ["impressions", ["cost", "cpm"], (v) => (v.cost / v.cpm) * 1000, "planned cost ÷ CPM × 1000"],
  ["ctr", ["clicks", "impressions"], (v) => v.clicks / v.impressions, "clicks ÷ impressions"],
  ["cpc", ["cost", "clicks"], (v) => v.cost / v.clicks, "planned cost ÷ clicks"],
  ["cpm", ["cost", "impressions"], (v) => (v.cost / v.impressions) * 1000, "planned cost ÷ impressions × 1000"],
  ["lpv", ["clicks", "clickToLpv"], (v) => v.clicks * v.clickToLpv, "clicks × click to LPV"],
  ["clickToLpv", ["lpv", "clicks"], (v) => v.lpv / v.clicks, "LP views ÷ clicks"],
  ["atc", ["clicks", "clickToAtc"], (v) => v.clicks * v.clickToAtc, "clicks × click to ATC"],
  ["atc", ["ic", "atcToIc"], (v) => v.ic / v.atcToIc, "checkouts ÷ ATC to checkout"],
  ["clickToAtc", ["atc", "clicks"], (v) => v.atc / v.clicks, "add to cart ÷ clicks"],
  ["ic", ["atc", "atcToIc"], (v) => v.atc * v.atcToIc, "add to cart × ATC to checkout"],
  ["ic", ["purchases", "icToPur"], (v) => v.purchases / v.icToPur, "purchases ÷ checkout to purchase"],
  ["atcToIc", ["ic", "atc"], (v) => v.ic / v.atc, "checkouts ÷ add to cart"],
  ["icToPur", ["purchases", "ic"], (v) => v.purchases / v.ic, "purchases ÷ checkouts"],
  ["purchases", ["ic", "icToPur"], (v) => v.ic * v.icToPur, "checkouts × checkout to purchase"],
  ["purchases", ["revenue", "aov"], (v) => v.revenue / v.aov, "revenue ÷ AOV"],
  ["purchases", ["cost", "cpp"], (v) => v.cost / v.cpp, "planned cost ÷ CPP"],
  ["purchases", ["clicks", "cvr"], (v) => v.clicks * v.cvr, "clicks × CVR"],
  ["revenue", ["purchases", "aov"], (v) => v.purchases * v.aov, "purchases × AOV"],
  ["revenue", ["cost", "roas"], (v) => v.cost * v.roas, "planned cost × ROAS"],
  ["aov", ["revenue", "purchases"], (v) => v.revenue / v.purchases, "revenue ÷ purchases"],
  ["roas", ["revenue", "cost"], (v) => v.revenue / v.cost, "revenue ÷ planned cost"],
  ["cpp", ["cost", "purchases"], (v) => v.cost / v.purchases, "planned cost ÷ purchases"],
  ["cvr", ["purchases", "clicks"], (v) => v.purchases / v.clicks, "purchases ÷ clicks"],
];
const usable = (x) => typeof x === "number" && Number.isFinite(x);
const tryRule = ([, needs, f], values) => {
  if (!needs.every((k) => usable(values[k]))) return null;
  const out = f(values);
  return usable(out) ? out : null;
};

/**
 * One plan line as fields: for every column its value and status.
 *   read       the sheet has it
 *   calculated the sheet has no value (or a text we could not read) but it follows from other columns: `how` says from which
 *   missing    cannot be worked out: the person types it
 * `warnings` lists values the sheet states that disagree with what its other columns give (more than 3% apart).
 */
export function interpretLine(line) {
  const values = {}; const fields = {}; const notes = [];
  for (const m of METRICS) {
    const raw = line.raw?.[m.key];
    if (!raw) continue;
    const p = parseValue(raw.raw, m.kind);
    if (!p) { notes.push(`${m.label}: "${String(raw.raw).slice(0, 30)}" in ${raw.cell} is not a number I can read.`); continue; }
    values[m.key] = p.value;
    fields[m.key] = { key: m.key, status: raw.cell === "entered" ? "entered" : "read", source: raw.cell === "entered" ? "" : raw.cell, how: p.note || "" };
  }
  const readOnly = { ...values };
  for (let pass = 0; pass < 12; pass++) {
    let changed = false;
    for (const m of METRICS) {
      if (usable(values[m.key])) continue;
      const rule = RULES.find((r) => r[0] === m.key && tryRule(r, values) != null);
      if (!rule) continue;
      values[m.key] = tryRule(rule, values);
      fields[m.key] = { key: m.key, status: "calculated", how: rule[3], source: "" };
      changed = true;
    }
    if (!changed) break;
  }
  const warnings = [];
  for (const m of METRICS) {
    if (!["read", "entered"].includes(fields[m.key]?.status)) continue;
    const rule = RULES.find((r) => r[0] === m.key && tryRule(r, readOnly) != null);
    if (!rule) continue;
    const calc = tryRule(rule, readOnly);
    const read = readOnly[m.key];
    if (Math.abs(read - calc) / Math.max(Math.abs(calc), 1e-9) > 0.03) { fields[m.key].check = { calc, how: rule[3] }; warnings.push(`${m.label} is ${read} in the sheet, but ${rule[3]} gives ${calc}.`); }
  }
  const out = METRICS.map((m) => ({ ...(fields[m.key] || { key: m.key, status: "missing", how: "", source: "" }), label: m.label, kind: m.kind, input: !!m.input, value: usable(values[m.key]) ? values[m.key] : null }));
  return { fields: out, warnings: [...notes, ...warnings], missing: out.filter((f) => f.status === "missing").map((f) => f.key) };
}

/** The whole upload: sheets -> { sheetName, ..., lines: [{ row, labels, fields, warnings, missing }] } | { error } */
export function interpretWorkbook(sheets) {
  const picked = pickPlanSheet(sheets);
  if (picked.error) return { error: picked.error };
  const plan = extractMetaPlan(picked.sheet.rows);
  if (plan.error) return { error: plan.error, sheetName: picked.sheet.name };
  const lines = plan.lines.map((l) => ({ row: l.row, labels: l.labels, raw: l.raw, ...interpretLine(l) }));
  return { sheetName: picked.sheet.name, note: picked.note || (picked.others ? `This file has ${picked.others + 1} sheets that sound like a media plan; "${picked.sheet.name}" was read.` : ""), title: plan.title, headerRow: plan.headerRow, lines, unknownHeaders: plan.unknownHeaders, warnings: plan.warnings };
}

/** The line again with the person's typed values in: { key: number } over what the sheet had. Whatever they did not type is read or calculated as before. */
export function reinterpretLine(line, entered) {
  const raw = { ...(line.raw || {}) };
  for (const [key, v] of Object.entries(entered || {})) if (typeof v === "number" && Number.isFinite(v)) raw[key] = { raw: v, cell: "entered" };
  return { ...line, raw, ...interpretLine({ raw }) };
}
