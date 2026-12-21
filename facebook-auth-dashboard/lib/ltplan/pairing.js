// Suggests which Google Ads account goes with a Meta ad account from their names ("Shesha 1 <> Shiprocket_BFRS" ~ "Shesha Ayurveda"). Pure.
const STOP = new Set(["shiprocket", "bfrs", "mcc", "the", "and", "ltd", "pvt", "private", "limited", "official", "ads", "ad", "account", "acc", "india", "in", "com", "store"]);
const tokens = (name) => String(name || "").toLowerCase().replace(/<>.*$/, " ").replace(/\b(mcc|shiprocket\w*)\b/g, " ").replace(/[^a-z]+/g, " ").split(" ").filter((t) => t.length > 1 && !STOP.has(t));

/** googleAccounts: [{ id, name }] -> the best match { id, name, score } or null (needs a clear match: a shared first word or half the words in common). */
export function suggestGoogle(metaName, googleAccounts) {
  const a = tokens(metaName);
  if (!a.length) return null;
  let best = null;
  for (const g of googleAccounts || []) {
    const b = tokens(g.name);
    if (!b.length) continue;
    const common = a.filter((t) => b.includes(t)).length;
    const score = common / (new Set([...a, ...b]).size || 1) + (a[0] === b[0] ? 0.5 : 0);
    if ((a[0] === b[0] || common / Math.min(a.length, b.length) >= 0.5) && (!best || score > best.score)) best = { id: g.id, name: g.name, score };
  }
  return best;
}
