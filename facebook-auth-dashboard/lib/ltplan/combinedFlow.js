// The Google half of a combined Meta + Google report, fetched in the browser next to the Meta report (the Google token lives in the signed-in session).
//   attachGoogle(api, rep, pair)  marks the Meta report as combined and adds `google` (the Google Ads report for the same days) when the Meta account has a paired Google account.
// Every failure leaves a Meta-only report with `googleNote` saying why, so a report is never lost because Google had a problem.

/** The Google days to read: the same days the Meta report covers. null when nothing has been delivered yet. */
export function googleRange(metaRange) {
  if (!metaRange || metaRange.state === "not_started" || !metaRange.through) return null;
  return { since: metaRange.since, until: metaRange.through };
}

export async function attachGoogle(api, rep, pair) {
  rep.combined = true; rep.google = null; rep.googleNote = "";
  if (!pair) { rep.googleNote = "No Google Ads account is paired with this Meta account, so this is the Meta report only."; return rep; }
  const range = googleRange(rep.range);
  if (!range) { rep.googleNote = "No complete day yet, so there is nothing to read from Google Ads."; return rep; }
  try {
    rep.google = await api(`/api/google-ads/summary?customerId=${pair.googleCustomerId}&loginId=${pair.googleLoginId || ""}&since=${range.since}&until=${range.until}`);
    if (!rep.google.campaigns?.length && !rep.google.plan) rep.googleNote = `${pair.googleName || "The Google Ads account"} had no activity in these days.`;
  } catch (e) { rep.googleNote = `Google Ads was left out: ${e.message}`; }
  return rep;
}
