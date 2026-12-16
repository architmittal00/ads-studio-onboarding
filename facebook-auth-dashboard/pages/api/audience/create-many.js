import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { createAudience } from "@/lib/audience/createAudience";
import { recallPlan } from "@/lib/audience/store";

// Creates up to five audiences at once (the ones a person ticked from the planner's suggestions, in the page or in the chat).
//   body: { accountId, audiences: [{ audienceName, selection }, ...], confirm: true }
// Without `confirm: true` it only previews each. Every audience is checked and created on its own: one failing does not stop the others.
const MAX_AT_ONCE = 5;

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  const { accountId, audiences, confirm } = req.body || {};
  if (!Array.isArray(audiences) || !audiences.length) return res.status(400).json({ error: "audiences is required" });
  if (audiences.length > MAX_AT_ONCE) return res.status(400).json({ error: `At most ${MAX_AT_ONCE} audiences can be created at once.` });
  const names = audiences.map((a) => String(a?.audienceName || "").trim().toLowerCase());
  if (new Set(names).size !== names.length) return res.status(400).json({ error: "Give each audience its own name." });
  const results = await Promise.all(audiences.map(async (a) => {
    try {
      // from the chat only the suggestion's name arrives: its selection is the one that was sized for this person
      const selection = a?.selection && typeof a.selection === "object" ? a.selection : await recallPlan(session.user?.email, a?.audienceName);
      if (!selection) return { audienceName: String(a?.audienceName || ""), ok: false, error: "I do not have that suggestion any more. Ask for suggestions again." };
      const { status, body } = await createAudience({ session, accountId, audienceName: a?.audienceName, selection, confirm: confirm === true });
      return { audienceName: String(a?.audienceName || ""), ok: status === 200, ...body };
    } catch (err) { return { audienceName: String(a?.audienceName || ""), ok: false, error: err.message }; }
  }));
  return res.status(200).json({ results });
}
