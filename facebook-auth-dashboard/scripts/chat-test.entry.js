// Runs everything that guards Ask Sentinel: the regression checks (pure functions, labelled question banks) and the end-to-end conversations
// (the real engine against a fake ad account and a stand-in model). Exits non-zero on any failure. Run with: npm run test:chat
import { runChecks } from "../lib/chat/checks";
import fs from "fs";
import { runScenarios } from "../lib/chat/testkit/scenarios";
import { runLaunchTests } from "../lib/chat/testkit/launch";

(async () => {
  let failed = 0;
  const checks = runChecks();
  console.log(`checks: ${checks.passed}/${checks.total}`);
  for (const f of checks.failures) { failed += 1; console.log(`  FAIL ${f.check}\n       ${String(f.problem).slice(0, 600)}`); }
  const lt = await runLaunchTests();
  console.log(`campaign launch: ${lt.passed}/${lt.total}`);
  for (const f of lt.failures) { failed += 1; console.log(`  FAIL ${f.check}\n       ${String(f.problem).slice(0, 600)}`); }
  const only = process.env.SCENARIO || null;
  const sc = await runScenarios({ only });
  console.log(`conversations: ${sc.passed}/${sc.total} turns`);
  // The hypothetical conversations (H:) are the product target; the ones still failing are listed in a baseline so the suite fails on a NEW failure, never on a known gap.
  // Fixing one removes it from the baseline (run with UPDATE_BASELINE=1 to rewrite it).
  const BASE = "lib/chat/testkit/hypothetical.baseline.json";
  const known = new Set(fs.existsSync(BASE) ? JSON.parse(fs.readFileSync(BASE, "utf8")) : []);
  const key = (f) => `${f.scenario} | turn ${f.turn}`;
  const gaps = [];
  for (const f of sc.failures) {
    if (f.scenario.startsWith("H:") && known.has(key(f))) { gaps.push(f); if (process.env.SHOW_GAPS) console.log(`  GAP ${f.scenario} | turn ${f.turn}\n       ${String(f.problem).slice(0, 400)}`); continue; }
    failed += 1; console.log(`  FAIL ${f.scenario} | turn ${f.turn}\n       ${String(f.problem).slice(0, 600)}`);
  }
  if (gaps.length) console.log(`known gaps in the hypothetical conversations: ${gaps.length} turns (listed in ${BASE})`);
  if (process.env.UPDATE_BASELINE) fs.writeFileSync(BASE, JSON.stringify(sc.failures.filter((f) => f.scenario.startsWith("H:")).map(key).sort(), null, 1) + "\n");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error("test run crashed:", e); process.exit(2); });
