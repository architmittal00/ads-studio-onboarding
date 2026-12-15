import { runTurn } from "./agent";
import { chat } from "./llm";
import { route, REFUSAL } from "./router";
import { addMissing, insertAddition, judgeAnswer, repairAnswer } from "./verify";
import { parseReport } from "./report";
import { CHAT_MODEL, UNDERSTAND_MODEL } from "./models";
import { Cancelled } from "./llm";

// The orchestrator. One model call reads the question and the conversation and decides which skills (lib/chat/skills.js) the question needs, and whether the person wants something CHANGED.
// The chosen skills run as one tool-using agent that shares every tool; a verifier judges the answer; a failed answer is retried once with the reasons. No wording is matched anywhere here:
// what a question means is the model's decision, every time.
//   operate -> the operator (propose, wait for a yes, run, always paused); everything else -> the skills' agent.

const bill = (usage, json) => {
  const u = json?.usage || json || {};
  usage.requests += 1;
  usage.promptTokens += u.prompt_tokens || 0;
  usage.completionTokens += u.completion_tokens || 0;
  usage.costUsd += typeof u.cost === "number" ? u.cost : ((u.prompt_tokens || 0) * CHAT_MODEL.in + (u.completion_tokens || 0) * CHAT_MODEL.out) / 1e6;
};

// The small quick calls (reading the question into skills, judging an answer) use the fast model; only the tool-using agent may use the main one. The agent runs on the fast model by default (live A/B: the main model took 2-3x longer with the same answer quality); env CHAT_ORCH_MODEL_ID sets another, a request may ask for "main" to compare.
const quick = (signal) => (msgs, o) => chat({ messages: msgs, model: UNDERSTAND_MODEL.id, maxTokens: o?.maxTokens || 400, fast: true, signal, timeoutMs: 25000 });
const agentModelFor = (choice) => (choice === "main" ? CHAT_MODEL.id : process.env.CHAT_ORCH_MODEL_ID || UNDERSTAND_MODEL.id);

