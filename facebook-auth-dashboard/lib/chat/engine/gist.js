import { specFor } from "../skillspec";
import { fmt } from "../visuals";
import { FMT, LABEL } from "../metrics";
import { STAT_SPEC, familyOfLabel, metricsAsked } from "./guards";

// The "at a glance" layer: a verdict card (the answer's one line, one big number with its change, how sure we are, what was covered) and
// the few widgets that carry the story for this kind of question. Built in code from what the workflow actually found, so someone with
// ten seconds gets the gist from the widgets and reads the text below only for the why. Nothing here is written by the model except the
// headline sentence itself.
const day = (iso) => { const [, m, d] = String(iso).split("-"); return `${Number(d)} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m) - 1] || ""}`; };
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
const short = (s, n = 30) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));

// which widgets carry the story, per kind of question (first of each type, in the order the data arrived)
const PICKS = {
  entity_followup: ["table"],
  lifecycle: ["table", "table"],
  delivery_check: ["kpis", "trend", "movers", "table"],
  why_changed: ["waterfall", "trend", "movers"],
  account_health: ["scorecard", "kpis", "quadrant", "fatigue"],
  funnel_diagnosis: ["funnel", "table"],
  performance_lookup: ["bars", "table"],
  breakdown_analysis: ["cards", "heatmap", "bars"],
  segment_trend: ["trend", "cards"],
  what_if: ["whatif", "table"],
  site_audit: ["screenshots"],
  creative_review: ["creatives", "fatigue", "movers"],
  budget_advice: ["quadrant", "movers"],
  explore: ["heatmap", "creatives", "kpis", "trend", "movers", "bars", "table"],
};

// Supporting charts that are about OTHER metrics than the ones the question asks for are noise (a fatigue meter under a cart-to-purchase question).
const SUPPORTING = new Set(["fatigue", "creatives", "movers", "quadrant", "kpis"]);
/** The metrics a chart is about, read from its title, column and series labels with the same words that read a question. */
export function visualMetrics(v) {
  const text = [v.title, v.metric, ...(v.columns || []).map((c) => c.label), ...(v.series || []).map((x) => x.name)].filter(Boolean).join(" | ");
  return new Set(metricsAsked(text));
}
function relevant(v, asked) {
  if (!asked.length || !SUPPORTING.has(v.type) || v.must) return true;
  const have = visualMetrics(v);
  return !have.size || asked.some((k) => have.has(k));
}

export function pickVisuals(intent, visuals, asked = []) {
  const want = PICKS[intent] || specFor(intent)?.answer.widgets || ["kpis", "bars", "table"];
  const out = [];
  for (const type of want) {
    const found = visuals.filter((v) => v.type === type && !out.includes(v));
    if (!found.length) continue;
    // several trend charts are all the answer for a trend question; otherwise the first of each kind
    if (type === "trend" && (intent === "segment_trend" || intent === "explore")) out.push(...found.filter((v) => v.must).slice(0, 2), ...(found.some((v) => v.must) ? [] : [found[0]]));
    else out.push(found[0]);
  }
  for (const v of visuals) if ((v.type === "screenshots" || v.must) && !out.includes(v)) out.push(v);
  const kept = out.filter((v) => relevant(v, asked));
  if (kept.length) return kept.slice(0, 4);
  // every picked chart was about other metrics: show a chart that IS about the metric asked, if the answer has one
  const about = visuals.filter((v) => !SUPPORTING.has(v.type) && asked.some((k) => visualMetrics(v).has(k)));
  return (about.length ? about : out).slice(0, 4);
}

