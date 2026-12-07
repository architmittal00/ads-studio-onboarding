/** @type {import('next').NextConfig} */
const nextConfig = {
  /* config options here */
  reactStrictMode: true,
  // The chat's page-screenshot tool runs headless Chromium inside the function; keep it out of the bundle and ship its binary.
  serverExternalPackages: ["@sparticuz/chromium", "puppeteer-core"],
  outputFileTracingIncludes: { "/api/chat/send": ["./node_modules/@sparticuz/chromium/bin/**"] },
  async redirects() {
    // The Rules tab became Recommendations; keep old bookmarks and links working.
    return [{ source: "/rules", destination: "/recommendations", permanent: true }];
  },
};

export default nextConfig;
