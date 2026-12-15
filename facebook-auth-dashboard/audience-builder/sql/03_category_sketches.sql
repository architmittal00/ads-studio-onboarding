-- Sketches for the categories at all three levels (l1 / l2 / l3): a person counts once per category however many items they have in it
-- ("people who bought anything in it"). Also returns each category's parent(s), which gives the taxonomy for free.
-- One pass over RFM_BY_CATEGORY (about 99 GB): all three levels come out of the same scan.
SELECT
  lvl, cat,
  ANY_VALUE(parent) AS parent,
  ANY_VALUE(grandparent) AS grandparent,
  COUNT(*) AS n,
  ARRAY_AGG(h ORDER BY h LIMIT 4097) AS hashes
FROM (
  SELECT ID, ANY_VALUE(FARM_FINGERPRINT(CAST(ID AS STRING))) AS h, s.lvl AS lvl, s.cat AS cat, ANY_VALUE(s.parent) AS parent, ANY_VALUE(s.grandparent) AS grandparent
  FROM `sr-dwh-pickrr-01.ext_03_bi.sr_reports_pickrr_audience_data_final`,
  UNNEST(JSON_QUERY_ARRAY(RFM_BY_CATEGORY)) AS item,
  UNNEST([
    STRUCT('l1' AS lvl, JSON_VALUE(item, '$.l1_cat') AS cat, CAST(NULL AS STRING) AS parent, CAST(NULL AS STRING) AS grandparent),
    STRUCT('l2', JSON_VALUE(item, '$.l2_cat'), JSON_VALUE(item, '$.l1_cat'), CAST(NULL AS STRING)),
    STRUCT('l3', JSON_VALUE(item, '$.l3_cat'), JSON_VALUE(item, '$.l2_cat'), JSON_VALUE(item, '$.l1_cat'))
  ]) AS s
  WHERE s.cat IS NOT NULL
  GROUP BY ID, s.lvl, s.cat
)
GROUP BY lvl, cat
