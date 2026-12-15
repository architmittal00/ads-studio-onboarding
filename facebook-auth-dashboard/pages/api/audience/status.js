import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { graphGetAllPages } from "@/lib/facebookGraph";

// Has the audience the pipeline was asked to make shown up in the ad account yet, and how big does Meta say it is? (Matched size is
// a range Meta gives once the audience has been processed.)
export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  const { accountId, name } = req.query;
  if (!/^act_\d+$/.test(String(accountId || "")) || !String(name || "").trim()) return res.status(400).json({ error: "accountId and name are required" });
  try {
    const json = await graphGetAllPages(`/${accountId}/customaudiences`, session.accessToken, {
      fields: "id,name,time_created,approximate_count_lower_bound,approximate_count_upper_bound,delivery_status,operation_status",
      limit: 200,
    });
    const want = String(name).trim().toLowerCase();
    const found = (json.data || []).filter((a) => String(a.name || "").trim().toLowerCase() === want)
      .map((a) => ({ id: a.id, name: a.name, created: a.time_created, lower: a.approximate_count_lower_bound ?? null, upper: a.approximate_count_upper_bound ?? null, delivery: a.delivery_status?.description || null, operation: a.operation_status?.description || null }));
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ found: found.length > 0, audiences: found });
  } catch (err) {
    return res.status(err.graphResponse ? 400 : 500).json({ error: err.message });
  }
}
