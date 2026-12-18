import { totalPlan } from "../mediaPlan";

/** The planned budget of a saved plan's lines (one line: its own; several: the total). */
export function planBudget(lines) {
  if (!Array.isArray(lines) || !lines.length) return null;
  const t = lines.length === 1 ? lines[0].values : totalPlan(lines.map((l) => l.values));
  return t?.cost ?? null;
}

/** One row per ad account the person can use: does it have a plan for the month, and has a Google Sheet been made for its report. Accounts with a plan come first. */
export function overviewRows({ accounts, plans, sheets }) {
  const planBy = new Map(plans.map((p) => [p.accountId, p]));
  const sheetBy = new Map(sheets.map((s) => [s.accountId, s]));
  return accounts.map((a) => {
    const p = planBy.get(a.id), s = sheetBy.get(a.id);
    return {
      accountId: a.id, name: a.name || a.id, hasPlan: !!p,
      plan: p ? { uploadedBy: p.uploadedBy, uploadedAt: p.uploadedAt, fileName: p.fileName || null, lines: p.lines.length, budget: planBudget(p.lines) } : null,
      sheet: s ? { sheetId: s.sheetId, url: s.url, createdBy: s.createdBy, updatedBy: s.updatedBy, updatedAt: s.updatedAt } : null,
    };
  }).sort((x, y) => Number(y.hasPlan) - Number(x.hasPlan) || x.name.localeCompare(y.name));
}
