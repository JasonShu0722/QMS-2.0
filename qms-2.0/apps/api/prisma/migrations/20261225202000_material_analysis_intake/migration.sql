BEGIN;

ALTER TABLE material_analyses
  ALTER COLUMN supplier_id DROP NOT NULL,
  ALTER COLUMN assignee_user_id DROP NOT NULL,
  ALTER COLUMN due_on DROP NOT NULL;

UPDATE material_analyses AS analysis
SET source_snapshot = analysis.source_snapshot || jsonb_build_object(
  'originalSourceLabel', analysis.source_snapshot->'sourceLabel',
  'sourceLabel', replace(complaint.complaint_number, 'ZX-RMA-', 'ZX-FA-'))
FROM customer_quality_complaints AS complaint
WHERE analysis.source_domain = 'CUSTOMER'
  AND analysis.organization_id = complaint.organization_id
  AND analysis.source_id = complaint.id;

COMMIT;
