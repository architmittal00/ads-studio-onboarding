// Reads an uploaded Google media plan (the layout of the MTD report's "Media Plan" sheet, but any sheet whose header row has "Ad Unit" and a cost column):
// every block of rows under such a header becomes plan lines. A block with video / reach columns is a video line, any other a sales line. Column order,
// blank rows between blocks and extra columns do not matter; rows without a cost above zero (template rows, Total) are skipped with a note.
import { parseValue } from "../ltplan/metrics";
import { SALES_METRICS, VIDEO_METRICS, LABELS, derive, kindForUnit, normaliseUnit, inputsOf, missingInputs } from "./metrics";

const norm = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const LABEL_ALIAS = new Map([["ad unit", "adUnit"], ["adunit", "adUnit"], ["placement", "placement"], ["platform", "platform"], ["targeting", "targeting"], ["category", "category"], ["buy type", "buyType"], ["buytype", "buyType"]]);
const alias = (list) => { const m = new Map(); for (const x of list) for (const a of [x.label, ...x.aliases]) m.set(norm(a), x.key); return m; };
const SALES_ALIAS = alias(SALES_METRICS), VIDEO_ALIAS = alias(VIDEO_METRICS);
const isVideoHead = (cells) => cells.some((c) => ["video views", "reach", "vtr", "cpv"].includes(norm(c)));
const THRESH = 0.03;

/** sheets: [{ name, rows }] from readSheets. -> { lines: [{ kind, row, sheet, labels, values, warnings }], notes: [text] } | { error } */
export function interpretGooglePlan(sheets) {
  const lines = [], notes = [];
  for (const sh of sheets || []) {
    const rows = sh.rows || [];
    for (let r = 0; r < rows.length; r++) {
      const cells = rows[r] || [];
      const unitCol = cells.findIndex((c) => ["ad unit", "adunit"].includes(norm(c)));
      if (unitCol < 0) continue;
      const video = isVideoHead(cells);
      const metricAlias = video ? VIDEO_ALIAS : SALES_ALIAS;
      const cols = [];   // { col, type, key }
      cells.forEach((c, i) => { const n = norm(c); if (LABEL_ALIAS.has(n)) cols.push({ col: i, type: "label", key: LABEL_ALIAS.get(n) }); else if (metricAlias.has(n) && !cols.some((x) => x.type === "metric" && x.key === metricAlias.get(n))) cols.push({ col: i, type: "metric", key: metricAlias.get(n) }); });
      if (!cols.some((x) => x.type === "metric" && x.key === "cost")) continue;
      // a "Planned | Delivered" sub-header row (the report layout) is not data
      let q = r + 1;
      for (; q < rows.length; q++) {
        const row = rows[q] || [];
        const first = String(row[unitCol] ?? "").trim();
        if (["ad unit", "adunit"].includes(norm(row[unitCol]))) break;   // the next block starts
        if (/^total/i.test(first)) break;
        if (row.every((c) => c === null || c === undefined || c === "")) { if (q > r + 1 && rows.slice(q, q + 3).every((x) => (x || []).every((c) => c === null || c === undefined || c === ""))) break; continue; }
        if (["planned", "delivered", "delievered"].includes(norm(row[cols.find((x) => x.type === "metric")?.col]))) continue;
        const raw = {}, labels = {};
        for (const c of cols) { const v = row[c.col]; if (c.type === "label") { if (v !== null && v !== undefined && String(v).trim()) labels[c.key] = String(v).trim(); } else raw[c.key] = v; }
        const parseIt = (key) => { const m = (video ? VIDEO_METRICS : SALES_METRICS).find((x) => x.key === key); const p = raw[key] !== undefined ? parseValue(raw[key], m?.kind) : null; return p ? p.value : null; };
        const cost = parseIt("cost");
        if (!(cost > 0)) { if (Object.keys(labels).length) notes.push(`Sheet row ${q + 1} (${labels.adUnit || labels.placement || "no name"}) has no planned cost, so it was skipped as an empty row.`); continue; }
        labels.adUnit = normaliseUnit(labels.adUnit);
        const kind = video || kindForUnit(labels.adUnit) === "video" ? "video" : "sales";
        const values = {}; const warnings = [];
        for (const m of inputsOf(kind)) { const v = parseIt(m.key); values[m.key] = v; }
        // check the sheet's own worked-out columns against ours
        const mine = derive(kind, values);
        for (const m of (kind === "video" ? VIDEO_METRICS : SALES_METRICS)) {
          if (m.input || !(m.key in raw)) continue;
          const theirs = parseIt(m.key), ours = mine[m.key];
          if (theirs != null && ours != null && ours !== 0 && Math.abs(theirs - ours) / Math.abs(ours) > THRESH) warnings.push(`${m.label} in the sheet is ${theirs.toLocaleString("en-IN", { maximumFractionDigits: 2 })}, but the typed numbers give ${ours.toLocaleString("en-IN", { maximumFractionDigits: 2 })}.`);
        }
        // when the sheet had the typed numbers only as results (e.g. clicks and impressions but no CPC / CTR), work them out
        if (kind === "sales") {
          const clicks = parseIt("clicks"), impressions = parseIt("impressions"), orders = parseIt("orders"), revenue = parseIt("revenue");
          if (values.cpc == null && clicks > 0) values.cpc = cost / clicks;
          if (values.ctr == null && impressions > 0 && clicks != null) values.ctr = clicks / impressions;
          if (values.roas == null && revenue != null) values.roas = revenue / cost;
          if (values.aov == null && orders > 0 && revenue != null) values.aov = revenue / orders;
        }
        const stillMissing = missingInputs(kind, values);
        lines.push({ kind, row: q + 1, sheet: sh.name, labels, values: { ...values, ...Object.fromEntries(Object.entries(derive(kind, values)).filter(([, v]) => v != null)) }, warnings, missing: stillMissing });
      }
      r = q - 1;
    }
  }
  if (!lines.length) return { error: "No Google plan lines were found. A Google plan needs a header row with \"Ad Unit\" and \"Total Cost\" and, below it, a row per ad unit (SERP, Dgen, Perfmax, Shopping, Video) with a cost.", notes };
  return { lines, notes };
}
