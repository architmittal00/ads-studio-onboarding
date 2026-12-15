import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { estimateSelection, loadManifest } from "@/lib/audience/service";
import { buildConditions } from "@/lib/audience/conditions";

// The estimated size of a selection of filters and categories, with a range, and the condition it would be created with.
export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  let selection = req.method === "POST" ? req.body?.selection : null;
  if (req.method === "GET") { try { selection = JSON.parse(String(req.query.selection || "{}")); } catch { return res.status(400).json({ error: "selection must be JSON" }); } }
  if (!selection || typeof selection !== "object") return res.status(400).json({ error: "selection is required" });
  try {
    const manifest = await loadManifest();
    if (!manifest) return res.status(409).json({ error: "The audience data has not been uploaded yet. An admin uploads it on the Audience Builder page." });
    const built = buildConditions(selection, manifest);
    if (built.problems.length) return res.status(400).json({ error: built.problems[0], problems: built.problems });
    const size = await estimateSelection(selection);
    return res.status(200).json({ ...size, conditions: built.conditions, warnings: built.warnings });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
