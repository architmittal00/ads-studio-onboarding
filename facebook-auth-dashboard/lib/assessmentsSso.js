import crypto from "crypto";

// Hand-off to Fastrr Assessments (a separate app with its own Google sign-in and session). The person is already signed in
// here with Google, so we give the other app a signed, one-minute token that says who they are; it checks the signature,
// starts its own session, and never shows a second Google screen. See docs/assessments-embed.md for the other side.
export const ASSESSMENTS_DEFAULT_ORIGIN = "https://marketing-test-nu-amber.vercel.app";
export const SSO_TTL_SECONDS = 60;

export const assessmentsOrigin = () => (process.env.ASSESSMENTS_ORIGIN || ASSESSMENTS_DEFAULT_ORIGIN).replace(/\/+$/, "");

// A short secret is guessable; refuse to arm the hand-off with one.
export function ssoSecret() {
  const s = process.env.ASSESSMENTS_SSO_SECRET;
  return s && s.length >= 32 ? s : null;
}

const b64url = (input) => Buffer.from(input).toString("base64url");

// HS256 JWT. `mode` tells the other app whether it is going to be shown inside our panel ("embed") or in its own tab ("tab").
export function signAssessmentsToken({ email, name, mode }, secret = ssoSecret(), now = Date.now()) {
  if (!secret) throw new Error("ASSESSMENTS_SSO_SECRET is not set (needs 32+ characters)");
  const iat = Math.floor(now / 1000);
  const payload = {
    iss: "fastrr-sentinel",
    aud: "fastrr-assessments",
    sub: String(email).toLowerCase(),
    email: String(email).toLowerCase(),
    name: name || null,
    mode: mode === "embed" ? "embed" : "tab",
    iat,
    exp: iat + SSO_TTL_SECONDS,
    jti: crypto.randomUUID(),
  };
  const head = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64url(JSON.stringify(payload));
  const sig = crypto.createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}

// Only a path inside the other app: starts with one "/", no "//" or "\" tricks, no control characters, bounded length.
export function safeAssessmentsPath(path) {
  const p = typeof path === "string" ? path : "";
  if (!p.startsWith("/") || p.startsWith("//") || p.includes("\\") || /[\u0000-\u001f]/.test(p) || p.length > 300) return "/";
  return p;
}

export function assessmentsSsoUrl(token, path = "/") {
  const q = new URLSearchParams({ token, next: safeAssessmentsPath(path) });
  return `${assessmentsOrigin()}/sso?${q.toString()}`;
}
