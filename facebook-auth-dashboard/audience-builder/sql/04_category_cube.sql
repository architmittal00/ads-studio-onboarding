-- Exact number of people for every category x filter combination (about 573 categories x up to 72 cells).
-- With one category chosen (and any filters), the audience size is the exact sum of the matching cells.
SELECT lvl, cat, gender, high_value_shopper, prepaid_affinity, rto_risk, frequent_shoppers, COUNT(*) AS n
FROM (
  SELECT
    ID, s.lvl AS lvl, s.cat AS cat,
    ANY_VALUE(IFNULL(NULLIF(CAST(GENDER AS STRING), ''), '0')) AS gender,
    ANY_VALUE(IFNULL(HIGH_VALUE_SHOPPER, 0)) AS high_value_shopper,
    ANY_VALUE(IFNULL(PREPAID_AFFINITY, 0)) AS prepaid_affinity,
    ANY_VALUE(IFNULL(RTO_RISK, 'unknown')) AS rto_risk,
    ANY_VALUE(IFNULL(FREQUENT_SHOPPERS, 0)) AS frequent_shoppers
  FROM `sr-dwh-pickrr-01.ext_03_bi.sr_reports_pickrr_audience_data_final`,
  UNNEST(JSON_QUERY_ARRAY(RFM_BY_CATEGORY)) AS item,
  UNNEST([
    STRUCT('l1' AS lvl, JSON_VALUE(item, '$.l1_cat') AS cat),
    STRUCT('l2', JSON_VALUE(item, '$.l2_cat')),
    STRUCT('l3', JSON_VALUE(item, '$.l3_cat'))
  ]) AS s
  WHERE s.cat IS NOT NULL
  GROUP BY ID, s.lvl, s.cat
)
GROUP BY lvl, cat, gender, high_value_shopper, prepaid_affinity, rto_risk, frequent_shoppers
