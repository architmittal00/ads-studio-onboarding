import { runConversation } from "./lib/chat/testkit/conversation";
import { MODELS } from "./lib/chat/testkit/scenarios";
(async () => {
  const turns = process.argv.slice(2);
  const run = await runConversation({ turns, script: MODELS.sloppy });
  for (const r of run.results) console.log(JSON.stringify({ q: r.q, intent: r.intent, text: r.text.slice(0, 110), focus: r.out.memory?.focus, items: (r.out.memory?.items || []).length, ents: r.out.entities && { level: r.out.entities.level, n: r.out.entities.items?.length }, frame: r.out.frame && r.out.frame.intent }));
})();
