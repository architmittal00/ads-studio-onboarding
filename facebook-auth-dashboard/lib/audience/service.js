import { getData, getJson } from "./store";
import { estimateAudience } from "./estimate";

// The audience builder's server logic shared by the API routes (and, through them, the chat): what the data says, and the size of a selection.

export const ADMINS = () => String(process.env.AUDIENCE_ADMINS || "archit.mittal@pickrr.com").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
export const isAdmin = (session) => ADMINS().includes(String(session?.user?.email || "").toLowerCase());

export async function loadManifest() {
  return getJson("manifest");
}

/** The size of a selection from the uploaded data. Throws a plain message when the data was never uploaded. */
export async function estimateSelection(selection) {
  const manifest = await loadManifest();
  if (!manifest) throw new Error("The audience data has not been uploaded yet. An admin uploads it on the Audience Builder page.");
  const cells = await getJson("cells");
  const cats = [...new Map((selection?.categories || []).map((c) => [`${c?.lvl}/${c?.cat}`, c])).values()];
  const cube = [];
  for (const c of cats) {
    const rows = await getJson(`cube/${c.lvl}/${c.cat}`);
    if (rows) for (const r of rows) cube.push(r);
  }
  const data = { manifest, cells: cells || [], cube, loadSketch: async (id) => JSON.parse((await getData(`sketch/${id}`)) || "null") };
  return { ...(await estimateAudience(selection, data)), builtAt: manifest.builtAt };
}
