// The agent writes markdown with three conventions: [[v3]] embeds a visual a tool produced, a ```actions JSON block is the action
// plan, a ```followups JSON block is suggested next questions. This turns that text into ordered display blocks.

const grabFence = (text, name) => {
  const re = new RegExp("```" + name + "\\s*([\\s\\S]*?)(?:```|$)", "i");
  const m = text.match(re);
  if (!m) return { text, value: null };
  let value = null;
  try { value = JSON.parse(m[1].trim()); } catch { /* truncated or malformed: drop the block */ }
  return { text: text.replace(m[0], name === "actions" ? "\n[[#actions]]\n" : "\n"), value };
};

const clip = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");

export function parseReport(raw, visuals = []) {
  let text = String(raw || "");
  const actionsRes = grabFence(text, "actions"); text = actionsRes.text;
  const followRes = grabFence(text, "followups"); text = followRes.text;

  const actions = (Array.isArray(actionsRes.value) ? actionsRes.value : []).slice(0, 8).map((a) => ({
    priority: ["high", "medium", "low"].includes(String(a?.priority).toLowerCase()) ? String(a.priority).toLowerCase() : "medium",
    title: clip(a?.title, 140), why: clip(a?.why, 400), how: clip(a?.how, 500), expected: clip(a?.expected, 240), where: clip(a?.where, 120),
  })).filter((a) => a.title);
  const followups = (Array.isArray(followRes.value) ? followRes.value : []).map((q) => clip(q, 120)).filter(Boolean).slice(0, 4);

  const byId = new Map(visuals.map((v) => [v.id, v]));
  const parts = text.split(/\[\[(v\d+|#actions)\]\]/g);
  const blocks = [];
  let used = 0;
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 0) { const t = parts[i].trim(); if (t) blocks.push({ type: "markdown", text: t }); continue; }
    if (parts[i] === "#actions") { if (actions.length) blocks.push({ type: "actions", items: actions }); continue; }
    const v = byId.get(parts[i]);
    if (v) { blocks.push({ type: "visual", visual: v }); used += 1; }
  }
  if (!used && visuals.length) {
    // The agent forgot to place any chart: show the most telling ones right after the headline.
    const rank = { kpis: 0, funnel: 1, bars: 2, trend: 3, table: 4 };
    const picked = [...visuals].sort((a, b) => (rank[a.type] ?? 9) - (rank[b.type] ?? 9)).slice(0, 4).map((v) => ({ type: "visual", visual: v }));
    blocks.splice(blocks.length ? 1 : 0, 0, ...picked);
  }
  // Screenshots are the evidence the person asked for: never drop them because the agent forgot to place them.
  const shown = new Set(blocks.filter((b) => b.type === "visual").map((b) => b.visual.id));
  const loose = visuals.filter((v) => v.type === "screenshots" && !shown.has(v.id)).map((v) => ({ type: "visual", visual: v }));
  if (loose.length) {
    const at = blocks.findIndex((b) => b.type === "actions");
    blocks.splice(at >= 0 ? at : blocks.length, 0, ...loose);
  }
  if (actions.length && !blocks.some((b) => b.type === "actions")) blocks.push({ type: "actions", items: actions });
  return { blocks, followups };
}
