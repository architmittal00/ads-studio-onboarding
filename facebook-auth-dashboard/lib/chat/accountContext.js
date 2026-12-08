import { createHash } from "crypto";

// Shared business context for one ad account (website, category, target ROAS, offers, site changes…). It belongs to the ACCOUNT, not
// to a person, so every teammate who uses the account gets the same context and nobody has to repeat it. Business facts only.
export const FACT_KEYS = {
  website: { label: "Website", single: true, hint: "https://yourstore.com" },
  brand: { label: "Brand", single: true, hint: "Brand name" },
  category: { label: "What you sell", single: true, hint: "e.g. block-print apparel, quilted jackets" },
  market: { label: "Main market", single: true, hint: "e.g. India, metros, tier 2" },
  target_roas: { label: "Target ROAS", single: true, hint: "e.g. 3.0 (break-even 2.2)" },
  offer: { label: "Offers & pricing", single: false, hint: "e.g. Prepaid discount 7%, flat 150 off above 1899" },
  shipping: { label: "Shipping / COD", single: true, hint: "e.g. free shipping above 1499, COD available" },
  site_change: { label: "Site change", single: false, dated: true, hint: "e.g. full website revamp" },
  competitor: { label: "Competitor", single: false, hint: "Brand name or site" },
  note: { label: "Other note", single: false, hint: "Anything else the analyst should know" },
};
export const FACT_KEY_IDS = Object.keys(FACT_KEYS);
export const MAX_FACTS = 40;

const PII = /[\w.+-]+@[\w-]+\.[\w.]+|(?<!\d)(?:\+?\d[\d\s-]{8,}\d)(?!\d)/; // an email address or a phone-like number

/** -> { ok, value, error } : trims, caps, and refuses anything that looks like personal contact details. */
export function cleanFactValue(key, raw) {
  const value = String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, 400);
  if (!FACT_KEYS[key]) return { ok: false, error: "Unknown kind of fact" };
  if (value.length < 2) return { ok: false, error: "The value is empty" };
  if (PII.test(value)) return { ok: false, error: "Personal details (emails, phone numbers) are not stored here: business information only" };
  if (key === "website") {
    try { const u = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`); if (!u.hostname.includes(".")) throw new Error("x"); return { ok: true, value: u.origin }; }
    catch { return { ok: false, error: "That does not look like a web address" }; }
  }
  return { ok: true, value };
}

/** Anonymous but stable: lets a person edit what they added, without storing or showing their email. */
export const authorTag = (email) => createHash("sha256").update(`ctx:${String(email).toLowerCase()}`).digest("hex").slice(0, 16);

const when = (d) => (d ? ` (${String(d).slice(0, 10)})` : "");

/** The facts as the agent reads them, plus what is still unknown. */
export function contextForPrompt(facts) {
  const by = (k) => facts.filter((f) => f.key === k);
  const lines = FACT_KEY_IDS.flatMap((k) => by(k).map((f) => `- ${FACT_KEYS[k].label}${when(f.eventDate)}: ${f.value}`));
  const unknown = ["website", "category", "target_roas"].filter((k) => !by(k).length).map((k) => FACT_KEYS[k].label.toLowerCase());
  return { text: lines.length ? lines.join("\n") : "(nothing saved yet)", unknown };
}
