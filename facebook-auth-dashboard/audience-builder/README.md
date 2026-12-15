# Audience Builder (project notes)

Goal: a person picks audience filters in the app, sees an **estimated size**, and creates the audience through the existing BigQuery -> Meta pipeline. The app never connects to BigQuery: sizes come from files built here once in a while and uploaded to the app.

## The filters (v1)

| Filter | Values |
|---|---|
| Gender | 1 male, 2 female, 0 undefined (an empty value in the table counts as 0) |
| High value shopper | 0 / 1 |
| Prepaid affinity | 0 / 1 |
| Frequent shoppers | 0 / 1 |
| RTO risk | low / med / high |
| Category | three levels (l1 / l2 / l3, from `RFM_BY_CATEGORY`): "bought anything in it". Several categories mean "any of these". |

Filters combine with AND; several values of one filter mean "any of these". The person key is `ID` (one row per person in the audience table).

## How the size is worked out

1. **No category:** exact table of every filter combination (`sql/02_flag_cells.sql`).
2. **One category:** exact table of category x filter combinations (`sql/04_category_cube.sql`).
3. **Several categories:** the sketches (`sql/01_flag_sketches.sql`, `sql/03_category_sketches.sql`) measure how much the chosen categories overlap; that overlap is applied to the exact category counts, and the answer is shown as an estimate with a range. The range is hard bounds (at least the biggest single category, at most their sum).

Why not sketches alone: with 4,096 sample points, a narrow audience (tens of thousands of people out of a very large table) leaves only a handful of sample points, and the estimate can be 50% off. Tested against exact counts: sketches alone had a median error of about 69% on narrow multi-category audiences; the method above about 1% (every true value inside the range). Single-category and filter-only answers are exact.

Code: `lib/audience/estimate.js` (tests in `lib/chat/checks.js`).

## Build the data (about $1.5 of BigQuery per full rebuild)

The Google Cloud CLI is in `~/google-cloud-sdk` (installed with Google's own installer; the system Python is too old, so it uses a Python 3.12 from `uv`). Sign in once with `~/google-cloud-sdk/bin/gcloud auth login`.

```bash
audience-builder/run-sql.sh sql/01_flag_sketches.sql                       # dry run: prints what it would scan
GO=1 MAX_BYTES=8000000000   audience-builder/run-sql.sh sql/01_flag_sketches.sql
GO=1 MAX_BYTES=8000000000   audience-builder/run-sql.sh sql/02_flag_cells.sql
GO=1 MAX_BYTES=110000000000 audience-builder/run-sql.sh sql/03_category_sketches.sql
GO=1 MAX_BYTES=110000000000 audience-builder/run-sql.sh sql/04_category_cube.sql
python3 audience-builder/export.py                                         # packs out/ into out/export/
```

**Spend limit:** `bq.sh` dry-runs every query first and refuses one that would take the project's running total past `BUDGET_USD` (default **10**). The total is kept in `out/spend-ledger.tsv`. BigQuery bills whole columns: `RFM_BY_CATEGORY` alone is about 99 GB per scan.

## Rules for working on this data
- Aggregates only. Never select, print or commit phone numbers, emails, names or addresses.
- `out/` (query results, sketches, the ledger) is git-ignored: it is derived from customer data and stays on this machine.
- Sketches hold hashes of `ID`, never the IDs.

## Still to build
- Upload of `out/export/` to the app (protected endpoint, stored in the app's file storage) and the Audience Builder page: filter form, live estimate, "Create audience".
- "Create audience": a call to the pipeline (needs its curl, parameters and sample calls), after the person confirms. Chat gets the same two actions.
- Meta's matched size once the audience exists.
