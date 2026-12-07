WITH occupied AS (
  SELECT organization_id,
    CASE WHEN substring(report_number, 6, 2) = 'IQ' THEN 'INCOMING_EIGHT_D' ELSE 'CUSTOMER_EIGHT_D' END AS rule_code,
    substring(report_number, 10, 4) AS scope_key,
    max(right(report_number, 3)::integer) + 1 AS next_value
  FROM problem_indexes
  WHERE report_number ~ '^ZX8D-(CQ|DQ|IQ)[01]-[0-9]{2}(0[1-9]|1[0-2])-[0-9]{3}$'
  GROUP BY 1, 2, 3
)
INSERT INTO number_sequences (id, organization_id, rule_code, scope_key, next_value, version, created_at, updated_at)
SELECT gen_random_uuid(), organization_id, rule_code, scope_key, next_value, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM occupied
ON CONFLICT (organization_id, rule_code, scope_key) DO UPDATE
SET next_value = EXCLUDED.next_value, version = number_sequences.version + 1, updated_at = CURRENT_TIMESTAMP
WHERE number_sequences.next_value < EXCLUDED.next_value;
