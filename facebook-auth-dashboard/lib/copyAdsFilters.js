// Post-query metric-threshold filtering for the Copy Ads source-ads picker —
// ported from pages/explore.js's own "Filter results" feature (not exported
// there, so duplicated rather than cross-imported, matching this app's
// established "small dedicated logic per domain" convention — see
// pages/explore.js's own MetricSelect doc comment for precedent). Trimmed to
// value-only comparisons: Explore's version also supports a "% change"
// basis, which only has data once a view is comparing to a previous period —
// Copy Ads has no comparison feature at all, so that basis doesn't apply.
export const METRIC_FILTER_OPERATORS = [
  { value: "gte", label: "≥" },
  { value: "lte", label: "≤" },
  { value: "gt", label: ">" },
  { value: "lt", label: "<" },
  { value: "eq", label: "=" },
  { value: "neq", label: "≠" },
];

export function compareMetricValue(rowValue, operator, threshold) {
  if (typeof rowValue !== "number" || isNaN(rowValue) || typeof threshold !== "number" || isNaN(threshold)) return false;
  switch (operator) {
    case "gte":
      return rowValue >= threshold;
    case "lte":
      return rowValue <= threshold;
    case "gt":
      return rowValue > threshold;
    case "lt":
      return rowValue < threshold;
    case "eq":
      return rowValue === threshold;
    case "neq":
      return rowValue !== threshold;
    default:
      return true;
  }
}

// `availableMetricKeys` guards against a condition left over from before the
// user removed that metric from the picker's column selection — same
// reasoning as Explore's own version: without this, a stale condition's
// `row[key]` would be `undefined` on every row, which compareMetricValue
// correctly treats as "doesn't match," silently hiding every row instead of
// just no-op'ing the dangling condition. A condition whose value was cleared
// mid-edit (the number input momentarily blank) is guarded the same way.
//
// `getValue` defaults to the Ad level's own shape (metrics flattened
// directly onto each row, e.g. `row.spend`). The Ad Set/Campaign-level
// pickers instead nest their performance numbers under `row.performance`
// (see pages/api/fb/adsets-list.js/campaigns-list.js) — those callers pass
// `(row, key) => row.performance?.[key]` instead, reusing this exact same
// filtering logic rather than a second copy of it.
export function applyResultFilters(rows, conditions, availableMetricKeys, getValue = (row, key) => row[key]) {
  if (!rows) return rows;
  const active = (conditions || []).filter(
    (c) => availableMetricKeys.includes(c.metricKey) && typeof c.value === "number" && !isNaN(c.value)
  );
  if (active.length === 0) return rows;
  return rows.filter((row) => active.every((c) => compareMetricValue(getValue(row, c.metricKey), c.operator, c.value)));
}

// Ad type chips for the Ad level's picker (each ad carries `adTypes`, see adTypeTags in lib/adCopy.js). Picking several shows ads that are any of them.
export const AD_TYPE_OPTIONS = [
  { value: "static", label: "Static" },
  { value: "video", label: "Video" },
  { value: "carousel", label: "Carousel" },
  { value: "catalog", label: "Catalog" },
  { value: "partnership", label: "Partnership" },
  { value: "existing_post", label: "Existing post" },
  { value: "dynamic", label: "Dynamic creative" },
];

export function applyAdTypeFilter(rows, selected) {
  if (!rows || !selected || selected.length === 0) return rows;
  return rows.filter((row) => (row.adTypes || []).some((t) => selected.includes(t)));
}

// ── Conversion event (what an ad set is optimised for) for the Ad level's picker ──
// Each ad carries `conversionEvent: { key, label }`, worked out from its ad set's optimization_goal and promoted_object (see conversionEventOf).
const EVENT_LABEL = {
  PURCHASE: "Purchases", ADD_TO_CART: "Add to cart", INITIATED_CHECKOUT: "Initiate checkout", LEAD: "Leads", COMPLETE_REGISTRATION: "Registrations", ADD_PAYMENT_INFO: "Add payment info",
  VIEW_CONTENT: "View content", SEARCH: "Search", ADD_TO_WISHLIST: "Add to wishlist", SUBSCRIBE: "Subscribe", START_TRIAL: "Start trial", SUBMIT_APPLICATION: "Submit application",
  CONTACT: "Contact", SCHEDULE: "Schedule", OTHER: "Other event", CONTENT_VIEW: "View content", FIND_LOCATION: "Find location", DONATE: "Donate",
};
const GOAL_LABEL = {
  LANDING_PAGE_VIEWS: "Landing page views", LINK_CLICKS: "Link clicks", IMPRESSIONS: "Impressions", REACH: "Reach", THRUPLAY: "ThruPlay", POST_ENGAGEMENT: "Post engagement",
  PAGE_LIKES: "Page likes", LEAD_GENERATION: "Lead forms", QUALITY_LEAD: "Quality leads", CONVERSATIONS: "Conversations", APP_INSTALLS: "App installs", VIDEO_VIEWS: "Video views",
  AD_RECALL_LIFT: "Ad recall lift", ENGAGED_USERS: "Engaged users", VISIT_INSTAGRAM_PROFILE: "Instagram profile visits", QUALITY_CALL: "Quality calls", PROFILE_VISIT: "Profile visits",
  OFFSITE_CONVERSIONS: "Conversions", VALUE: "Value", NONE: "No goal",
};
const words = (code) => String(code || "").toLowerCase().replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
const eventLabel = (code) => EVENT_LABEL[code] || words(code);

