import { activeFilters } from "./estimate";

// Turns what a person picked in the Audience Builder into the `conditions` text the audience pipeline takes. Only values that exist in the
// manifest can get in (category names and filter values are checked against it): nothing a person types ever becomes part of the condition.
//   categories : [{ lvl: "l1" | "l2" | "l3", cat: "<name>" }]   any of these
//   gender / high_value_shopper / prepaid_affinity / frequent_shoppers / rto_risk : ["<value>", ...]   any of these; filters together are AND
// -> { conditions, problems: [...], warnings: [...] }

const ORDER = ["high_value_shopper", "prepaid_affinity", "rto_risk", "frequent_shoppers", "gender"];
const STRING_FILTERS = new Set(["rto_risk", "gender"]); // written in quotes: rto_risk = 'low', gender = '1'; the yes/no filters are numbers: high_value_shopper = 1
const SAFE = /^[a-z0-9_&\/\-(),.+ ]+$/i; // the names in the table: letters, digits and _ & / - ( ) , . +; never a quote

export function buildConditions(selection, manifest) {
  const problems = [];
  const warnings = [];
  const parts = [];

  const known = new Map((manifest?.sketches || []).filter((s) => s.kind === "category").map((s) => [`${s.lvl}/${s.cat}`, s]));
  const cats = [...new Map((selection?.categories || []).map((c) => [`${c?.lvl}/${c?.cat}`, c])).values()];
  const catTerms = [];
  for (const c of cats) {
    if (!known.has(`${c?.lvl}/${c?.cat}`)) { problems.push(`"${String(c?.cat).slice(0, 60)}" is not a category in the audience data.`); continue; }
    if (!SAFE.test(c.cat)) { problems.push(`The category "${c.cat}" has a character that cannot be used in a condition.`); continue; }
    catTerms.push(`l1rfm.value:${c.lvl}_cat='${c.cat}'`);
  }
  if (catTerms.length) parts.push(catTerms.length === 1 ? catTerms[0] : `(${catTerms.join(" or ")})`);

  const active = activeFilters(selection, manifest);
  for (const f of ORDER) {
    const values = active[f];
    if (!values) continue;
    const terms = values.map((v) => {
      if (f === "gender" && v === "0") { warnings.push("Gender 'undefined' is sent as an empty-gender condition; check the first audience made this way."); return "(gender IS NULL or gender = '')"; }
      return STRING_FILTERS.has(f) ? `${f} = '${v}'` : `${f} = ${Number(v)}`;
    });
    parts.push(terms.length === 1 ? terms[0] : `(${terms.join(" or ")})`);
  }

  if (!parts.length && !problems.length) problems.push("Choose at least one filter or category: with none, the audience would be everyone.");
  return { conditions: parts.join(" AND "), problems, warnings };
}

/** "SR - <account name> - <audience name>": the pipeline's naming. Control characters are dropped; the length is limited. */
export function audienceFullName(accountName, audienceName) {
  const clean = (s) => String(s || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return `SR - ${clean(accountName)} - ${clean(audienceName)}`.slice(0, 120);
}

/** "Audience - 15 December 2026" (the date in India, where the team works). */
export function audienceDescription(now = new Date()) {
  const d = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" }).format(now);
  return `Audience - ${d}`;
}

/** The exact request body for the pipeline (access_token filled in by the server, never shown). */
export function pipelineBody({ conditions, accessToken, audienceName, accountId, description }) {
  return {
    column_list: ["ENC_PHONE", "CUSTOMER_EMAIL_NON_MD5"],
    conditions,
    access_token: accessToken,
    audience_name: audienceName,
    ad_account_id: Number(String(accountId).replace(/^act_/, "")),
    description,
  };
}
