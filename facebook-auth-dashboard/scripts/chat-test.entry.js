// Runs everything that guards Ask Sentinel: the regression checks (pure functions, labelled question banks) and the end-to-end conversations
// (the real engine against a fake ad account and a stand-in model). Exits non-zero on any failure. Run with: npm run test:chat
import { runChecks } from "../lib/chat/checks";
import { runScenarios } from "../lib/chat/testkit/scenarios";

(async () => {
  let failed = 0;
  const checks = runChecks();
  console.log(`checks: ${checks.passed}/${checks.total}`);
  for (const f of checks.failures) { failed += 1; console.log(`  FAIL ${f.check}\n       ${String(f.problem).slice(0, 600)}`); }
  const only = process.env.SCENARIO || null;
  const sc = await runScenarios({ only });
  console.log(`conversations: ${sc.passed}/${sc.total} turns`);
  for (const f of sc.failures) { failed += 1; console.log(`  FAIL ${f.scenario} | turn ${f.turn}\n       ${String(f.problem).slice(0, 600)}`); }
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error("test run crashed:", e); process.exit(2); });
