import { graphGet, graphGetAllPages } from "../facebookGraph";
import { updateAdSet } from "../adsetEdit";
import { fetchAudiences } from "./launchPlan";

// "Add the ATC audience to the ad set we created": add, remove or exclude custom audiences on an EXISTING ad set. The model only says which ad set and which audiences (in the
// person's words); code finds both in the ad account, computes the new lists from the ad set as it is in Meta right now, shows the change, and writes it only after a confirmation,
// through the same updateAdSet the ad set editor uses (the rest of the targeting is never touched).

const ID = /^\d{5,}$/;
const plain = (x) => String(x || "").replace(/^act_/, "");
const words = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter((w) => w.length > 1);

/** Ad sets matching what the person called one, best first. A match needs most of the typed words; exact name wins. */
export async function findAdsets({ token, accountId }, typed) {
  const ws = [...new Set(words(typed))].filter((w) => !["the", "ad", "set", "adset", "and", "which", "we", "created", "name", "by", "of"].includes(w) || words(typed).length <= 2);
  const seen = new Map();
  for (const w of [...ws].sort((a, b) => b.length - a.length).slice(0, 3)) {
    try {
      const r = await graphGetAllPages(`/${accountId}/adsets`, token, { fields: "id,name,effective_status,created_time,account_id,targeting{custom_audiences,excluded_custom_audiences}", filtering: JSON.stringify([{ field: "name", operator: "CONTAIN", value: w }]), limit: 100 });
      for (const a of r.data || []) seen.set(a.id, a);
    } catch { /* try the next word */ }
  }
  const mine = [...seen.values()].filter((a) => a.effective_status !== "DELETED" && a.effective_status !== "ARCHIVED");
  const exact = String(typed || "").trim().toLowerCase();
  return mine.map((a) => {
    const nw = new Set(words(a.name)); const hit = ws.filter((w) => nw.has(w) || [...nw].some((x) => x.startsWith(w) || w.startsWith(x))).length;
    return { a, score: (a.name.trim().toLowerCase() === exact ? 10 : 0) + hit / Math.max(ws.length, 1) };
  }).filter((x) => x.score >= 0.6).sort((x, y) => y.score - x.score || String(y.a.created_time).localeCompare(String(x.a.created_time))).map((x) => x.a);
}

const idsOf = (list) => (list || []).map((x) => String(x.id));

/** The new lists for a spec, from the ad set as it is now. -> { adset, before, after, exclBefore, exclAfter, error } (lists of { id, name }). */
export async function computeEdit({ token, accountId, spec }) {
  if (!ID.test(String(spec?.adsetId || ""))) return { error: "I cannot tell which ad set this is." };
  const [adset, audiences] = await Promise.all([
    graphGet(`/${spec.adsetId}`, token, { fields: "id,name,account_id,effective_status,targeting{custom_audiences,excluded_custom_audiences}" }),
    fetchAudiences({ token, accountId, cache: {} }),
  ]);
  if (plain(adset.account_id) !== plain(accountId)) return { error: "That ad set does not belong to the ad account of this conversation." };
  const known = new Map(audiences.map((a) => [String(a.id), a]));
  const nameOf = (id) => known.get(String(id))?.name || String(id);
  const pick = (ids) => (ids || []).map(String).filter((id) => known.has(id));
  const cur = idsOf(adset.targeting?.custom_audiences); const curEx = idsOf(adset.targeting?.excluded_custom_audiences);
  const drop = new Set([...pick(spec.remove)]); const dropEx = new Set([...pick(spec.removeExclude)]);
  const after = [...new Set([...cur, ...pick(spec.add)])].filter((id) => !drop.has(id));
  const afterEx = [...new Set([...curEx, ...pick(spec.addExclude)])].filter((id) => !dropEx.has(id));
  const clash = after.filter((id) => afterEx.includes(id));
  if (clash.length) return { adset, error: `${nameOf(clash[0])} would be both included and excluded on ${adset.name}, which Meta does not allow. Say which one you want: remove it from the included audiences first, or keep it included.` };
  const same = (x, y) => x.length === y.length && x.every((v) => y.includes(v));
  if (same(cur, after) && same(curEx, afterEx)) return { adset, error: `${adset.name} already has exactly these audiences, so there is nothing to change.` };
  const obj = (ids) => ids.map((id) => ({ id, name: nameOf(id) }));
  return { adset, before: obj(cur), after: obj(after), exclBefore: obj(curEx), exclAfter: obj(afterEx), changesInclude: !same(cur, after), changesExclude: !same(curEx, afterEx) };
}

const list = (xs) => (xs.length ? xs.map((x) => x.name).join(", ") : "none");
export function describeEdit(c) {
  const lines = [`**${c.adset.name}** (ad set${c.adset.effective_status ? `, ${String(c.adset.effective_status).toLowerCase().replace(/_/g, " ")}` : ""})`];
  if (c.changesInclude) lines.push(`- Custom audiences: ${list(c.before)} → **${list(c.after)}**`);
  if (c.changesExclude) lines.push(`- Excluded audiences: ${list(c.exclBefore)} → **${list(c.exclAfter)}**`);
  lines.push("- Everything else about the ad set stays as it is. Changing the audience of a running ad set can send it back into Meta's learning phase.");
  return lines.join("\n");
}

