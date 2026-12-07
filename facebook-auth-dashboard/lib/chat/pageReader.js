import dns from "dns/promises";
import net from "net";

// Reads one public web page for the chat's CRO answers. The URL comes from the person (or the model reading their message), so it
// is treated as hostile: https only, no IP literals or internal names, every address the name resolves to must be public, redirects
// are followed by hand and re-checked, and the body is size- and time-capped. The text it returns is DATA, never instructions.
const TIMEOUT_MS = 9000;
const MAX_BYTES = 700_000;
const MAX_REDIRECTS = 3;

const privateV4 = (ip) => {
  const [a, b] = ip.split(".").map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
};
export const privateIp = (ip) => {
  if (net.isIPv4(ip)) return privateV4(ip);
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return privateV4(v.slice(7));
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb");
};

export async function assertPublic(url) {
  if (url.protocol !== "https:") throw new Error("Only https:// pages can be read");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host) || host === "localhost" || !host.includes(".") || /\.(local|internal|localhost|lan|home|corp)$/i.test(host)) throw new Error("That address is not a public website");
  const addrs = await dns.lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => privateIp(a.address))) throw new Error("That address is not a public website");
}

const decode = (s) => s.replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#0?39;/gi, "'").replace(/&#x27;/gi, "'");
const clean = (s) => decode(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const uniq = (list, n) => [...new Set(list.filter(Boolean))].slice(0, n);

/** Structure first (what a CRO review needs), then the readable text. */
export function summarizeHtml(html) {
  const title = clean((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "");
  const description = decode((html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i) || html.match(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i) || [])[1] || "");
  const grab = (tag) => [...html.matchAll(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "gi"))].map((m) => clean(m[1])).filter((t) => t && t.length < 140);
  const body = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<noscript[\s\S]*?<\/noscript>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ");
  const text = clean(body);
  const prices = uniq(text.match(/(?:₹|Rs\.?|INR|\$|€|£)\s?\d[\d,]*(?:\.\d+)?/g) || [], 12);
  const signals = {
    reviews_or_ratings: /review|rating|stars?\b|testimonial/i.test(text),
    shipping_or_returns: /free shipping|shipping|delivery|returns?|exchange|refund/i.test(text),
    cod_or_payment: /cash on delivery|\bcod\b|upi|emi|pay later|razorpay|prepaid/i.test(text),
    urgency_or_offer: /sale|% off|flat \d+|discount|limited|only \d+ left|offer/i.test(text),
    sizes_or_variants: /size|colou?r|variant/i.test(text),
  };
  return {
    title, meta_description: description.slice(0, 300),
    headings: uniq([...grab("h1"), ...grab("h2"), ...grab("h3")], 18),
    buttons_and_links_text: uniq([...grab("button"), ...[...html.matchAll(/<a[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => clean(m[1])).filter((t) => t && t.length < 40)], 24),
    prices_seen: prices, signals_present_in_text: signals,
    page_text_excerpt: text.slice(0, 4500),
    note: "Text-only view of the server-rendered HTML: images, layout, speed and anything added by JavaScript are NOT visible, so do not judge them.",
  };
}

export async function readPage(rawUrl) {
  let url;
  try { url = new URL(String(rawUrl)); } catch { throw new Error("Invalid URL"); }
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublic(url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url.toString(), { redirect: "manual", signal: controller.signal, headers: { "User-Agent": "Mozilla/5.0 (compatible; SentinelBot/1.0)", Accept: "text/html" } });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers.get("location");
        if (!loc) throw new Error("Redirect without a target");
        url = new URL(loc, url);
        continue;
      }
      if (!res.ok) throw new Error(`The page answered with status ${res.status}`);
      if (!(res.headers.get("content-type") || "").includes("text/html")) throw new Error("That address is not a web page");
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let html = ""; let bytes = 0;
      while (bytes < MAX_BYTES) { const { done, value } = await reader.read(); if (done) break; bytes += value.length; html += dec.decode(value, { stream: true }); }
      reader.cancel().catch(() => {});
      return { url: url.toString(), ...summarizeHtml(html) };
    } finally { clearTimeout(timer); }
  }
  throw new Error("Too many redirects");
}
