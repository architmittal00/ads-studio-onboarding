import { graphGet, graphGetAllPages, graphPost } from "../facebookGraph";
import { updateAdSet } from "../adsetEdit";
import { fetchAudiences } from "./launchPlan";

// "Duplicate this ad set N times in the same campaign" (optionally with custom audiences added on the copies): the copy is made by Meta (/copies), so targeting, budget, optimization and
// the ads come across exactly as they are. Copies are always created paused. The spec carries ids only; the ad set is read from Meta again before anything is written.

const ID = /^\d{5,}$/;
const MAX_COPIES = 5;
const plain = (x) => String(x || "").replace(/^act_/, "");
const baseOf = (name) => String(name || "").replace(/(\s+-\s+Copy\s+\d+)+$/i, "").trim();

/** Audience names (as the person said them) -> ids of this ad account. -> { ids } | { error } */
export async function resolveAudienceNames({ token, accountId }, names) {
  const list = (Array.isArray(names) ? names : []).map((n) => String(n).trim()).filter(Boolean);
  if (!list.length) return { ids: [] };
  const all = await fetchAudiences({ token, accountId, cache: {} });
  const ids = [];
  for (const n of list) {
    const k = n.toLowerCase();
    const hits = all.filter((a) => a.name.trim().toLowerCase() === k);
    const near = hits.length ? hits : all.filter((a) => a.name.toLowerCase().includes(k));
    const uniq = [...new Map(near.map((a) => [a.id, a])).values()];
    if (uniq.length === 1 || (uniq.length > 1 && hits.length > 1)) ids.push(uniq[0].id);
    else return { error: uniq.length ? `"${n}" matches more than one audience (${uniq.slice(0, 5).map((o) => o.name).join(", ")}). Which one?` : `I could not find an audience called "${n}" in this ad account.` };
  }
  return { ids };
}

export async function computeCopy({ token, accountId, spec }) {
  if (!ID.test(String(spec?.adsetId || ""))) return { error: "I cannot tell which ad set to duplicate." };
  const copies = Math.round(Number(spec.copies) || 1);
  if (copies < 1 || copies > MAX_COPIES) return { error: `I can make 1 to ${MAX_COPIES} copies at a time.` };
  const [adset, audiences] = await Promise.all([
    graphGet(`/${spec.adsetId}`, token, { fields: "id,name,account_id,effective_status,campaign_id,campaign{name},targeting{custom_audiences},ads.limit(50){id}" }),
    spec.add?.length ? fetchAudiences({ token, accountId, cache: {} }) : Promise.resolve([]),
  ]);
  if (plain(adset.account_id) !== plain(accountId)) return { error: "That ad set does not belong to the ad account of this conversation." };
  const known = new Map(audiences.map((a) => [String(a.id), a.name]));
  const addIds = (spec.add || []).map(String).filter((id) => known.has(id));
  if ((spec.add || []).length && addIds.length !== spec.add.length) return { error: "One of those audiences is not in this ad account." };
  // names of the new copies: the base name (without an earlier " - Copy N") with the next free numbers in this campaign
  let taken = new Set();
  try { const sib = await graphGetAllPages(`/${adset.campaign_id}/adsets`, token, { fields: "name", limit: 200 }); taken = new Set((sib.data || []).map((a) => a.name)); } catch { /* numbering starts at 1 */ }
  const base = baseOf(adset.name);
  const names = []; for (let n = 1; names.length < copies; n++) { const nm = `${base} - Copy ${n}`; if (!taken.has(nm)) names.push(nm); }
  // names the person chose for the copies ("call the copy QA multi"), in order; a name already used in the campaign is not taken twice
  const wanted = (Array.isArray(spec.names) ? spec.names : []).map((x) => String(x || "").trim().slice(0, 120)).filter(Boolean);
  wanted.forEach((w, i) => { if (i < names.length && !taken.has(w) && !names.includes(w)) names[i] = w; });
  const current = (adset.targeting?.custom_audiences || []).map((x) => String(x.id));
  return { adset, copies, names, adCount: (adset.ads?.data || []).length, addIds, addNames: addIds.map((id) => known.get(id)), currentIds: current, alreadyHave: addIds.every((id) => current.includes(id)) };
}

export function describeCopy(c) {
  const n = c.copies;
  const lines = [
    `**${c.adset.name}** (ad set in the campaign ${c.adset.campaign?.name || "this campaign"})`,
    `- ${n} ${n === 1 ? "copy" : "copies"} in the same campaign, named ${c.names.map((x) => `"${x}"`).join(", ")}`,
    `- Targeting, budget, goal and ${c.adCount ? `the ${c.adCount} ${c.adCount === 1 ? "ad" : "ads"}` : "ads"} are copied as they are`,
  ];
  if (c.addNames?.length) lines.push(`- Custom audience${c.addNames.length > 1 ? "s" : ""} added on ${n === 1 ? "the copy" : "each copy"}: **${c.addNames.join(", ")}**${c.alreadyHave ? " (the original already has it)" : ""}`);
  lines.push("- The copies are created paused, so nothing spends until you turn them on");
  return lines.join("\n");
}

export async function runCopy({ token, accountId, spec }) {
  const c = await computeCopy({ token, accountId, spec });
  if (c.error) return { ok: false, error: c.error };
  const made = []; const notes = [];
  for (let i = 0; i < c.copies; i++) {
    let id;
    try {
      const r = await graphPost(`/${spec.adsetId}/copies`, token, { campaign_id: c.adset.campaign_id, deep_copy: true, status_option: "PAUSED" });
      id = r.copied_adset_id || r.ad_object_ids?.[0]?.copied_id || r.id;
    } catch (err) {
      const so = made.length ? `${made.length} of ${c.copies} copies were made before it stopped. ` : "";
      return { ok: false, error: `Meta did not accept the copy: ${err.message || "error"}. ${so}Check the campaign in Ads Manager.` };
    }
    if (!id) { notes.push(`Meta did not return the id of copy ${i + 1}, so it keeps the name "${c.adset.name} - Copy".`); made.push({ name: `${c.adset.name} - Copy` }); continue; }
    const edits = { name: c.names[i] };
    if (c.addIds.length) edits.customAudiences = [...new Set([...c.currentIds, ...c.addIds])].map((x) => ({ id: x }));
    try { await updateAdSet(token, String(id), edits); made.push({ id, name: c.names[i] }); }
    catch (err) { made.push({ id, name: `${c.adset.name} - Copy` }); notes.push(`The copy ${id} was created, but naming it${c.addIds.length ? " and adding the audience" : ""} failed: ${err.message || "error"}. Fix it in Ads Manager.`); }
  }
  const audience = c.addNames.length ? ` with ${c.addNames.join(", ")} added` : "";
  return { ok: true, ids: made.map((m) => m.id), done: `Done. ${made.length} paused ${made.length === 1 ? "copy" : "copies"} of ${c.adset.name} created in the same campaign${audience}: ${made.map((m) => `"${m.name}"`).join(", ")}.${notes.length ? `\n\n${notes.join("\n")}` : ""}` };
}
