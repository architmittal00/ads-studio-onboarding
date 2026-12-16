import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { createAudience } from "@/lib/audience/createAudience";

// Creates an audience in an ad account through the audience pipeline (BigQuery -> Meta).
//   body: { accountId: "act_123", audienceName: "Healthy food", selection: {...}, confirm: true }
// Without `confirm: true` nothing is sent: the response is the exact request (without the token) and the estimated size.
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  const { accountId, audienceName, selection, confirm } = req.body || {};
  try {
    const { status, body } = await createAudience({ session, accountId, audienceName, selection, confirm: confirm === true });
    return res.status(status).json(body);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