/** The ad set's optimisation target as { key, label }: "Purchases", "Purchase value" (value optimisation), another event ("Add to cart"), "Custom conversion", or its non-conversion goal ("Landing page views"). */
export function conversionEventOf(adset) {
  if (!adset || !adset.optimization_goal) return { key: "unknown", label: "Not available" };
  const goal = adset.optimization_goal, po = adset.promoted_object || {}, type = po.custom_event_type || "";
  // "Other" is Meta's name for a custom pixel event: show the event's own name when the ad set carries it
  const named = (t) => (t === "OTHER" && po.custom_event_str ? { key: `event:OTHER:${po.custom_event_str}`, label: po.custom_event_str } : null);
  if (goal === "VALUE") { const n = named(type); return n ? { key: `value:${n.key}`, label: `${n.label} value` } : type ? { key: `value:${type}`, label: `${type === "PURCHASE" ? "Purchase" : eventLabel(type)} value` } : { key: "value", label: "Value" }; }
  if (goal === "OFFSITE_CONVERSIONS") {
    if (po.custom_conversion_id) return { key: `custom:${po.custom_conversion_id}`, label: `Custom conversion ${po.custom_conversion_id}` };
    return named(type) || (type ? { key: `event:${type}`, label: eventLabel(type) } : { key: "goal:OFFSITE_CONVERSIONS", label: "Conversions" });
  }
  return { key: `goal:${goal}`, label: GOAL_LABEL[goal] || words(goal) };
}

/** Keeps the ads whose conversion event is one of the selected keys (nothing selected = all). */
export function applyConversionFilter(rows, selected) {
  if (!rows || !selected || selected.length === 0) return rows;
  return rows.filter((row) => selected.includes(row.conversionEvent?.key));
}

/** The distinct conversion events among rows, with how many ads each: [{ key, label, count }], most ads first. */
export function conversionOptions(rows) {
  const m = new Map();
  for (const r of rows || []) { const e = r.conversionEvent; if (!e) continue; const x = m.get(e.key) || { key: e.key, label: e.label, count: 0 }; x.count += 1; m.set(e.key, x); }
  return [...m.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

// ── Call to action (Shop now, Learn more, Notify me, ...) ──
const CTA_LABEL = { NO_BUTTON: "No button" };
const ctaWords = (code) => CTA_LABEL[code] || String(code || "").toLowerCase().replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** The call-to-action buttons an ad has, as [{ key, label }]: the creative's own button (single image / video / carousel / template), its Advantage+ list of buttons, or the button of the post it uses. An ad with none gets "No button". */
export function ctaTypesOf(ad) {
  const c = ad?.creative || {}, o = c.object_story_spec || {};
  const codes = [o.link_data?.call_to_action?.type, o.video_data?.call_to_action?.type, o.template_data?.call_to_action?.type, ...(c.asset_feed_spec?.call_to_action_types || []), c.call_to_action_type].filter(Boolean);
  const unique = [...new Set(codes)];
  return (unique.length ? unique : ["NO_BUTTON"]).map((code) => ({ key: code, label: ctaWords(code) }));
}

/** Keeps the ads that have any of the selected buttons (nothing selected = all). */
export function applyCtaFilter(rows, selected) {
  if (!rows || !selected || selected.length === 0) return rows;
  return rows.filter((row) => (row.ctas || []).some((t) => selected.includes(t.key)));
}

/** The distinct buttons among rows with how many ads have each: [{ key, label, count }], most ads first. */
export function ctaOptions(rows) {
  const m = new Map();
  for (const r of rows || []) for (const t of r.ctas || []) { const x = m.get(t.key) || { key: t.key, label: t.label, count: 0 }; x.count += 1; m.set(t.key, x); }
  return [...m.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

// ── Custom Views: the same three filters on rows that carry `_facets` ({ adTypes, ctas, conversionEvent }), read in the background (pages/api/fb/entity-facets.js) ──
/** Which of the three each level can filter by: ads have all, ad sets only what they are optimised for. */
export const FACET_FILTERS_BY_LEVEL = { ad: ["adTypes", "conversions", "ctas"], adset: ["conversions"] };

/** rf = { adTypes: [], conversions: [], ctas: [] } (keys picked). A row whose details are not read yet does not match a picked filter. */
export function applyFacetFilters(rows, rf, level) {
  if (!rows) return rows;
  const allowed = FACET_FILTERS_BY_LEVEL[level] || [];
  let out = rows;
  if (allowed.includes("adTypes") && rf?.adTypes?.length) out = out.filter((r) => (r._facets?.adTypes || []).some((t) => rf.adTypes.includes(t)));
  if (allowed.includes("conversions") && rf?.conversions?.length) out = out.filter((r) => rf.conversions.includes(r._facets?.conversionEvent?.key));
  if (allowed.includes("ctas") && rf?.ctas?.length) out = out.filter((r) => (r._facets?.ctas || []).some((t) => rf.ctas.includes(t.key)));
  return out;
}
