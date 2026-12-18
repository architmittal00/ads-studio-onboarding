import { getPlan } from "./store";
import { fetchDelivered, fetchDeliveredBuckets } from "./delivered";
import { buildMetaLtReport, buildMtdReport, reportRange, reportType } from "./report";
import { lineKind } from "./metrics";

/** Makes any report type from the saved plan and what Meta delivered so far (the days a report covers: see reportRange). */
export async function makeReport({ accountId, token, accountName, month, type }) {
  const rt = reportType(type);
  const saved = await getPlan(accountId, month, rt.platform);
  const plan = saved ? { ...saved, month } : null;
  const range = reportRange(month);
  const live = range.state !== "not_started";
  if (rt.mtd) {
    const delivered = live ? await fetchDeliveredBuckets(accountId, token, range.since, range.through, { daily: rt.dod }) : null;
    return buildMtdReport({ plan, delivered, range, accountName, month, dod: rt.dod });
  }
  // the basic report knows conversion lines only: TOF / MOF lines of a plan belong to the MTD reports
  const conv = plan ? plan.lines.filter((l) => lineKind(l) === "conversion") : [];
  const delivered = live ? await fetchDelivered(accountId, token, range.since, range.through) : null;
  return buildMetaLtReport({ plan: conv.length ? { ...plan, lines: conv } : null, delivered, range, accountName, month });
}
