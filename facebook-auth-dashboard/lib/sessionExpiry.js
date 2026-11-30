import { signOut } from "next-auth/react";
import { track } from "@/lib/analytics";
import { clearCachedEntry } from "@/lib/clientCache";
import { clearSavedCreativePools } from "@/lib/rules/creativePool";
import { clearLocalViews } from "@/lib/userViews";
import { ACCOUNT_DATA_CACHE_KEY } from "@/components/AccountProvider";

// When Facebook ends a person's session (they changed their Facebook password, Facebook reset the session for security
// reasons, the token expired, or the app was removed) every Facebook call fails with an "Error validating access token"
// (code 190) and nothing on the page works until they sign out and in again. This notices that error in any answer from
// the app's own API and signs the person out by itself, with a message on the login page saying why.

// Meta's error 190 ("Error validating access token") in the text the app shows: "(code 190, subcode 460, trace …)".
const SESSION_ERROR = /\(code 190\b|"code"\s*:\s*190\b|Error validating access token|session has been invalidated/i;
export const isFacebookSessionError = (text) => typeof text === "string" && SESSION_ERROR.test(text);

export const SIGNED_OUT_REASON_PARAM = "signed_out";
export const SIGNED_OUT_TEXT = {
  facebook:
    "You were signed out because Facebook ended your session (usually after a Facebook password change, or Facebook resetting the session for security reasons). Sign in again to continue.",
};

/**
 * What a sign-out must always forget in this browser: the account data cache (otherwise the next sign-in keeps reading the
 * old account list), the saved Recommendations creative lookups, tabs and last results (one person's ad data: another person
 * signing in on this browser must not open them), and the open Custom Views tabs (these stay safe in the person's account).
 */
export function clearPerUserBrowserData() {
  clearCachedEntry(ACCOUNT_DATA_CACHE_KEY);
  clearSavedCreativePools();
  try {
    for (const key of Object.keys(localStorage)) {
      if (key === "recs-tabs:v1" || key.startsWith("fb-dashboard:cache:rules-check:") || key.startsWith("fb-dashboard:cache:rules-attn2:")) localStorage.removeItem(key);
    }
  } catch {}
  clearLocalViews();
}

let ending = false;

/** Signs the person out because Facebook ended their session, and lands them on the login page with the reason. Once per page. */
export function endSessionBecauseFacebookExpired() {
  if (ending || typeof window === "undefined") return;
  if (window.location.pathname === "/") return; // already on the login page
  ending = true;
  track("signed_out_auto", { reason: "facebook_session", screen: window.location.pathname });
  clearPerUserBrowserData();
  signOut({ callbackUrl: `/?${SIGNED_OUT_REASON_PARAM}=facebook` });
}

/** For a place that already holds an error message (a streamed answer, a failed step): signs out if it is the session error. */
export function reportIfFacebookSessionError(message) {
  if (isFacebookSessionError(message)) endSessionBecauseFacebookExpired();
}

/**
 * Wraps window.fetch once so every answer from the app's own /api routes (not /api/auth) is checked for the session error,
 * whether it is a plain JSON body or a streamed one. The page gets the original response untouched: the check reads a copy.
 */
export function installSessionExpiryWatcher() {
  if (typeof window === "undefined" || window.__sessionExpiryWatcher) return;
  window.__sessionExpiryWatcher = true;
  const original = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const res = await original(...args);
    try {
      const target = args[0];
      const url = new URL(typeof target === "string" ? target : target?.url || String(target), window.location.href);
      if (url.origin === window.location.origin && url.pathname.startsWith("/api/") && !url.pathname.startsWith("/api/auth/") && /json/i.test(res.headers.get("content-type") || "")) {
        res
          .clone()
          .text()
          .then((text) => {
            if (text.length < 2_000_000 && isFacebookSessionError(text)) endSessionBecauseFacebookExpired();
          })
          .catch(() => {});
      }
    } catch {}
    return res;
  };
}
