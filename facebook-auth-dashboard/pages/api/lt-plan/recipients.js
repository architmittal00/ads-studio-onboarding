import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { accountFor } from "@/lib/ltplan/access";
import { addRecipient, listRecipients, removeRecipient } from "@/lib/ltplan/store";
import { EMAIL_RE, cleanEmail } from "@/lib/ltplan/mail";

// Who gets this ad account's report by email. One shared list per account: anyone who can use the account can add or remove an address and it
// changes for everyone. GET ?accountId=  ·  POST { accountId, email }  ·  DELETE { accountId, email }
const MAX = 30;
export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  const accountId = req.method === "GET" ? req.query.accountId : req.body?.accountId;
  const acc = await accountFor(session, accountId);
  if (acc.error) return res.status(acc.status).json({ error: acc.error });
  const me = session.user?.email || "unknown";
  try {
    if (req.method === "GET") return res.status(200).json({ recipients: await listRecipients(accountId) });
    const email = cleanEmail(req.body?.email);
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: "That does not look like an email address." });
    if (req.method === "POST") {
      const cur = await listRecipients(accountId);
      if (!cur.some((r) => r.email === email) && cur.length >= MAX) return res.status(400).json({ error: `At most ${MAX} people per ad account.` });
      await addRecipient(accountId, email, me);
    } else if (req.method === "DELETE") await removeRecipient(accountId, email);
    else return res.status(405).json({ error: "Method not allowed" });
    return res.status(200).json({ recipients: await listRecipients(accountId) });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
