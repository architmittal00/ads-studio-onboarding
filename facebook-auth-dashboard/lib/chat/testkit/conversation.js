import { testHooks as graphHooks } from "../../facebookGraph";
import { testHooks as llmHooks } from "../llm";
import { runChatTurn } from "../engine";
import { todayIn } from "../tools";
import { makeAccount } from "./fakeMeta";
import { makeStubChat } from "./stubLlm";

// Runs a whole conversation through the REAL engine (understanding, routing, tools, facts, charts, checks) against the fake ad account and the stand-in model,
// carrying state between turns exactly the way pages/api/chat/send.js does (pending question, remembered items, last frame, last answer's record).
export async function runConversation({ turns, today = todayIn("Asia/Kolkata"), script = {} }) {
  const fake = makeAccount({ today });
  graphHooks.graphGet = fake.graphGet; graphHooks.graphPost = fake.graphPost;
  llmHooks.chat = makeStubChat({ script });
  try {
    const usage = { requests: 0, promptTokens: 0, completionTokens: 0, costUsd: 0 };
    let history = []; let pending = null; let lastEntities = null; let lastFrame = null; let lastProvenance = null; let lastMemory = null;
    const results = [];
    for (const turn of turns) {
      const message = typeof turn === "string" ? turn : turn.q;
      const out = await runChatTurn({ engine: "legacy", token: "test-token", accountId: fake.state.accountId, email: "test@example.com", threadId: "t1", accountFacts: [], history, pending, lastEntities, lastFrame, lastProvenance, lastMemory, message, usage, onStatus() {}, onPlan() {}, onStep() {}, onAction() {} });
      history = [...history, { role: "user", content: message }, { role: "assistant", content: String(out.answer || "").slice(0, 700) }].slice(-8);
      pending = out.pending || null;
      if (out.entities) lastEntities = out.entities;
      if (out.frame) lastFrame = out.frame;
      lastProvenance = out.provenance || lastProvenance;
      if (out.memory) lastMemory = out.memory;
      const gist = (out.blocks || []).find((b) => b.type === "gist");
      results.push({ q: message, out, text: String(out.answer || ""), intent: out.intent, blocks: (out.blocks || []).map((b) => b.type), widgets: (gist?.items || []).map((v) => v.type), card: gist?.verdict?.stat || null, hasGist: !!gist, actions: (out.blocks || []).filter((b) => b.type === "actions").length });
    }
    return { today, results, fake };
  } finally { delete graphHooks.graphGet; delete graphHooks.graphPost; delete llmHooks.chat; }
}
