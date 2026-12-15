#!/bin/bash
# Runs `bq` for the audience builder: the audience table's project and region, a cost cap on every query, a running spend limit
# for the whole project, and the Python that the Google Cloud CLI needs (3.11+; the system Python is too old).
# Usage: audience-builder/bq.sh [--dry_run] [--format=json] ["SELECT ..."]      (SQL as the last argument, or piped in)
# Sign in once with:  ~/google-cloud-sdk/bin/gcloud auth login   (the CLI is installed in ~/google-cloud-sdk, see README.md)
#
# SPEND LIMIT: every real run is dry-run first; if it would take the total past BUDGET_USD (default 10) it is refused and nothing
# runs. The total is kept in out/spend-ledger.tsv (bytes scanned per run, priced at a deliberately high 7.5 USD per TB).
set -euo pipefail
dir="$(cd "$(dirname "$0")" && pwd)"
export CLOUDSDK_PYTHON="${CLOUDSDK_PYTHON:-$HOME/.local/share/uv/python/cpython-3.12-macos-aarch64-none/bin/python3.12}"
MAX_BYTES="${MAX_BYTES:-20000000000}" # 20 GB per query unless a script says otherwise
BUDGET_USD="${BUDGET_USD:-10}"
USD_PER_TB=7.5
BQ="$HOME/google-cloud-sdk/bin/bq"
COMMON=(--project_id=sr-dwh-pickrr-01 --location=asia-south1)
LEDGER="$dir/out/spend-ledger.tsv"
mkdir -p "$dir/out"
# what was spent before this guard existed (measured: about 540 GB scanned), so the limit counts everything
[ -f "$LEDGER" ] || printf '2026-12-15\t560000000000\tbefore the guard (estimate)\n' > "$LEDGER"

opts=(); sql=""; dry=0
for a in "$@"; do
  case "$a" in
    --dry_run|--dry_run=true) dry=1; opts+=("$a") ;;
    --*) opts+=("$a") ;;
    *) sql="$a" ;;
  esac
done
[ -n "$sql" ] || sql="$(cat)"

if [ "$dry" = "1" ]; then
  exec "$BQ" "${COMMON[@]}" query --nouse_legacy_sql "${opts[@]}" "$sql"
fi

est="$("$BQ" "${COMMON[@]}" query --nouse_legacy_sql --dry_run "$sql" 2>&1 | grep -Eo '[0-9]+ bytes' | head -1 | grep -Eo '[0-9]+' || true)"
[ -n "$est" ] || { echo "REFUSED: could not work out what this query would scan." >&2; exit 1; }
python3 - "$LEDGER" "$est" "$BUDGET_USD" "$USD_PER_TB" <<'PY' || exit 1
import sys
ledger, est, budget, rate = sys.argv[1], int(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4])
spent = sum(int(l.split("\t")[1]) for l in open(ledger) if l.strip())
before, after = spent / 1e12 * rate, (spent + est) / 1e12 * rate
print("spend so far about $%.2f; this query about $%.2f; total after $%.2f of $%.2f" % (before, after - before, after, budget), file=sys.stderr)
if after > budget:
    print("REFUSED: this would pass the $%.0f limit. Nothing was run." % budget, file=sys.stderr)
    sys.exit(1)
PY
"$BQ" "${COMMON[@]}" query --nouse_legacy_sql --maximum_bytes_billed="$MAX_BYTES" "${opts[@]}" "$sql"
printf '%s\t%s\t%s\n' "$(date +%F)" "$est" "run" >> "$LEDGER"
