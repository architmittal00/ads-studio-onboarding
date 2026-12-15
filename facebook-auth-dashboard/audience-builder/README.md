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

## In the app (built)
- Page `/audience-builder` (sidebar: Audience Builder): filters, category picker, live estimated size, name, a confirmation showing the exact condition, and "Create audience". After sending, it looks for the audience in the ad account every 20 s and shows Meta's own size range once it appears.
- Admins (`AUDIENCE_ADMINS`, default archit.mittal@pickrr.com) see an upload box: pick the `audience-builder/out/export` folder after each rebuild. The data is stored in the app's database (`audience_data`; sent audiences are logged in `audience_log`).
- Server: `pages/api/audience/{options,estimate,create,status,admin-upload}.js`, logic in `lib/audience/`. The condition text is built only from values in the uploaded data (`lib/audience/conditions.js`).
- Pipeline: POST `https://ads.pickrr.com/audience/create/` (override with `AUDIENCE_PIPELINE_URL`) with `column_list` ["ENC_PHONE", "CUSTOMER_EMAIL_NON_MD5"], `conditions`, the person's Meta `access_token` (sent from the server only), `audience_name` ("SR - <account name> - <name>"), `ad_account_id`, `description` ("Audience - 15 December 2026"). It answers at once with `{"success": true, "message": "Audience creation started", "data": {"file_id": ...}}` and builds the audience in the background.
- Chat: `audience_options`, `audience_estimate` (read) and `create_audience` (write, confirmed first).

## Still to build
- A recency filter (the pipeline accepts e.g. `l1rfm.value:l2_recency > '2026-10-01'`; it needs fixed windows to be estimated).
- Re-running a build on a schedule.
