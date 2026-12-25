BEGIN;

CREATE TEMP TABLE customer_rma_backfill ON COMMIT DROP AS
SELECT id, organization_id, to_char(created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY') AS business_year,
       row_number() OVER (PARTITION BY organization_id, to_char(created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY') ORDER BY created_at, id) AS sequence
FROM customer_quality_complaints;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM customer_rma_backfill WHERE sequence > 9999) THEN
    RAISE EXCEPTION 'RMA annual numbering capacity exceeded for an existing organization';
  END IF;
END $$;

UPDATE customer_quality_complaints AS complaint
SET complaint_number = 'ZX-RMA-' || backfill.business_year || lpad(backfill.sequence::text, 4, '0')
FROM customer_rma_backfill AS backfill
WHERE complaint.id = backfill.id AND complaint.organization_id = backfill.organization_id;

INSERT INTO number_sequences (id, organization_id, rule_code, scope_key, next_value, version, created_at, updated_at)
SELECT gen_random_uuid(), organization_id, 'CUSTOMER_RMA', business_year, max(sequence) + 1, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM customer_rma_backfill GROUP BY organization_id, business_year
ON CONFLICT (organization_id, rule_code, scope_key) DO UPDATE
SET next_value = GREATEST(EXCLUDED.next_value, number_sequences.next_value), version = number_sequences.version + 1, updated_at = CURRENT_TIMESTAMP;

UPDATE customer_quality_complaints AS complaint
SET ledger_maintenance = complaint.ledger_maintenance || jsonb_build_object(
  'faOpen', true,
  'materials', CASE WHEN NULLIF(btrim(complaint.ledger_maintenance->>'materialCode'), '') IS NULL THEN '[]'::jsonb
  ELSE jsonb_build_array(jsonb_build_object(
    'id', complaint.id, 'materialCode', complaint.ledger_maintenance->>'materialCode', 'materialName', complaint.ledger_maintenance->>'materialName',
    'supplierProfileId', complaint.ledger_maintenance->>'supplierProfileId', 'supplierName', complaint.ledger_maintenance->>'supplierName',
    'failurePosition', NULL, 'notes', NULL
  )) END
)
WHERE complaint.ledger_maintenance->>'analysisUserId' IS NOT NULL
   OR NULLIF(btrim(complaint.ledger_maintenance->>'analysisNotes'), '') IS NOT NULL
   OR complaint.ledger_maintenance->>'analysisCompletedOn' IS NOT NULL
   OR NULLIF(btrim(complaint.ledger_maintenance->>'materialCode'), '') IS NOT NULL
   OR complaint.ledger_maintenance->>'supplierProfileId' IS NOT NULL
   OR EXISTS (SELECT 1 FROM material_analyses WHERE material_analyses.organization_id = complaint.organization_id
     AND material_analyses.source_domain = 'CUSTOMER' AND material_analyses.source_id = complaint.id);

COMMIT;