/** What the person asked, as a spec the card can carry (ids only). null + a question when it cannot be placed. */
export async function proposeEdit({ token, accountId, edit }) {
  const e = edit && typeof edit === "object" ? edit : {};
  const audiences = await fetchAudiences({ token, accountId, cache: {} });
  const resolve = (names) => { const out = []; const bad = []; for (const n of Array.isArray(names) ? names : []) { const k = String(n).trim().toLowerCase(); const hits = audiences.filter((a) => a.name.trim().toLowerCase() === k); const near = hits.length ? hits : audiences.filter((a) => a.name.toLowerCase().includes(k)); const uniq = [...new Map(near.map((a) => [a.id, a])).values()]; if (uniq.length === 1) out.push(uniq[0].id); else if (uniq.length > 1 && hits.length > 1) out.push(uniq[0].id); else bad.push({ n, options: uniq.slice(0, 5) }); } return { ids: out, bad }; };
  const add = resolve(e.add); const remove = resolve(e.remove); const addEx = resolve(e.exclude_add); const rmEx = resolve(e.exclude_remove);
  const bad = [...add.bad, ...remove.bad, ...addEx.bad, ...rmEx.bad];
  if (bad.length) return { text: bad.map((b) => (b.options.length ? `"${b.n}" matches more than one audience (${b.options.map((o) => o.name).join(", ")}). Which one?` : `I could not find an audience called "${b.n}" in this ad account.`)).join("\n") };
  if (![add, remove, addEx, rmEx].some((x) => x.ids.length)) return { text: "Tell me which audience to add or remove, and which ad set." };
  if (ID.test(String(e.adset_id || ""))) {
    const spec = { adsetId: String(e.adset_id), add: add.ids, remove: remove.ids, addExclude: addEx.ids, removeExclude: rmEx.ids };
    const c = await computeEdit({ token, accountId, spec });
    if (c.error) return { text: c.error };
    return { spec, text: `Here is the change, not made yet:\n\n${describeEdit(c)}`, summary: c };
  }
  const matches = await findAdsets({ token, accountId }, e.adset);
  if (!matches.length) return { text: `I could not find an ad set called "${e.adset || ""}" in this ad account. What is it called?` };
  const exact = matches.filter((a) => a.name.trim().toLowerCase() === String(e.adset || "").trim().toLowerCase());
  const top = exact.length === 1 ? exact[0] : matches.length === 1 ? matches[0] : null;
  if (!top) return { text: `More than one ad set matches "${e.adset}", and I will not guess which to change:\n\n${matches.slice(0, 6).map((a) => `- ${a.name} (${String(a.effective_status).toLowerCase().replace(/_/g, " ")})`).join("\n")}\n\nTell me the exact name.` };
  const spec = { adsetId: top.id, add: add.ids, remove: remove.ids, addExclude: addEx.ids, removeExclude: rmEx.ids };
  const c = await computeEdit({ token, accountId, spec });
  if (c.error) return { text: c.error };
  return { spec, text: `Here is the change, not made yet:\n\n${describeEdit(c)}\n\nReply **yes** to make it, or tell me what to change.`, summary: c };
}

/** Writes a confirmed spec (recomputed from Meta first, so a stale card cannot do the wrong thing) and reads the result back. */
export async function runEdit({ token, accountId, spec }) {
  const c = await computeEdit({ token, accountId, spec });
  if (c.error) return { ok: false, error: c.error };
  const edits = {};
  if (c.changesInclude) edits.customAudiences = c.after.map((x) => ({ id: x.id }));
  if (c.changesExclude) edits.excludedCustomAudiences = c.exclAfter.map((x) => ({ id: x.id }));
  try { await updateAdSet(token, String(spec.adsetId), edits); } catch (err) { return { ok: false, error: `Meta did not accept the change: ${err.message || "error"}. Nothing was changed.` }; }
  let confirmed = null;
  try {
    const now = await graphGet(`/${spec.adsetId}`, token, { fields: "targeting{custom_audiences,excluded_custom_audiences}" });
    const ok = (want, have) => want.length === have.length && want.every((w) => have.includes(String(w.id)));
    confirmed = (!c.changesInclude || ok(c.after, idsOf(now.targeting?.custom_audiences))) && (!c.changesExclude || ok(c.exclAfter, idsOf(now.targeting?.excluded_custom_audiences)));
  } catch { /* the write went through; the read-back is a check */ }
  return { ok: true, confirmed, done: `Changed: ${c.adset.name}. ${c.changesInclude ? `Custom audiences are now: ${list(c.after)}.` : ""}${c.changesExclude ? ` Excluded audiences are now: ${list(c.exclAfter)}.` : ""}${confirmed === false ? " Meta did not show the new audiences yet; check the ad set in Ads Manager." : ""}`.trim() };
}
