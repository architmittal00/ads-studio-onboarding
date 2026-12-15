import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { loadManifest, isAdmin } from "@/lib/audience/service";
import { storeAvailable } from "@/lib/audience/store";

// What the Audience Builder offers: the filters, the category tree with people counts, and whether the data has been uploaded.
// ?q= narrows the categories to the ones whose name has all the typed words (the chat uses it to find categories).
export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  try {
    const manifest = storeAvailable() ? await loadManifest() : null;
    const admin = isAdmin(session);
    if (!manifest) return res.status(200).json({ ready: false, admin, filters: null, categories: [], note: "The audience data has not been uploaded yet." });
    const words = String(req.query.q || "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    let categories = manifest.sketches
      .filter((s) => s.kind === "category")
      .map((s) => ({ lvl: s.lvl, cat: s.cat, parent: s.parent || null, grandparent: s.grandparent || null, people: s.n }));
    if (words.length) categories = categories.filter((c) => words.every((w) => `${c.cat} ${c.parent || ""} ${c.grandparent || ""}`.toLowerCase().includes(w))).slice(0, 60);
    res.setHeader("Cache-Control", "private, max-age=60");
    return res.status(200).json({ ready: true, admin, builtAt: manifest.builtAt, total: manifest.total, filters: manifest.filters, categories });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
