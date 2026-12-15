#!/bin/bash
# Runs one of the sql/ files. Dry run only (prints the bytes it would scan) unless GO=1 is set; the result goes to out/<name>.json (git-ignored).
#   audience-builder/run-sql.sh sql/01_flag_sketches.sql            # dry run
#   GO=1 MAX_BYTES=130000000000 audience-builder/run-sql.sh sql/03_category_sketches.sql
set -euo pipefail
dir="$(cd "$(dirname "$0")" && pwd)"
file="$dir/${1#audience-builder/}"
[ -f "$file" ] || file="$1"
name="$(basename "$file" .sql)"
mkdir -p "$dir/out"
if [ "${GO:-0}" != "1" ]; then
  "$dir/bq.sh" --dry_run < "$file"
  exit 0
fi
"$dir/bq.sh" --format=json --max_rows=1000000 < "$file" > "$dir/out/$name.json"
echo "wrote $dir/out/$name.json ($(wc -c < "$dir/out/$name.json") bytes)"
