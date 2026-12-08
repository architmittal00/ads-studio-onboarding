import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { REFRESHABLE, accountMeta, runTool, todayIn } from "@/lib/chat/tools";

// Re-runs the data step behind one chart for another period, without the model: the page sends the tool and arguments the chart carries
// (set by the server when the chart was built) and gets the rebuilt chart back. No spend is counted: only Meta reads happen.
// POST { accountId, refresh: { tool, args, pick: { type, n } }, days } -> { visual }
const DAYS = [7, 14, 30, 60];
const recent = new Map(); // email -> timestamps, a small guard against hammering Meta
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const session = await getServerSession(req, res, authOptions);
  const email = session?.googleEmail ? String(session.googleEmail).toLowerCase() : null;
  if (!email || !session?.accessToken) return res.status(401).json({ error: "Sign in to use the chat" });
  const origin = req.headers.origin;
  if (origin && new URL(origin).host !== req.headers.host) return res.status(403).json({ error: "Cross-site request" });
  const { accountId, refresh, days } = req.body || {};
  if (!/^act_\d+$/.test(String(accountId || ""))) return res.status(400).json({ error: "Pick an ad account first" });
  if (!refresh || !REFRESHABLE.has(refresh.tool) || !DAYS.includes(Number(days))) return res.status(400).json({ error: "This chart cannot be refreshed" });
  const args = refresh.args && typeof refresh.args === "object" && !Array.isArray(refresh.args) ? refresh.args : {};
  if (JSON.stringify(args).length > 2000) return res.status(400).json({ error: "This chart cannot be refreshed" });
  const now = Date.now();
  const hits = (recent.get(email) || []).filter((t) => now - t < 60000);
  if (hits.length >= 20) return res.status(429).json({ error: "Too many refreshes: wait a moment" });
  recent.set(email, [...hits, now]);
  try {
    const meta = await accountMeta(accountId, session.accessToken);
    const ctx = { token: session.accessToken, accountId, email, today: todayIn(meta.timezone), currency: meta.currency, visuals: [], seen: "", allowedHosts: new Set() };
    const { since, until, ...rest } = args; void since; void until;
    await runTool(refresh.tool, { ...rest, last_n_days: Number(days) }, ctx);
    const want = refresh.pick || {};
    const same = ctx.visuals.filter((v) => v.type === want.type);
    const visual = same[Math.min(Math.max(Number(want.n) || 0, 0), Math.max(same.length - 1, 0))];
    if (!visual) return res.status(404).json({ error: "That chart has no data for this period" });
    return res.status(200).json({ visual });
  } catch (err) {
    console.error("chat widget refresh failed:", err?.message);
    return res.status(502).json({ error: "Could not read this period from Meta" });
  }
}
