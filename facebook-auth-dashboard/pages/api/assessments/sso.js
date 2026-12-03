import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { assessmentsSsoUrl, signAssessmentsToken, ssoSecret } from "@/lib/assessmentsSso";

// Sends the signed-in person to Fastrr Assessments already signed in. Used as the iframe's `src` (mode=embed) and as the
// "Open in new tab" link (mode=tab). It redirects instead of returning JSON so the token is minted at the moment the page
// loads (it lives for one minute), a reload gets a fresh one, and the link works without a popup blocker getting involved.
function notice(res, status, text) {
  res.status(status).setHeader("content-type", "text/html; charset=utf-8").setHeader("cache-control", "no-store");
  res.send(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font:14px system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;color:#555;text-align:center;padding:0 24px">${text}</body>`
  );
}

export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const session = await getServerSession(req, res, authOptions);
  const email = session?.googleEmail;
  if (!email) return notice(res, 401, "Sign in with Google to open Fastrr Assessments.");
  if (!ssoSecret()) return notice(res, 503, "Fastrr Assessments isn&rsquo;t connected yet. Ask an admin to finish the setup.");

  const mode = req.query.mode === "embed" ? "embed" : "tab";
  const token = signAssessmentsToken({ email, name: session.user?.name, mode });
  res.setHeader("cache-control", "no-store");
  res.redirect(302, assessmentsSsoUrl(token, req.query.path));
}
