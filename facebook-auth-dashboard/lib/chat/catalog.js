import { graphGet, graphGetAllPages } from "../facebookGraph";
import { nameHas } from "./engine/guards";

// The account catalogue: what exists in the ad account (campaigns and ad sets as cached lists, ads searched by name), and ONE resolver that finds the item a
// person means, at any level. It answers found / ambiguous / none and never guesses: when it is not sure the conversation asks.
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9+]+/g, " ").trim();

/**
 * Candidates for a typed name, best first. items: [{ level, id, name, ... }]. level: optional, limits the search.
 * "exact" = same words in the same order; otherwise every typed word must appear in the name (nameHas).
 */
export function rankCandidates(items, text, level = null) {
  const want = norm(text);
  if (!want) return [];
  const pool = level ? items.filter((x) => x.level === level) : items;
  const exact = pool.filter((x) => norm(x.name) === want);
  if (exact.length) return exact.map((x) => ({ ...x, match: "exact" }));
  return pool.filter((x) => nameHas(x.name, text)).map((x) => ({ ...x, match: "words" })).sort((a, b) => a.name.length - b.name.length);
}

/** -> { status: "found" | "ambiguous" | "none", candidates }. Several exact matches of the same name are ambiguous (two ad sets can share a name). */
export function decide(cands) {
  const best = cands.filter((c) => c.match === "exact").length ? cands.filter((c) => c.match === "exact") : cands;
  if (!best.length) return { status: "none", candidates: [] };
  if (best.length === 1) return { status: "found", candidates: best };
  return { status: "ambiguous", candidates: best.slice(0, 6) };
}

const cache = new Map(); // account -> { at, items }  (one list per server instance; short-lived)
const TTL_MS = 10 * 60 * 1000;
/** After something was created or renamed the cached list is out of date: drop it. */
export function forgetCatalog(accountId) { cache.delete(accountId); }
async function structure(ctx) {
  const hit = cache.get(ctx.accountId);
  if (hit && Date.now() - hit.at < (ctx.maxAgeMs ?? TTL_MS)) return hit.items;
  const [camps, sets] = await Promise.all([
    graphGetAllPages(`/${ctx.accountId}/campaigns`, ctx.token, { fields: "id,name,effective_status", limit: 200 }),
    graphGetAllPages(`/${ctx.accountId}/adsets`, ctx.token, { fields: "id,name,effective_status,campaign{name}", limit: 200 }),
  ]);
  const items = [
    ...(camps.data || []).map((e) => ({ level: "campaign", id: e.id, name: e.name, status: e.effective_status })),
    ...(sets.data || []).map((e) => ({ level: "adset", id: e.id, name: e.name, status: e.effective_status, campaign: e.campaign?.name || null })),
  ];
  cache.set(ctx.accountId, { at: Date.now(), items });
  return items;
}

// Ads are too many to list for a big account: ask Meta for the ones whose name contains the typed text's longest word, then rank locally.
async function searchAds(ctx, text) {
  const words = norm(text).split(" ").filter(Boolean).sort((a, b) => b.length - a.length);
  if (!words.length) return [];
  const res = await graphGet(`/${ctx.accountId}/ads`, ctx.token, { fields: "id,name,effective_status,adset{name},campaign{name}", filtering: [{ field: "name", operator: "CONTAIN", value: words[0] }], limit: 100 });
  return (res.data || []).map((e) => ({ level: "ad", id: e.id, name: e.name, status: e.effective_status, adset: e.adset?.name || null, campaign: e.campaign?.name || null }));
}

/**
 * Finds the item a typed name stands for. `level` limits the search to one level when the person said which. Campaigns and ad sets come from the cached
 * list; ads are searched when nothing was found above (or the person said "ad").
 */
export async function resolveEntity(ctx, text, level = null) {
  let items = [];
  if (level !== "ad") items = await structure(ctx);
  let res = decide(rankCandidates(items, text, level));
  // "the SR1503_Weekend campaign": when the person's words plus the level word are exactly ONE item's name, that is the one they mean (its copies are not).
  if (res.status === "ambiguous" && level) {
    const norm = (x) => String(x || "").toLowerCase().replace(/\s+/g, " ").trim();
    const word = { campaign: "campaign", adset: "ad set", ad: "ad" }[level];
    const exact = res.candidates.filter((c) => norm(c.name) === norm(`${text} ${word}`) || norm(c.name) === norm(text));
    if (exact.length === 1) res = { ...res, status: "found", candidates: exact };
  }
  if (res.status === "none" && (!level || level === "ad")) {
    // an ad search is a Meta call over thousands of ads: it gets 20 s, then it is "not found" (live: "pause that ad" took 75 s)
    try { res = decide(rankCandidates(await Promise.race([searchAds(ctx, text), new Promise((_, rej) => setTimeout(() => rej(new Error("ad search timed out")), 20000))]), text, "ad")); } catch { /* an ad search that fails is "not found", not an error */ }
  }
  return res;
}

