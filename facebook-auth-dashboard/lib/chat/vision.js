import { FALLBACK_MODEL } from "./models";

// A vision model looks at the page screenshots with a conversion-rate checklist. It only sees pixels: it must not guess at speed or code.
// Tried in order until one answers: a model id that this OpenRouter account cannot reach must not silently kill the review.
export const VISION_MODELS = [process.env.CHAT_VISION_MODEL_ID, "qwen/qwen2.5-vl-72b-instruct", "qwen/qwen2.5-vl-32b-instruct", "meta-llama/llama-3.2-90b-vision-instruct", "google/gemma-3-27b-it", "mistralai/pixtral-large-2411"].filter(Boolean); // open-weight only
export const VISION_MODEL = VISION_MODELS[0];

const RUBRIC = `You are a senior conversion-rate (CRO) specialist reviewing an e-commerce page from two screenshots (a phone view first, then a desktop view; both cut off after the first screens). Judge ONLY what is visible. Never comment on speed, code or anything you cannot see. Quote visible text where useful.
Check: (1) above the fold on the phone: is the product/offer, price, discount and a buy button visible without scrolling; (2) offer clarity: discounts, free-shipping/COD/payment info, urgency, are they clear or confusing; (3) trust: reviews and ratings, badges, return policy, brand credibility; (4) product information: image quality and count, size/variant selection, description, size guide; (5) friction: popups or banners covering content, crowded header, sticky bars, small text or tap targets on the phone, anything that pushes the buy button down; (6) mobile layout problems visible in the screenshot.
Reply with ONE JSON object, nothing else:
{"first_impression":"2 sentences on what a first-time visitor sees and does","strengths":["up to 3"],"findings":[{"severity":"high|medium|low","area":"short area name","what":"what you see on the page, concrete","why":"why it costs conversions","fix":"the specific change to test","device":"mobile|desktop|both"}]}
At most 8 findings, most damaging first. If a screenshot is blank or an error page, say so in first_impression and return no findings.`;

const parse = (text) => { const m = String(text || "").match(/\{[\s\S]*\}/); if (!m) return null; try { return JSON.parse(m[0]); } catch { return null; } };

async function callVision(model, content, denyTraining) {
  const res = await fetch(`${(process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1").replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    signal: AbortSignal.timeout(30000),
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "HTTP-Referer": process.env.APP_URL || "http://localhost", "X-Title": "Sentinel chat vision" },
    body: JSON.stringify({ model, messages: [{ role: "system", content: RUBRIC }, { role: "user", content }], temperature: 0.2, max_tokens: 2500, usage: { include: true }, ...(denyTraining ? { provider: { data_collection: "deny" } } : {}) }),
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = null; }
  if (!res.ok || json?.error) throw new Error(String(json?.error?.message || `HTTP ${res.status}`).slice(0, 140));
  const out = parse(json.choices?.[0]?.message?.content);
  if (!out) throw new Error("no review in the reply");
  return { out, usage: json.usage || {} };
}

export async function reviewScreens({ shots, url, context = "", bill }) {
  const content = [{ type: "text", text: `Page: ${url}\n${context ? `What we know from the ad account: ${context}\n` : ""}Screenshots follow in this order: ${shots.map((s) => s.device).join(", ")}.` }];
  for (const s of shots) content.push({ type: "image_url", image_url: { url: `data:${s.mime};base64,${s.buffer.toString("base64")}` } });
  const errors = [];
  let result = null;
  for (const model of VISION_MODELS) {
    // Screenshots of a public page carry no account data: if the privacy filter leaves no provider for a model, retry once without it.
    for (const deny of [true, false]) {
      try { result = await callVision(model, content, deny); break; }
      catch (e) {
        const msg = String(e.message || e);
        errors.push(`${model.split("/")[1]}: ${msg}`);
        if (deny && /endpoint|data policy|provider|privacy/i.test(msg)) continue;
        break;
      }
    }
    if (result) break;
  }
  if (!result) { console.error("chat vision failed:", errors.join(" | ")); throw new Error(errors.slice(-3).join(" | ").slice(0, 300)); }
  const u = result.usage;
  bill?.({ promptTokens: u.prompt_tokens || 0, completionTokens: u.completion_tokens || 0, costUsd: typeof u.cost === "number" ? u.cost : ((u.prompt_tokens || 0) * FALLBACK_MODEL.in + (u.completion_tokens || 0) * FALLBACK_MODEL.out) / 1e6 });
  const out = result.out;
  const sev = (v) => (["high", "medium", "low"].includes(String(v).toLowerCase()) ? String(v).toLowerCase() : "medium");
  const clip = (v, n) => String(v || "").slice(0, n);
  return {
    first_impression: clip(out.first_impression, 400),
    strengths: (Array.isArray(out.strengths) ? out.strengths : []).slice(0, 3).map((x) => clip(x, 160)),
    findings: (Array.isArray(out.findings) ? out.findings : []).slice(0, 8).map((f) => ({ severity: sev(f.severity), area: clip(f.area, 60), what: clip(f.what, 300), why: clip(f.why, 240), fix: clip(f.fix, 300), device: ["mobile", "desktop", "both"].includes(f.device) ? f.device : "both" })),
  };
}