function statFor(intent, run, cur) {
  const res = (name) => run.results.filter((r) => r.name === name).map((r) => r.data);
  const one = (name) => res(name)[0];
  const small = [];
  let main = null;
  if (intent === "metric_trend") {
    const r = one("get_metric_trend");
    if (r) { const k = r.metric; main = { label: `${LABEL[k] || k}, last ${r.bucket}`, value: fmt(FMT[k] || "num", r.last.y, cur), delta: r.change_pct, good: STAT_SPEC[k]?.dir === -1 ? (r.change_pct == null ? null : r.change_pct < 0) : STAT_SPEC[k]?.dir === 1 ? (r.change_pct == null ? null : r.change_pct > 0) : null, sub: `from ${fmt(FMT[k] || "num", r.first.y, cur)} in the first ${r.bucket}` }; small.push({ label: `Best ${r.bucket}`, value: fmt(FMT[k] || "num", r.best.y, cur), delta: null, good: null }); }
  } else if (intent === "entity_metrics") {
    const r = one("get_entity_metrics");
    const m = (r?.metrics || []).find((x) => x.now !== null);
    const name = run.computed.entity?.name || "this item";
    if (m) {
      main = { label: short(`${name} ${LABEL[m.id] || m.label}`, 34), value: fmt(FMT[m.id] || "num", m.now, cur), delta: m.change_pct, good: STAT_SPEC[m.id]?.dir === -1 ? (m.change_pct == null ? null : m.change_pct < 0) : STAT_SPEC[m.id]?.dir === 1 ? (m.change_pct == null ? null : m.change_pct > 0) : null, sub: m.before != null ? `from ${fmt(FMT[m.id] || "num", m.before, cur)}` : "" };
      for (const x of (r.metrics || []).filter((y) => y !== m && y.now !== null).slice(0, 2)) small.push({ label: LABEL[x.id] || x.label, value: fmt(FMT[x.id] || "num", x.now, cur), delta: x.change_pct, good: null });
    }
  } else if (intent === "count_items") {
    const r = one("count_items");
    if (r) {
      const noun = { campaign: "campaigns", adset: "ad sets", ad: "ads" }[r.level] || "items";
      const n = r.mode === "delivered" ? r.delivered : r.active;
      main = { label: r.mode === "delivered" ? `${noun[0].toUpperCase()}${noun.slice(1)} that delivered` : `Active ${noun}`, value: fmt("num", n), delta: null, good: null, sub: r.mode === "delivered" ? (r.period.since === r.period.until ? r.period.since : `${r.period.since} to ${r.period.until}`) : `of ${fmt("num", r.total_in_account)} in the account` };
      if (r.mode === "delivered" && r.spend) small.push({ label: "Their spend", value: fmt("money", r.spend, cur), delta: null, good: null });
    }
  } else if (intent === "landing_pages") {
    const r = one("get_landing_pages");
    const top = r?.pages?.[0];
    if (top) {
      const by = r.order_by;
      main = { label: short(top.label || top.url.replace(/^https?:\/\//, ""), 34), value: by === "ads" ? `${top.ads} ads` : by === "purchases" ? fmt("num", top.purchases) : by === "roas" ? fmt("x", top.roas) : fmt("money", top.spend, cur), delta: null, good: null, sub: `${by === "ads" ? "most ads" : by === "purchases" ? "most purchases" : by === "roas" ? "best ROAS" : "most spend"}${top.share_of_traced_spend_pct != null ? `, ${top.share_of_traced_spend_pct}% of the traced spend` : ""}` };
      small.push({ label: "Pages found", value: String(r.pages.length), delta: null, good: null });
      if (r.coverage?.spend_traced_to_a_page_pct != null) small.push({ label: "Spend traced to a page", value: `${r.coverage.spend_traced_to_a_page_pct}%`, delta: null, good: null });
    }
  } else if (intent === "account_metrics") {
    const r = one("get_account_metrics");
    const have = (r?.metrics || []).filter((m) => m.now !== null);
    const good = (m) => (m.change_pct === null || m.change_pct === undefined ? null : STAT_SPEC[m.id]?.dir === -1 ? m.change_pct < 0 : STAT_SPEC[m.id]?.dir === 1 ? m.change_pct > 0 : null);
    if (have[0]) {
      const m = have[0];
      main = { label: LABEL[m.id] || m.label, value: fmt(FMT[m.id] || "num", m.now, cur), delta: m.change_pct, good: good(m), sub: m.before !== null && m.before !== undefined ? `from ${fmt(FMT[m.id] || "num", m.before, cur)}, whole account` : "whole account" };
      for (const x of have.slice(1, 3)) small.push({ label: LABEL[x.id] || x.label, value: fmt(FMT[x.id] || "num", x.now, cur), delta: x.change_pct, good: good(x) });
    }
  } else if (intent === "ranked_scope") {
    const r = one("rank_entities");
    const top = r?.ranked?.[0];
    if (top) {
      const k = r.metric;
      main = { label: short(top.name, 34), value: fmt(FMT[k] || "num", top.value, cur), delta: top.vs_baseline_pct, good: STAT_SPEC[k]?.dir === -1 ? top.vs_baseline_pct < 0 : STAT_SPEC[k]?.dir === 1 || k === "cart_to_purchase" ? top.vs_baseline_pct > 0 : null, sub: `${r.order === "asc" ? "lowest" : "highest"} ${LABEL[k] || k}${r.baseline !== null && r.baseline !== undefined ? `, whole scope ${fmt(FMT[k] || "num", r.baseline, cur)}` : ""}` };
      small.push({ label: "Ranked", value: `${r.ranked.length} of ${r.rows_in_scope}`, delta: null, good: null });
    }
  } else if (intent === "entity_decision") {
    const d = run.computed.decision;
    if (d?.now) {
      const k = (d.claims_checked?.[0]?.metric) || "frequency";
      const chg = d.claims_checked?.[0]?.change_pct ?? (d.before && d.before[k] ? Math.round(((d.now[k] - d.before[k]) / Math.abs(d.before[k])) * 1000) / 10 : null);
      const good = chg === null || chg === undefined ? null : (STAT_SPEC[k]?.dir === -1 ? chg < 0 : STAT_SPEC[k]?.dir === 1 ? chg > 0 : null);
      main = { label: LABEL[k] || k, value: fmt(FMT[k] || "num", d.now[k], cur), delta: chg, good, sub: d.before ? `from ${fmt(FMT[k] || "num", d.before[k], cur)}, this ${run.computed.entity?.level === "ad" ? "ad" : run.computed.entity?.level === "adset" ? "ad set" : "campaign"}` : "this item" };
      if (d.roas_vs_account_pct != null) small.push({ label: "ROAS vs account", value: `${d.roas_vs_account_pct}%`, delta: null, good: d.roas_vs_account_pct >= 100 });
    }
  } else if (intent === "entity_followup") {
    const t = run.computed.these || []; const g = run.computed.parent_groups || [];
    const noun = { adset: "ad sets", ad: "ads", campaign: "campaigns" }[run.computed.entity_level] || "items";
    const parentNoun = run.computed.entity_level === "ad" ? "ad sets" : "campaigns";
    if (t.length) main = run.computed.entity_level === "campaign" ? { label: `${noun} asked about`, value: String(t.length), delta: null, good: null, sub: "from the previous answer" } : { label: `${parentNoun[0].toUpperCase()}${parentNoun.slice(1)}`, value: String(g.length), delta: null, good: null, sub: `${t.length} ${noun} sit in ${g.length} ${g.length === 1 ? parentNoun.slice(0, -1) : parentNoun}` };
  } else if (intent === "lifecycle") {
    const l = run.computed.launched;
    if (l) main = { label: `${{ adset: "Ad sets", ad: "Ads", campaign: "Campaigns" }[l.level] || "Items"} launched`, value: String(l.count), delta: null, good: null, sub: l.newest ? `latest ${short(l.newest.name, 28)}, ${day(l.newest.date)}` : l.window };
  } else if (intent === "delivery_check") {
    const c = res("compare_periods").find((d) => d?.account_a);
    if (c) {
      const a = c.account_a; const pc = c.account_pct_change_a_vs_b || {};
      main = { label: "Frequency", value: fmt("num", a.frequency), delta: pc.frequency, good: pc.frequency === null || pc.frequency === undefined ? null : pc.frequency < 0, sub: `from ${fmt("num", c.account_b.frequency)}` };
      small.push({ label: "Impressions", value: fmt("num", a.impressions), delta: pc.impressions, good: null });
      small.push({ label: "CPM", value: fmt("money", a.cpm, cur), delta: pc.cpm, good: pc.cpm === null || pc.cpm === undefined ? null : pc.cpm < 0 });
    }
  } else if (intent === "why_changed" || intent === "account_health") {
    const c = one("compare_periods");
    if (c?.account_a && c?.account_b) {
      const d = c.account_pct_change_a_vs_b?.roas;
      main = { label: "ROAS", value: fmt("x", c.account_a.roas), delta: d, good: d === null || d === undefined ? null : d > 0, sub: `from ${fmt("x", c.account_b.roas)}` };
      const sd = c.account_pct_change_a_vs_b?.spend;
      small.push({ label: "Spend", value: fmt("money", c.account_a.spend, cur), delta: sd, good: null });
      const pc = c.account_pct_change_a_vs_b?.cost_per_purchase;
      small.push({ label: "Cost / purchase", value: fmt("money", c.account_a.cost_per_purchase, cur), delta: pc, good: pc === null || pc === undefined ? null : pc < 0 });
    }
    if (intent === "why_changed" && run.computed.top_driver) small.unshift({ label: "Biggest driver", value: { aov: "Order value", conv: "Conversion", ctr: "Click-through", reach: "Cost of reach" }[run.computed.top_driver.driver] || run.computed.top_driver.driver, delta: null, good: null });
  } else if (intent === "funnel_diagnosis") {
    const f = one("get_funnel");
    const leak = f?.leaks_ranked_worst_first?.[0];
    const cl = one("get_cart_leak");
    if (cl?.worst_overall?.[0]) { const w = cl.worst_overall[0]; main = { label: short(w.name, 34), value: `${w.rate_pct}%`, delta: null, good: false, sub: `of carts become purchases, account ${cl.account.cart_to_purchase_pct}% (${w.excess_abandoned} purchases missing)` }; }
    else if (leak) { main = { label: leak.stage, value: fmt("pct", leak.rate_pct), delta: null, good: leak.status === "healthy", sub: `target ${leak.benchmark}${leak.previous_rate_pct ? `, was ${fmt("pct", leak.previous_rate_pct)}` : ""}` }; }
  } else if (intent === "performance_lookup" && one("rank_entities")?.ranked?.length) {
    const r = one("rank_entities");
    const top = r.ranked[0]; const k = r.metric;
    // the whole-account figure is the yardstick; for a count (spend, purchases) there is none and the card just names the top item
    main = { label: short(top.name, 34), value: fmt(FMT[k] || "num", top.value, cur), delta: top.vs_baseline_pct, good: STAT_SPEC[k]?.dir === -1 ? top.vs_baseline_pct < 0 : STAT_SPEC[k]?.dir === 1 ? top.vs_baseline_pct > 0 : null, sub: `${r.order === "asc" ? "lowest" : "highest"} ${LABEL[k] || k}${r.baseline !== null && r.baseline !== undefined ? `, whole account ${fmt(FMT[k] || "num", r.baseline, cur)}` : ""}` };
    small.push({ label: "Ranked", value: `${r.ranked.length} of ${r.rows_in_scope}${r.list_is_capped_not_a_total ? "+" : ""}`, delta: null, good: null });
  } else if (intent === "performance_lookup") {
    const r = one("get_performance");
    const row = (run.computed.lowest || r?.rows || [])[0];
    const k = run.slots.metric || "spend";
    if (row) main = { label: short(row.name, 34), value: fmt(FMT[k] || "num", row[k], cur), delta: null, good: null, sub: `${run.slots.order === "bottom" ? "lowest" : "highest"} ${LABEL[k] || k}` };
  } else if (intent === "breakdown_analysis") {
    const b = one("get_breakdown");
    const sm = b?.summary;
    if (sm) main = { label: "CTR", value: fmt("pct", sm.account_ctr_now_pct), delta: null, deltaText: `${sm.account_ctr_change_pp > 0 ? "+" : ""}${sm.account_ctr_change_pp}pp`, good: sm.account_ctr_change_pp > 0, sub: `from ${fmt("pct", sm.account_ctr_before_pct)}` };
    else if (b?.segments?.[0]) main = { label: short(b.segments[0].segment), value: fmt("pct", b.segments[0].ctr_pct), delta: null, good: null, sub: `${fmt("num", b.segments[0].share_of_impressions_pct)}% of impressions` };
  } else if (intent === "segment_trend") {
    const t = one("get_segment_trend");
    const seg = t?.segments?.[0];
    const k = (run.slots.metrics && run.slots.metrics[0]) || "roas";
    if (seg?.points?.length > 1) { const last = seg.points[seg.points.length - 1]; main = { label: `${short(seg.segment, 18)} ${LABEL[k] || k}`, value: fmt(FMT[k] || "num", last[k], cur), delta: seg.first_to_last_change_pct?.[k], good: seg.first_to_last_change_pct?.[k] === null || seg.first_to_last_change_pct?.[k] === undefined ? null : (k === "cpm" ? seg.first_to_last_change_pct[k] < 0 : seg.first_to_last_change_pct[k] > 0), sub: `from ${fmt(FMT[k] || "num", seg.points[0][k], cur)}` }; }
    for (const s of (t?.segments || []).slice(1, 3)) { if (s.points?.length > 1) { const last = s.points[s.points.length - 1]; small.push({ label: `${short(s.segment, 18)} ${LABEL[k] || k}`, value: fmt(FMT[k] || "num", last[k], cur), delta: s.first_to_last_change_pct?.[k], good: null }); } }
  } else if (intent === "what_if") {
    const sc = run.computed.scenario;
    if (sc) { const n = sc.if_target_roas_falls_25pct.net_revenue_change; main = { label: "Net revenue, target ROAS −25%", value: `${n >= 0 ? "+" : "−"}${fmt("money", Math.abs(n), cur)}`, delta: null, good: n >= 0, sub: `best case ${sc.if_target_keeps_current_roas.net_revenue_change >= 0 ? "+" : "−"}${fmt("money", Math.abs(sc.if_target_keeps_current_roas.net_revenue_change), cur)}` }; }
  } else if (intent === "site_audit") {
    const r = one("review_page_visually");
    const f = r?.findings || [];
    if (r) { const high = f.filter((x) => x.severity === "high").length; main = { label: "High-impact issues on the page", value: String(high), delta: null, good: high === 0, sub: f.length ? `${f.length} findings in all` : "visual review unavailable" }; }
  } else if (intent === "creative_review") {
    const n = (run.computed.fatigue_flags || []).length;
    main = { label: "Ads showing fatigue", value: String(n), delta: null, good: n === 0, sub: "two or more signals" };
  } else if (intent === "budget_advice") {
    const sc = (run.computed.scale_candidates || []).length; const cut = (run.computed.cut_candidates || []).length;
    main = { label: "Candidates to scale", value: String(sc), delta: null, good: null, sub: `${cut} to cut` };
  } else if (intent === "explore") {
    const q = one("query_insights");
    if (q?.mode === "series" && q.series?.[0]?.points?.length > 1) { const k = q.spec.metrics[0]; const s0 = q.series[0]; main = { label: `${short(s0.group, 18)} ${LABEL[k] || k}`, value: fmt(FMT[k] || "num", s0.points[s0.points.length - 1][k], cur), delta: s0.first_to_last_change_pct?.[k], good: null, sub: `from ${fmt(FMT[k] || "num", s0.points[0][k], cur)}` }; }
    else if (q?.rows?.[0]) { const k = q.spec.sort_by; main = { label: short(q.rows[0].name, 34), value: fmt(FMT[k] || "num", q.rows[0][k], cur), delta: null, good: null, sub: `top by ${LABEL[k] || k}` }; }
  }
  // The big number follows the metric the person asked about (asked about CPA: the card leads with cost per purchase, not ROAS).
  const c0 = res("compare_periods").find((d) => d?.account_a && d?.account_b);
  const asked = [...metricsAsked(run.question)];
  if (c0 && asked.length && (!main || !asked.includes(familyOfLabel(main.label) || ""))) {
    const k = asked.find((m) => STAT_SPEC[m] && Number.isFinite(Number(c0.account_a[m])));
    if (k) {
      const sp = STAT_SPEC[k]; const d = c0.account_pct_change_a_vs_b?.[k];
      if (main && familyOfLabel(main.label)) small.unshift({ label: main.label, value: main.value, delta: main.delta, good: main.good });
      main = { label: sp.label, value: fmt(sp.kind, c0.account_a[k], cur), delta: d, good: d === null || d === undefined || !sp.dir ? null : sp.dir > 0 ? d > 0 : d < 0, sub: `from ${fmt(sp.kind, c0.account_b[k], cur)}` };
    }
  }
  return { main, small: small.filter((x) => x.value !== undefined && x.value !== "–").slice(0, 2) };
}

export function buildGist({ intent, headline, run, visuals, account, currency }) {
  let stats = { main: null, small: [] };
  try { stats = statFor(intent, run, currency); } catch { /* the card still shows the headline */ }
  const gaps = run.gaps.length;
  const level = !run.items.length ? "low" : gaps >= 2 ? "low" : gaps === 1 ? "medium" : "high";
  const first = run.results.map((r) => r.data).find((d) => d?.period || d?.period_a);
  const per = first?.period || first?.period_a;
  const chips = [
    per?.since ? { icon: "calendar", text: `${day(per.since)}–${day(per.until)}` } : null,
    account ? { icon: "account", text: short(account, 28) } : null,
    run.items.length ? { icon: "check", text: `${run.items.length} source${run.items.length === 1 ? "" : "s"} checked` } : null,
    ...run.gaps.slice(0, 2).map((g) => ({ icon: "gap", text: /^Headline check:/.test(g) ? short(String(g).replace(/^Headline check:\s*/, ""), 90) : `Could not check: ${short(String(g).replace(/^[^:]*:\s*/, ""), 60)}` })),
  ].filter(Boolean);
  const items = pickVisuals(intent, visuals, metricsAsked(run.question));
  return { verdict: { headline, stat: stats.main, small: stats.small, confidence: { level, notes: run.gaps.slice(0, 3) }, chips }, items };
}
