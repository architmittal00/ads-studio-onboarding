#!/usr/bin/env bash
# Bundles the chat tests with esbuild (no database, no network, no model) and runs them. Usage: bash scripts/chat-test.sh   (SCENARIO="name part" to run one conversation)
set -euo pipefail
cd "$(dirname "$0")/.."
STUB_DIR="$(mktemp -d)"
echo 'export const neon = () => null;' > "$STUB_DIR/neon-stub.mjs"
echo 'export {};' > "$STUB_DIR/empty-stub.mjs"
OUT=".chat-test.out.cjs"
trap 'rm -rf "$STUB_DIR" "$OUT"' EXIT
npx --yes esbuild@0.24.2 scripts/chat-test.entry.js --bundle --platform=node --format=cjs --outfile="$OUT" --log-level=error \
  --alias:@neondatabase/serverless="$STUB_DIR/neon-stub.mjs" --alias:server-only="$STUB_DIR/empty-stub.mjs" --alias:@=. --external:puppeteer-core --external:@sparticuz/chromium
node "$OUT"