/** params: what runChatTurn got (token, accountId, history, message, usage, signal...). hooks.operate: the operator's turn (null when it has nothing to do). */
export async function runOrchestrated(params, hooks = {}) {
  const { history = [], message, usage, signal, onStatus = () => {}, shouldStop = () => false } = params;
  const started = Date.now();
  const lastAssistant = [...history].reverse().find((h) => h.role === "assistant")?.content || "";
  const recent = history.slice(-4).map((h) => `${h.role}: ${String(h.content || "").replace(/\s+/g, " ").slice(0, 600)}`).join("\n");

  onStatus("Understanding your question…");
  const t0 = Date.now();
  const routed = await route({ message, lastAssistant, recent, complete: quick(signal) });
  const timings = { route_ms: Date.now() - t0 };
  if (routed.usage) bill(usage, { usage: routed.usage });
  if (!routed.allowed) return { answer: REFUSAL, blocks: [{ type: "markdown", text: REFUSAL }], followups: [], refused: true, trace: [], ms: Date.now() - started };
  if (shouldStop()) throw new Cancelled();

  // The model decided this is a change to the account: the operator prepares it, you confirm it, it runs paused.
  if (routed.operate && hooks.operate) {
    const out = await hooks.operate();
    if (out) return { ...out, orchestrated: { skills: routed.skills, operate: true } };
  }

  // One wall-clock budget for the whole turn (the function is killed at 240 s): the agent stops reading at ~130 s and writes up what it has; the verifier and a retry only run when there is time left.
  const deadlineAt = started + 135000;
  const model = agentModelFor(params.engineModel);
  const tAgent = Date.now();
  let out = await runTurn({ ...params, routed, deadlineAt, model });
  timings.agent_ms = Date.now() - tAgent; timings.model = model; timings.rounds = out.timings?.rounds;
  if (out.failed || out.refused || !out.answer) return { ...out, timings, orchestrated: { skills: routed.skills } };

  // The verifier: does this answer the question as worded, from the evidence, with a next step where one is needed?
  const left = () => started + 215000 - Date.now();
  if (!params.noVerify && left() > 45000) {
    onStatus("Checking the answer…");
    const tJudge = Date.now();
    const verdict = await judgeAnswer({ question: message, answer: out.answer, evidence: out.evidence, history: recent, complete: quick(signal) });
    timings.judge_ms = Date.now() - tJudge;
    if (verdict.usage) bill(usage, { usage: verdict.usage });
    const wrong = verdict.problems.filter((p) => p.kind === "wrong");
    const thin = verdict.problems.filter((p) => p.kind === "thin");
    // A wrong answer is asked for again (the agent, with the reasons). A right but thin one is not: a short addition (the comparison, the next step) is written from the same evidence, a few seconds instead of a second full pass.
    // First the cheap fix: the same answer corrected from the evidence already gathered (one call and a re-check, ~10 s). Only when that is not enough, or needs data it does not have, the agent runs again.
    if (wrong.length && !shouldStop() && out.evidence && String(out.evidence).length < 45000 && left() > 60000) {
      onStatus("Correcting the answer…");
      const tFix = Date.now();
      const fix = await repairAnswer({ question: message, answer: out.answer, evidence: out.evidence, problems: wrong, complete: quick(signal) });
      if (fix.usage) bill(usage, { usage: fix.usage });
      if (fix.text) {
        const again = await judgeAnswer({ question: message, answer: fix.text, evidence: out.evidence, history: recent, complete: quick(signal) });
        if (again.usage) bill(usage, { usage: again.usage });
        timings.repair_ms = Date.now() - tFix;
        if (!again.problems.some((p) => p.kind === "wrong")) {
          const report = parseReport(fix.text, out.visuals || []);
          return { ...out, answer: fix.text, blocks: report.blocks, followups: report.followups?.length ? report.followups : out.followups, timings: { ...timings, total_ms: Date.now() - started }, ms: Date.now() - started, orchestrated: { skills: routed.skills, repaired: true, problems: verdict.problems } };
        }
      }
    }
    if (wrong.length && !shouldStop() && left() > 135000 && usage.costUsd < (params.budgetUsd ?? Infinity) * 0.6) {
      onStatus("Improving the answer…");
      timings.retried = true;
      const retry = await runTurn({ ...params, routed, feedback: wrong.map((p) => p.text).join(" "), deadlineAt: started + 175000, model });
      if (!retry.failed && retry.answer) return { ...retry, timings: { ...timings, total_ms: Date.now() - started }, ms: Date.now() - started, orchestrated: { skills: routed.skills, retried: true, problems: verdict.problems } };
    }
    if (!wrong.length && thin.length && !shouldStop() && left() > 20000) {
      const tAdd = Date.now();
      const add = await addMissing({ question: message, answer: out.answer, evidence: out.evidence, problems: thin, complete: quick(signal) });
      timings.add_ms = Date.now() - tAdd;
      if (add.usage) bill(usage, { usage: add.usage });
      if (add.text) {
        const patched = insertAddition(out.answer, add.text);
        const report = parseReport(patched, out.visuals || []);
        return { ...out, answer: patched, blocks: report.blocks, followups: report.followups?.length ? report.followups : out.followups, timings: { ...timings, total_ms: Date.now() - started }, ms: Date.now() - started, orchestrated: { skills: routed.skills, added: true, problems: verdict.problems } };
      }
    }
    return { ...out, timings: { ...timings, total_ms: Date.now() - started }, ms: Date.now() - started, orchestrated: { skills: routed.skills, verified: verdict.pass, problems: verdict.problems } };
  }
  return { ...out, timings: { ...timings, total_ms: Date.now() - started }, ms: Date.now() - started, orchestrated: { skills: routed.skills } };
}