/** Every item whose name has all the typed words (the exact name first), not only the best match: "new users and all users" also finds its copies. */
export async function searchEntities(ctx, text, level) {
  const items = (await structure(ctx)).filter((x) => x.level === level && nameHas(x.name, text));
  const want = norm(text);
  return items.sort((a, b) => (norm(b.name) === want) - (norm(a.name) === want) || a.name.length - b.name.length);
}

const ORDINALS = { first: 0, "1st": 0, second: 1, "2nd": 1, third: 2, "3rd": 2, fourth: 3, "4th": 3, fifth: 4, "5th": 4, sixth: 5 };
/**
 * Which of the options offered ("which one do you mean?") a reply picks: "1", "the second one", or words of its ad set / campaign ("the one in the Jackets ad set").
 * -> the candidate, or null when the reply picks none or more than one.
 */
export function pickCandidate(reply, candidates) {
  const text = String(reply || "").trim().toLowerCase();
  if (!text || !candidates?.length) return null;
  const digit = text.match(/^(?:#|no\.?\s*)?(\d{1,2})\b/);
  if (digit && Number(digit[1]) >= 1 && Number(digit[1]) <= candidates.length) return candidates[Number(digit[1]) - 1];
  const word = text.split(/[^a-z0-9]+/).find((w) => w in ORDINALS);
  if (word !== undefined && ORDINALS[word] < candidates.length && text.split(/\s+/).length <= 5) return candidates[ORDINALS[word]];
  const stop = new Set(["the", "one", "in", "ad", "set", "adset", "campaign", "ones", "this", "that", "its", "of", "a", "is", "it"]);
  const useful = text.split(/[^a-z0-9+]+/).filter((w) => w && !stop.has(w)).join(" ");
  if (!useful) return null;
  const hits = candidates.filter((c) => nameHas(`${c.adset || ""} ${c.campaign || ""}`, useful));
  return hits.length === 1 ? hits[0] : null;
}

/**
 * Names of campaigns and ad sets the person typed WITHOUT saying "campaign" or "ad set" ("Compare Combos_ AOV Push and Red Sandalwood", "how is Samapati_10 sept doing?"):
 * each is put in quotes, which the rest of the routing already reads as a name. Pure: items are [{ name }].
 */
export function quoteNames(items, message) {
  const text = String(message || "");
  if (text.includes('"') || text.length > 400) return text;
  const found = [];
  for (const it of items) {
    const tokens = String(it.name || "").split(/[^A-Za-z0-9+]+/).filter(Boolean);
    if (!tokens.length || tokens.join("").length < 6) continue;
    // the same words in the same order, whatever sits between them (a space, an underscore, a dash)
    const re = new RegExp(`(?<![A-Za-z0-9_+])${tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^A-Za-z0-9+]{1,3}")}(?![A-Za-z0-9_+])`, "i");
    const m = re.exec(text);
    if (!m) continue;
    if (/^\s*(campaigns?|ad ?sets?|ads?)\b/i.test(text.slice(m.index + m[0].length))) continue; // "the X campaign" is already read with its level
    found.push({ at: m.index, len: m[0].length });
  }
  found.sort((a, b) => b.len - a.len);
  const kept = [];
  for (const f of found) if (!kept.some((k) => f.at < k.at + k.len && k.at < f.at + f.len)) kept.push(f);
  if (!kept.length) return text;
  kept.sort((a, b) => b.at - a.at);
  let out = text;
  for (const k of kept.slice(0, 3)) out = `${out.slice(0, k.at)}"${out.slice(k.at, k.at + k.len)}"${out.slice(k.at + k.len)}`;
  return out;
}
/** quoteNames over the account's cached campaigns and ad sets. */
export async function quoteKnownNames(ctx, message) {
  let items = [];
  try { items = await structure(ctx); } catch { return String(message || ""); }
  return quoteNames(items, message);
}
