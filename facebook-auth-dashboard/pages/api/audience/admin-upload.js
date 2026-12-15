import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { isAdmin } from "@/lib/audience/service";
import { putMany } from "@/lib/audience/store";

// An admin uploads the files built in audience-builder/ (out/export): [{ key, body }], a few at a time. Keys are checked: only the
// names the estimate reads can be written.
export const config = { api: { bodyParser: { sizeLimit: "3mb" } } };
const KEY = /^(manifest|cells|sketch\/s\d{4}|cube\/(l1|l2|l3)\/[a-z0-9_&\/\-(),.+ ]{1,120})$/i;

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  if (!isAdmin(session)) return res.status(403).json({ error: "Only an audience admin can upload the data." });
  const items = Array.isArray(req.body?.items) ? req.body.items : [];
  if (!items.length || items.length > 60) return res.status(400).json({ error: "Send 1 to 60 files at a time." });
  const bad = items.find((it) => typeof it?.key !== "string" || typeof it?.body !== "string" || !KEY.test(it.key));
  if (bad) return res.status(400).json({ error: `Not a file the audience builder reads: ${String(bad?.key).slice(0, 80)}` });
  try {
    const saved = await putMany(items.map((it) => ({ key: it.key, body: it.body })));
    return res.status(200).json({ saved });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
