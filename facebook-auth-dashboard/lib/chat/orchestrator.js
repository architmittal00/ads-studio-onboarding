import { complete, runTurn } from "./agent";
import { route, REFUSAL } from "./router";
import { judgeAnswer } from "./verify";
import { CHAT_MODEL } from "./models";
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

/** params: what runChatTurn got (token, accountId, history, message, usage, signal...). hooks.operate: the operator's turn (null when it has nothing to do). */
export async function runOrchestrated(params, hooks = {}) {
  const { history = [], message, usage, signal, onStatus = () => {}, shouldStop = () => false } = params;
  const started = Date.now();
  const lastAssistant = [...history].reverse().find((h) => h.role === "assistant")?.content || "";
  const recent = history.slice(-4).map((h) => `${h.role}: ${String(h.content || "").replace(/\s+/g, " ").slice(0, 600)}`).join("\n");

  onStatus("Understanding your question…");
  const routed = await route({ message, lastAssistant, recent, complete: (msgs, o) => complete(msgs, false, CHAT_MODEL.id, o?.maxTokens || 450, signal) });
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
  let out = await runTurn({ ...params, routed, deadlineAt });
  if (out.failed || out.refused || !out.answer) return { ...out, orchestrated: { skills: routed.skills } };

  // The verifier: does this answer the question as worded, from the evidence, with a next step where one is needed?
  const left = () => started + 215000 - Date.now();
  if (!params.noVerify && left() > 45000) {
    onStatus("Checking the answer…");
    const verdict = await judgeAnswer({ question: message, answer: out.answer, evidence: out.evidence, history: recent, complete: (msgs, o) => complete(msgs, false, CHAT_MODEL.id, o?.maxTokens || 300, signal) });
    if (verdict.usage) bill(usage, { usage: verdict.usage });
    if (!verdict.pass && !shouldStop() && left() > 135000 && usage.costUsd < (params.budgetUsd ?? Infinity) * 0.6) {
      onStatus("Improving the answer…");
      const retry = await runTurn({ ...params, routed, feedback: verdict.problems.join(" "), deadlineAt: started + 175000 });
      if (!retry.failed && retry.answer) return { ...retry, ms: Date.now() - started, orchestrated: { skills: routed.skills, retried: true, problems: verdict.problems } };
    }
    return { ...out, ms: Date.now() - started, orchestrated: { skills: routed.skills, verified: verdict.pass } };
  }
  return { ...out, ms: Date.now() - started, orchestrated: { skills: routed.skills } };
}
