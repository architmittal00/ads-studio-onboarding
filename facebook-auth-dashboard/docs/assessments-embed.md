# Fastrr Assessments inside the Sentinel panel

The panel (this app, `https://ads-studio-onboarding.vercel.app`) shows Fastrr Assessments (`https://marketing-test-nu-amber.vercel.app`, repo `architmittal00/marketing-test`) in an iframe on `/assessments`, with an "Open in new tab" button. The two apps are different sites, so the Assessments cookie is a third-party cookie inside the frame. This is how people get in without a second Google screen.

## How it works

1. Sentinel `/api/assessments/sso?mode=embed|tab&path=/t/<id>` checks the person's Google sign-in and redirects to
   `https://marketing-test-nu-amber.vercel.app/sso?token=<jwt>&next=<path>`.
2. The token is an HS256 JWT signed with `ASSESSMENTS_SSO_SECRET` (the same 32+ character value in both apps).
   Claims: `iss="fastrr-sentinel"`, `aud="fastrr-assessments"`, `sub` and `email` (lowercase), `name`, `mode` (`embed` or `tab`), `iat`, `exp` (60 seconds), `jti`.
3. Assessments `/sso` verifies it, starts its own session, and redirects to `next`.
4. Google sign-in cannot run inside a frame (Google refuses to be framed), so the frame never starts it. Only this token does.

## What Sentinel does (done in this repo)

`lib/assessmentsSso.js`, `pages/api/assessments/sso.js`, `pages/assessments.js`, a sidebar item. Env vars on Vercel for the dashboard:
`ASSESSMENTS_SSO_SECRET` (new, 32+ characters) and optionally `ASSESSMENTS_ORIGIN` (defaults to the URL above).

## What the Assessments app must do (brief for the other chat)

Env vars on Vercel for Assessments: the same `ASSESSMENTS_SSO_SECRET`, and `DASHBOARD_ORIGIN=https://ads-studio-onboarding.vercel.app`.

1. **`GET /sso` route** (`app/sso/route.ts`):
   - Verify the JWT with Node `crypto` (HS256, constant-time compare), `aud`, `iss`, and `exp` (reject if expired or more than 90 seconds old).
   - One use only: store `jti` until `exp` (a small table or an existing one) and reject a repeat.
   - Apply the same rules as the Google `signIn` callback: the email's domain must be in `ALLOWED_DOMAIN`, or the email is in `ADMIN_EMAILS`. Refuse otherwise.
   - Build the NextAuth session cookie yourself with `encode` from `next-auth/jwt` (same `NEXTAUTH_SECRET`, `maxAge` from `sessionDays()`), with the same claims the `jwt` callback sets (`email`, `name`, `isAdmin`).
   - Set the cookie `SameSite=None; Secure; Partitioned; HttpOnly; Path=/`.
   - Redirect to `next` only if it starts with a single `/` (no `//`). The token must never stay in the address bar, history or logs: the redirect drops it.
2. **Cookie options in `authOptions`**: set `cookies.sessionToken` (and the csrf and callback-url cookies) to `sameSite: "none", secure: true`, and `partitioned: true` for the session cookie, so renewals keep the same attributes. Without this, NextAuth rewrites the cookie as `Lax` and the frame loses its session.
3. **Allow the panel to frame the app**: `Content-Security-Policy: frame-ancestors 'self' https://ads-studio-onboarding.vercel.app` on every page (`headers()` in `next.config.mjs`). No `X-Frame-Options`.
4. **Tell the panel what is happening** (only when `window.self !== window.top`):
   - `window.parent.postMessage({ type: "assessments:ready" }, DASHBOARD_ORIGIN)` once the signed-in page has loaded.
   - After landing from `/sso?...` in a frame, call `/api/auth/session`. If it returns no user (the browser refused the cookie: Safari, strict privacy settings), send `{ type: "assessments:needs-tab" }` to `DASHBOARD_ORIGIN` and show a short message instead of the Google button. The panel then offers "Open in new tab". Always give `postMessage` the explicit target origin, never `"*"`.
5. **The test page timer and "left the test" tracking** (`components/TestRunner.tsx`): inside the panel, the sidebar and the "Open in new tab" button are outside the frame, so clicking them blurs the frame window. Keep the `visibilitychange` (tab hidden) tracking as it is. When framed, count a plain `blur` only if the page is also hidden, or the focus went to another window (use a short delay and `document.hasFocus()`), otherwise people are warned for clicking the panel's own buttons.
6. **Do not change URLs.** Existing candidate links (`/t/<id>`) keep working.

## Test checklist

- Chrome: `/assessments` in the panel opens signed in, no Google screen. Start a test, answer, refresh: the attempt resumes.
- Safari (or Chrome with third-party cookies blocked): the notice with "Open in new tab" appears, and the new tab is signed in.
- A repeated or expired token is refused. A token for an email outside `ALLOWED_DOMAIN` is refused.
- Opening the Assessments URL directly still shows its normal Google sign-in.
