// The RCA Lab is a temporary test tool that spends OpenRouter credit, so only listed Google accounts may open it
// (env RCA_LAB_EMAILS, comma-separated; defaults to the project owner).
export function canUseRcaLab(session) {
  const allowed = (process.env.RCA_LAB_EMAILS || "archit.mittal@pickrr.com").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const email = String(session?.user?.email || "").toLowerCase();
  return !!email && allowed.includes(email);
}
