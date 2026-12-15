-- Sketches for the five filters (and "everyone"): per value, the exact number of people and the 4,097 smallest hashes of the person key.
-- The person key is ID (one row per person in this table). The same hash is used by every sketch: that is what makes intersections work.
-- Meaning of the columns: gender 1 = male, 2 = female, anything empty = 0 (undefined).
WITH base AS (
  SELECT
    FARM_FINGERPRINT(CAST(ID AS STRING)) AS h,
    IFNULL(NULLIF(CAST(GENDER AS STRING), ''), '0') AS gender,
    IFNULL(HIGH_VALUE_SHOPPER, 0) AS high_value_shopper,
    IFNULL(PREPAID_AFFINITY, 0) AS prepaid_affinity,
    IFNULL(FREQUENT_SHOPPERS, 0) AS frequent_shoppers,
    IFNULL(RTO_RISK, 'unknown') AS rto_risk
  FROM `sr-dwh-pickrr-01.ext_03_bi.sr_reports_pickrr_audience_data_final`
)
SELECT s.dim, s.val, COUNT(*) AS n, ARRAY_AGG(h ORDER BY h LIMIT 4097) AS hashes
FROM base,
UNNEST([
  STRUCT('gender' AS dim, gender AS val),
  STRUCT('high_value_shopper', CAST(high_value_shopper AS STRING)),
  STRUCT('prepaid_affinity', CAST(prepaid_affinity AS STRING)),
  STRUCT('frequent_shoppers', CAST(frequent_shoppers AS STRING)),
  STRUCT('rto_risk', rto_risk),
  STRUCT('all', 'all')
]) AS s
GROUP BY s.dim, s.val
