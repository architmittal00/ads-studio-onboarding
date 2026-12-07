import dns from "dns/promises";
import net from "net";
import { assertPublic, privateIp } from "./pageReader";

// Takes phone and desktop screenshots of one public page with headless Chromium (on Vercel via @sparticuz/chromium, locally via
// the Chrome on the machine). The page is hostile input: the first URL and EVERY request the page makes (redirects, images, scripts)
// must resolve to public addresses over http(s); total time is capped; the browser is always closed.
const TOTAL_MS = 45000;

const DEVICES = [
  { name: "mobile", width: 390, height: 844, scale: 1.5, mobile: true, maxHeight: 2400, ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1" },
  { name: "desktop", width: 1366, height: 850, scale: 1, mobile: false, maxHeight: 1700, ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36" },
];

async function launch() {
  const puppeteer = (await import("puppeteer-core")).default;
  if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) {
    const chromium = (await import("@sparticuz/chromium")).default;
    return puppeteer.launch({ args: chromium.args, executablePath: await chromium.executablePath(), headless: "shell" });
  }
  return puppeteer.launch({ executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true, args: ["--no-sandbox"] });
}

const hostOk = new Map();
async function safeHost(host) {
  if (hostOk.has(host)) return hostOk.get(host);
  const ok = (async () => {
    try {
      if (net.isIP(host)) return !privateIp(host);
      if (host === "localhost" || !host.includes(".")) return false;
      const addrs = await dns.lookup(host, { all: true });
      return addrs.length > 0 && addrs.every((a) => !privateIp(a.address));
    } catch { return false; }
  })();
  hostOk.set(host, ok);
  return ok;
}

async function shoot(browser, dev, url) {
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: dev.width, height: dev.height, deviceScaleFactor: dev.scale, isMobile: dev.mobile, hasTouch: dev.mobile });
    await page.setUserAgent(dev.ua);
    await page.setRequestInterception(true);
    page.on("dialog", (d) => d.dismiss().catch(() => {}));
    page.on("request", async (req) => {
      try {
        const u = new URL(req.url());
        if (u.protocol === "data:" || u.protocol === "blob:" || u.protocol === "about:") return req.continue();
        if ((u.protocol === "https:" || u.protocol === "http:") && (await safeHost(u.hostname))) return req.continue();
        return req.abort("blockedbyclient");
      } catch { try { await req.abort("failed"); } catch { /* already handled */ } }
    });
    await page.goto(url, { waitUntil: "networkidle2", timeout: 20000 }).catch(() => {}); // heavy stores never go idle: shoot what loaded
    // walk down the page so lazy images load, then back to the top
    await page.evaluate(async () => { const h = Math.min(document.documentElement.scrollHeight, 6000); for (let y = 0; y < h; y += 700) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 120)); } window.scrollTo(0, 0); }).catch(() => {});
    await new Promise((r) => setTimeout(r, 600));
    const full = await page.evaluate(() => document.documentElement.scrollHeight).catch(() => dev.height);
    const height = Math.max(dev.height, Math.min(full, dev.maxHeight));
    const buf = await page.screenshot({ type: "jpeg", quality: 70, clip: { x: 0, y: 0, width: dev.width, height }, captureBeyondViewport: true });
    return { device: dev.name, mime: "image/jpeg", buffer: Buffer.from(buf), width: dev.width, height, truncated: full > dev.maxHeight, title: await page.title().catch(() => "") };
  } finally { await page.close().catch(() => {}); }
}

/** -> [{device, buffer, width, height, truncated}] (a device whose shot failed is left out) */
export async function capturePage(rawUrl) {
  const url = new URL(String(rawUrl));
  await assertPublic(url);
  const browser = await launch();
  const timer = setTimeout(() => browser.close().catch(() => {}), TOTAL_MS);
  try {
    const shots = await Promise.all(DEVICES.map((d) => shoot(browser, d, url.toString()).catch((e) => { console.error("screenshot failed:", d.name, e?.message); return null; })));
    return shots.filter(Boolean);
  } finally {
    clearTimeout(timer);
    await browser.close().catch(() => {});
  }
}
