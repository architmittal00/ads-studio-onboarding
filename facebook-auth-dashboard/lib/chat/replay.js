import { buildGist } from "./engine/gist";
import { claimIssues, contractIssues, draftTalk } from "./engine/guards";
import { parseReport } from "./report";

// Replays the code that decides what a person SEES (the headline card, which widgets show, the contract and claim checks, the table text) over a recorded answer.
// No model and no Meta: the recorded data and the recorded written answer are the inputs. Used by the golden tests (lib/chat/golden) and by the owner's trace export.
export function replayCapture(c) {
  const run = { question: c.question, slots: c.slots || {}, results: c.results || [], items: c.items || [], gaps: [...(c.gaps || [])], notes: c.notes || [], computed: c.computed || {}, ledger: c.ledger || [], intent: c.intent };
  const headline = (String(c.answer || "").match(/^#\s+(.+)$/m) || [])[1] || "";
  const gist = buildGist({ intent: c.intent, headline: headline.replace(/\*\*/g, ""), run, visuals: c.visuals || [], account: c.account, currency: c.currency });
  const contract = contractIssues({ question: c.question, intent: c.intent, slots: c.slots || {}, stat: gist.verdict.stat, results: run.results, ledger: run.ledger });
  const claims = claimIssues(String(c.answer || ""), run.ledger);
  const report = parseReport(c.answer, c.visuals || []);
  return {
    stat: gist.verdict.stat || null,
    widgets: gist.items.map((v) => ({ type: v.type, title: v.title || "" })),
    contract, claims,
    draftTalk: draftTalk(String(c.answer || "")),
    actionTitles: report.blocks.filter((b) => b.type === "actions").flatMap((b) => b.items.map((a) => a.title)),
  };
}

/**
 * Checks a replay against what the answer SHOULD have been. expect keys (all optional):
 *  statLabel / statLabelNot: the headline number's label must be / must not be this; widgetTypesOnly: every widget must be one of these;
 *  noWidgetTitle: [regex source]: no widget title may match; noContractIssues; noClaimIssues; noDraftTalk.
 * -> [problem strings]
 */
export function checkReplay(r, expect = {}) {
  const p = [];
  if (expect.statLabel && r.stat?.label !== expect.statLabel) p.push(`headline number is ${r.stat?.label || "none"}, expected ${expect.statLabel}`);
  if (expect.statLabelNot && r.stat?.label === expect.statLabelNot) p.push(`headline number is ${expect.statLabelNot}`);
  if (expect.widgetTypesOnly) for (const w of r.widgets) if (!expect.widgetTypesOnly.includes(w.type)) p.push(`widget ${w.type} "${w.title}" should not be shown`);
  for (const src of expect.noWidgetTitle || []) for (const w of r.widgets) if (new RegExp(src, "i").test(w.title)) p.push(`widget "${w.title}" should not be shown`);
  if (expect.noContractIssues && r.contract.length) p.push(`contract: ${r.contract[0].text}`);
  if (expect.noClaimIssues && r.claims.length) p.push(`claim: ${r.claims[0].reason}`);
  if (expect.noDraftTalk && r.draftTalk) p.push(`the answer contains draft talk: "${r.draftTalk}"`);
  return p;
}
