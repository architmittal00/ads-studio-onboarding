// Meta's "Detailed targeting" is more than interests: behaviors (e.g. "Engaged shoppers"), demographics (life events, parents,
// household income, job titles, employers, industries, fields of study), and more, all found with one search. How each
// kind goes into an ad set's `targeting` was tested with Meta's validate-only mode:
//  - the "object" kinds go in `flexible_spec` as { id, name } lists, several kinds in one group (reach people matching ANY);
//  - relationship status and education level are plain numbers at the top level of `targeting`.

/** Kinds that go into flexible_spec as { id, name } objects. */
export const OBJECT_CLASSES = [
  "interests", "behaviors", "life_events", "family_statuses", "income", "user_adclusters",
  "industries", "work_employers", "work_positions", "education_majors", "education_schools",
];
/** Kinds that go into targeting as plain numbers (they narrow the audience: people must match). */
export const INT_CLASSES = ["relationship_statuses", "education_statuses"];
export const SUPPORTED_CLASSES = [...OBJECT_CLASSES, ...INT_CLASSES];

const LABELS = {
  interests: "Interest", behaviors: "Behavior", life_events: "Life event", family_statuses: "Parents / family",
  income: "Household income", user_adclusters: "Demographic", industries: "Industry", work_employers: "Employer",
  work_positions: "Job title", education_majors: "Field of study", education_schools: "School",
  relationship_statuses: "Relationship status", education_statuses: "Education level",
};
export const classLabel = (type) => LABELS[type || "interests"] || String(type).replace(/_/g, " ");

// What Meta's numbers mean, for reading an existing ad set back (searches give the names).
const INT_NAMES = {
  relationship_statuses: { 1: "Single", 2: "In a relationship", 3: "Married", 4: "Engaged", 6: "Unspecified", 7: "In a civil union", 8: "In a domestic partnership", 9: "In an open relationship", 10: "It's complicated", 11: "Separated", 12: "Divorced", 13: "Widowed" },
  education_statuses: { 1: "High school", 2: "Undergrad", 3: "Alum", 4: "High school graduate", 5: "Some college", 6: "Associate degree", 7: "In grad school", 8: "Some grad school", 9: "Master's degree", 10: "Professional degree", 11: "Doctorate degree", 12: "Unspecified", 13: "Some high school" },
};

/** A stable key for a picked item (the same id can exist under two kinds). */
export const itemKey = (i) => `${i.type || "interests"}:${i.id}`;

/**
 * Writes picked items ({ id, name, type? }, type defaulting to interests) into a targeting spec.
 * `mergeInto` adds to what the spec already has (a saved audience) instead of replacing it.
 */
export function applyDetailedTargeting(targeting, items, { mergeInto = false } = {}) {
  const group = {};
  const ints = {};
  for (const i of items || []) {
    const type = i.type || "interests";
    if (INT_CLASSES.includes(type)) (ints[type] ||= []).push(Number(i.id));
    else if (OBJECT_CLASSES.includes(type)) (group[type] ||= []).push({ id: String(i.id), name: i.name });
  }
  const uniq = (list) => list.filter((x, k) => list.findIndex((y) => String(y.id) === String(x.id)) === k);
  if (Object.keys(group).length) {
    if (mergeInto) {
      const groups = Array.isArray(targeting.flexible_spec) && targeting.flexible_spec.length ? targeting.flexible_spec.map((g) => ({ ...g })) : [{}];
      for (const [type, list] of Object.entries(group)) groups[0][type] = uniq([...(groups[0][type] || []), ...list]);
      targeting.flexible_spec = groups;
    } else {
      targeting.flexible_spec = [group];
    }
  }
  for (const [type, ids] of Object.entries(ints)) targeting[type] = [...new Set([...(mergeInto ? targeting[type] || [] : []), ...ids])];
  return targeting;
}

/** The picked items an existing targeting spec holds (every kind we handle). `allGroups`: look in every flexible_spec group, not just the first. */
export function readDetailedTargeting(targeting, { allGroups = false } = {}) {
  const out = [];
  const groups = Array.isArray(targeting?.flexible_spec) ? (allGroups ? targeting.flexible_spec : targeting.flexible_spec.slice(0, 1)) : [];
  for (const g of groups) {
    for (const [type, list] of Object.entries(g || {})) {
      if (!OBJECT_CLASSES.includes(type) || !Array.isArray(list)) continue;
      for (const x of list) if (x?.id && !out.some((o) => o.type === type && o.id === String(x.id))) out.push({ id: String(x.id), name: x.name || String(x.id), type });
    }
  }
  for (const type of INT_CLASSES) for (const n of targeting?.[type] || []) out.push({ id: String(n), name: INT_NAMES[type]?.[n] || `${classLabel(type)} ${n}`, type });
  return out;
}

/** Replaces every kind we handle in a targeting spec with the given items; everything else in the spec stays. */
export function replaceDetailedTargeting(targeting, items) {
  const spec = (Array.isArray(targeting.flexible_spec) ? targeting.flexible_spec : [])
    .map((g) => Object.fromEntries(Object.entries(g || {}).filter(([k]) => !OBJECT_CLASSES.includes(k))))
    .filter((g) => Object.keys(g).length);
  const fresh = applyDetailedTargeting({}, items);
  if (fresh.flexible_spec) spec.unshift(fresh.flexible_spec[0]);
  if (spec.length) targeting.flexible_spec = spec;
  else delete targeting.flexible_spec;
  for (const type of INT_CLASSES) {
    if (fresh[type]?.length) targeting[type] = fresh[type];
    else delete targeting[type];
  }
  return targeting;
}
