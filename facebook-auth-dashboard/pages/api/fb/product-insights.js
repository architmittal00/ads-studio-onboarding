import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { graphGetInsights } from "@/lib/facebookGraph";
import { resolveGraphFields, deriveRowMetrics, aggregateRowMetrics, totalsInputsOf } from "@/lib/insightsMetrics";

// Explore's Product level: the view's own metrics for each product, from Meta's product_id breakdown (the value reads
// "<product id>, <name>"). Same metric definitions as every other level, so a metric added to the view shows up here.
const MAX_RANGE_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });

  const { accountId, since, until, metricKeys, customMetrics, customEvents } = req.body || {};
  if (!/^act_\d+$/.test(String(accountId || ""))) return res.status(400).json({ error: "A valid ad account is required" });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(since || "")) || !/^\d{4}-\d{2}-\d{2}$/.test(String(until || ""))) return res.status(400).json({ error: "since and until must be YYYY-MM-DD" });
  const days = (Date.parse(until) - Date.parse(since)) / DAY_MS + 1;
  if (!(days > 0) || days > MAX_RANGE_DAYS) return res.status(400).json({ error: `The date range must be 1 to ${MAX_RANGE_DAYS} days` });
  const keys = Array.isArray(metricKeys) ? metricKeys.map(String).filter(Boolean).slice(0, 60) : [];
  const cleanMetrics = (Array.isArray(customMetrics) ? customMetrics : []).filter((m) => m && m.id && m.numeratorKey && m.denominatorKey);
  const cleanEvents = (Array.isArray(customEvents) ? customEvents : []).filter((e) => e && e.id && e.actionType);

  try {
    const fieldList = resolveGraphFields(keys, [], "account", cleanMetrics, cleanEvents);
    for (const f of ["spend", "actions", "action_values"]) if (!fieldList.includes(f)) fieldList.push(f);
    const result = await graphGetInsights(`/${accountId}/insights`, session.accessToken, {
      level: "account",
      breakdowns: "product_id",
      fields: fieldList.join(","),
      time_range: { since, until },
      limit: 500,
    }, { timeoutMs: 60000 });

    const raw = result?.data || [];
    // One entry per product id (Meta can split a product over several rows, e.g. when its name differs).
    const byId = new Map();
    for (const row of raw || []) {
      const value = String(row.product_id ?? "");
      const id = value.split(",")[0].trim();
      if (!id || /\s/.test(id) || id.length > 120) continue;
      const name = value.includes(",") ? value.slice(value.indexOf(",") + 1).trim() : "";
      const cur = byId.get(id) || { id, name: "", rows: [] };
      if (!cur.name && name) cur.name = name;
      cur.rows.push(row);
      byId.get(id) || byId.set(id, cur);
    }
    const entry = (rows) => rows.map((row) => ({ row, customEvents: cleanEvents }));
    const products = [...byId.values()].map((p) => {
      const metrics = p.rows.length === 1 ? deriveRowMetrics(p.rows[0], keys, [], cleanMetrics, cleanEvents) : aggregateRowMetrics(entry(p.rows), keys, cleanMetrics);
      return { id: p.id, name: p.name || p.id, metrics, raws: p.rows.map((r) => totalsInputsOf(r, keys, cleanMetrics, cleanEvents)), spend: p.rows.reduce((s, r) => s + (parseFloat(r.spend) || 0), 0) };
    });
    products.sort((a, b) => b.spend - a.spend);
    // `raws` let the client total just the rows it shows (aggregateRowMetrics), the same way the other levels do.
    return res.status(200).json({ products, metricKeys: keys });
  } catch (err) {
    return res.status(502).json({ error: err?.message || "Meta request failed" });
  }
}
