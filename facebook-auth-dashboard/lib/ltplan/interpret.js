import { METRICS, REACH_METRICS, LABELS, classifyHeader, parseValue, funnelTag, metricsFor, OBJECTIVE_LABEL } from "./metrics";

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

/** Whether a row is a column-heading row: several known metric names, one of them the cost. -> [{ c, hit, raw }] | null */
function headingCells(row) {
  const found = (row || []).map((v, c) => ({ c, hit: classifyHeader(v), raw: v })).filter((x) => x.hit);
  return found.filter((x) => x.hit.type === "metric").length >= 3 && found.some((x) => x.hit.key === "cost") ? found : null;
}
/** TOF / MOF written anywhere in a row (any column, even one with no heading). -> "tof" | "mof" | null */
const tagInRow = (row) => { for (const v of row || []) { const t = typeof v === "string" ? funnelTag(v) : null; if (t) return t; } return null; };

/**
 * The Meta plan blocks of a media plan sheet: every block of lines under a column-heading row (a sheet may hold a Conversion block, a TOF / MOF block, and Google
 * blocks that are skipped). Each line says its kind: "tof" / "mof" when those letters stand in any cell of its row (or in a label row just above it), else "conversion".
 */
export function extractMetaPlan(rows) {
  const warnings = [];
  const R = rows || [];
  // the first title that says "Meta ... plan": blocks before it do not count (as before, when a sheet holds several blocks)
  let firstMeta = -1;
  for (let r = 0; r < R.length && firstMeta < 0; r++) for (const v of R[r] || []) if (/meta/i.test(text(v)) && /plan/i.test(text(v))) { firstMeta = r; break; }
  const titleSeen = firstMeta >= 0;
  const lines = []; let sheetTotal = null; let firstTitle = null; let firstHeader = -1; const unknownHeaders = []; let googleOnly = false; let noHeadings = true;
  let section = titleSeen ? null : "meta"; // "meta" | "google" | null (before the first title)
  const titleOf = (row) => { for (const v of row || []) { const t = text(v); if (/plan/i.test(t) && /(meta|google)/i.test(t) && !classifyHeader(t)) return t; } return null; };
  let r = titleSeen ? firstMeta : 0;
  while (r < R.length) {
    const title = titleOf(R[r]);
    if (title) { section = /meta/i.test(title) ? "meta" : "google"; if (section === "meta" && !firstTitle) firstTitle = title; }
    const found = headingCells(R[r]);
    if (!found) { r++; continue; }
    noHeadings = false;
    const headerTexts = (R[r] || []).map((v) => text(v).toLowerCase());
    // a Google plan has "Placement" / "Buy Type" headings: that is not the Meta plan
    if (section === "google" || (!titleSeen && (headerTexts.includes("placement") || headerTexts.includes("buy type")))) { googleOnly = true; r++; continue; }
    if (firstHeader < 0) firstHeader = r;
    const seen = new Set(); const metricCols = {}; const labelCols = {};
    for (const x of found) {
      const key = `${x.hit.type}:${x.hit.key}`;
      if (seen.has(key)) { if (x.hit.type === "metric") warnings.push(`The column "${text(x.raw)}" (${colName(x.c)}) repeats ${x.hit.key}; the first one is used.`); continue; }
      seen.add(key);
      (x.hit.type === "metric" ? metricCols : labelCols)[x.hit.key] = x.c;
    }
    for (const [c, v] of (R[r] || []).entries()) if (text(v) && !classifyHeader(v) && !unknownHeaders.includes(`${text(v)} (${colName(c)})`)) unknownHeaders.push(`${text(v)} (${colName(c)})`);
    const blockLines = []; let sectionTag = null;
    let q = r + 1;
    for (; q < R.length; q++) {
      const row = R[q] || [];
      if (!row.some((v) => v != null && text(v) !== "")) { if (blockLines.length || sheetTotal) break; continue; }
      if (titleOf(row) || headingCells(row)) break; // the next block begins
      const first = text(row.find((v) => v != null && text(v) !== ""));
      if (/media\s*plan|google/i.test(first) && !Object.values(metricCols).some((c) => typeof row[c] === "number")) break; // the next block's title
      const tag = tagInRow(row);
      const raw = {};
      for (const [key, c] of Object.entries(metricCols)) if (row[c] != null && text(row[c]) !== "") raw[key] = { raw: row[c], cell: `${colName(c)}${q + 1}` };
      if (!Object.keys(raw).length) { if (tag) sectionTag = tag; continue; } // a label row such as "TOF": the lines under it are TOF
      const labels = {};
      for (const l of LABELS) if (labelCols[l.key] != null && text(row[labelCols[l.key]])) labels[l.key] = text(row[labelCols[l.key]]);
      if (/^total/i.test(first) || (!Object.keys(labels).length && !tag)) { sheetTotal = { row: q + 1, raw }; if (blockLines.length) break; continue; }
      // a leftover row (a few ratios, no cost, no impressions or clicks) is not a plan line
      // (a template row often holds formulas that show 0 for clicks and the like, so only a number above zero counts)
      const positive = (k) => { const p = raw[k] ? parseValue(raw[k].raw, "count") : null; return !!p && p.value > 0; };
      if (!positive("cost") && !positive("impressions") && !positive("clicks")) { warnings.push(`Sheet row ${q + 1} (${[labels.objective, labels.targeting].filter(Boolean).join(", ") || kind}) has no planned cost, impressions or clicks, so it was skipped as an empty row.`); continue; }
      const kind = tag || sectionTag || "conversion";
      if (kind !== "conversion") labels.objective = OBJECTIVE_LABEL[kind];
      else if (!labels.objective) labels.objective = OBJECTIVE_LABEL.conversion;
      blockLines.push({ row: q + 1, kind, labels, raw });
    }
    lines.push(...blockLines);
    r = Math.max(q, r + 1);
  }
  if (noHeadings || (!lines.length && googleOnly && firstHeader < 0)) {
    if (googleOnly) return { error: "The only plan I found in this sheet looks like the Google media plan (it has Placement / Buy Type columns). Only the Meta plan is supported for now.", warnings };
    return { error: titleSeen ? `I found "${text(R[firstMeta].find((v) => /meta/i.test(text(v)) && /plan/i.test(text(v))))}" but not its column headings (Planned Cost, Impressions, Clicks, CTR…).` : "I could not find the media plan's column headings (Planned Cost, Impressions, Clicks, CTR…) in this sheet.", warnings };
  }
  if (!lines.length) return { error: "The plan's column headings were found, but no plan line under them.", warnings };
  return { title: firstTitle, headerRow: firstHeader + 1, lines, sheetTotal, unknownHeaders, warnings };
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
const REACH_RULES = [
  ["impressions", ["cost", "cpm"], (v) => (v.cost / v.cpm) * 1000, "planned cost ÷ CPM × 1000"],
  ["impressions", ["clicks", "ctr"], (v) => v.clicks / v.ctr, "clicks ÷ CTR"],
  ["impressions", ["reach", "frequency"], (v) => v.reach * v.frequency, "reach × frequency"],
  ["clicks", ["impressions", "ctr"], (v) => v.impressions * v.ctr, "impressions × CTR"],
  ["clicks", ["cost", "cpc"], (v) => v.cost / v.cpc, "planned cost ÷ CPC"],
  ["clicks", ["lpv", "clickToLpv"], (v) => v.lpv / v.clickToLpv, "LP views ÷ click to LPV"],
  ["ctr", ["clicks", "impressions"], (v) => v.clicks / v.impressions, "clicks ÷ impressions"],
  ["cpc", ["cost", "clicks"], (v) => v.cost / v.clicks, "planned cost ÷ clicks"],
  ["cpm", ["cost", "impressions"], (v) => (v.cost / v.impressions) * 1000, "planned cost ÷ impressions × 1000"],
  ["lpv", ["clicks", "clickToLpv"], (v) => v.clicks * v.clickToLpv, "clicks × click to LPV"],
  ["clickToLpv", ["lpv", "clicks"], (v) => v.lpv / v.clicks, "LP views ÷ clicks"],
  ["reach", ["impressions", "frequency"], (v) => v.impressions / v.frequency, "impressions ÷ frequency"],
  ["frequency", ["impressions", "reach"], (v) => v.impressions / v.reach, "impressions ÷ reach"],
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
  const kind = line.kind === "tof" || line.kind === "mof" ? line.kind : "conversion";
  const LIST = metricsFor(kind); const RULE_SET = kind === "conversion" ? RULES : REACH_RULES;
  const values = {}; const fields = {}; const notes = [];
  for (const m of LIST) {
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
    for (const m of LIST) {
      if (usable(values[m.key])) continue;
      const rule = RULE_SET.find((r) => r[0] === m.key && tryRule(r, values) != null);
      if (!rule) continue;
      values[m.key] = tryRule(rule, values);
      fields[m.key] = { key: m.key, status: "calculated", how: rule[3], source: "" };
      changed = true;
    }
    if (!changed) break;
  }
  const warnings = [];
  for (const m of LIST) {
    if (!["read", "entered"].includes(fields[m.key]?.status)) continue;
    const rule = RULE_SET.find((r) => r[0] === m.key && tryRule(r, readOnly) != null);
    if (!rule) continue;
    const calc = tryRule(rule, readOnly);
    const read = readOnly[m.key];
    if (Math.abs(read - calc) / Math.max(Math.abs(calc), 1e-9) > 0.03) { fields[m.key].check = { calc, how: rule[3] }; warnings.push(`${m.label} is ${read} in the sheet, but ${rule[3]} gives ${calc}.`); }
  }
  const out = LIST.map((m) => {
    const f = fields[m.key] || { key: m.key, status: m.optional ? "optional" : "missing", how: "", source: "" };
    return { ...f, label: m.label, kind: m.kind, input: !!m.input, optional: !!m.optional, value: usable(values[m.key]) ? values[m.key] : null };
  });
  return { kind, fields: out, warnings: [...notes, ...warnings], missing: out.filter((f) => f.status === "missing").map((f) => f.key) };
}

/** The whole upload: sheets -> { sheetName, ..., lines: [{ row, labels, fields, warnings, missing }] } | { error } */
export function interpretWorkbook(sheets) {
  const picked = pickPlanSheet(sheets);
  if (picked.error) return { error: picked.error };
  const plan = extractMetaPlan(picked.sheet.rows);
  if (plan.error) return { error: plan.error, sheetName: picked.sheet.name };
  const lines = plan.lines.map((l) => ({ row: l.row, kind: l.kind, labels: l.labels, raw: l.raw, ...interpretLine(l) }));
  return { sheetName: picked.sheet.name, note: picked.note || (picked.others ? `This file has ${picked.others + 1} sheets that sound like a media plan; "${picked.sheet.name}" was read.` : ""), title: plan.title, headerRow: plan.headerRow, lines, unknownHeaders: plan.unknownHeaders, warnings: plan.warnings };
}

/** The line again with the person's typed values in: { key: number } over what the sheet had. Whatever they did not type is read or calculated as before. */
export function reinterpretLine(line, entered) {
  const raw = { ...(line.raw || {}) };
  for (const [key, v] of Object.entries(entered || {})) if (typeof v === "number" && Number.isFinite(v)) raw[key] = { raw: v, cell: "entered" };
  return { ...line, raw, ...interpretLine({ raw, kind: line.kind }) };
}
