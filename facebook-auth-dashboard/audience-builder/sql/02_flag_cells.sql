-- Exact number of people for every combination of the five filters (at most 3 x 2 x 2 x 3 x 2 = 72 cells).
-- With no category chosen, the audience size is the exact sum of the matching cells.
SELECT
  IFNULL(NULLIF(CAST(GENDER AS STRING), ''), '0') AS gender,
  IFNULL(HIGH_VALUE_SHOPPER, 0) AS high_value_shopper,
  IFNULL(PREPAID_AFFINITY, 0) AS prepaid_affinity,
  IFNULL(RTO_RISK, 'unknown') AS rto_risk,
  IFNULL(FREQUENT_SHOPPERS, 0) AS frequent_shoppers,
  COUNT(*) AS n
FROM `sr-dwh-pickrr-01.ext_03_bi.sr_reports_pickrr_audience_data_final`
GROUP BY 1, 2, 3, 4, 5
