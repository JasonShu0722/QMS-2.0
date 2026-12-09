ALTER TABLE customer_eight_d_reports ADD COLUMN issue_title VARCHAR(200);

-- Incoming records already retain the description captured at issue time.
UPDATE supplier_quality_problems AS supplier
SET title = LEFT(BTRIM(supplier.defect_description), 200)
FROM supplier_eight_d_controls AS control
WHERE control.organization_id = supplier.owner_organization_id
  AND control.supplier_problem_id = supplier.id
  AND control.incoming_source_id IS NOT NULL
  AND supplier.title = BTRIM(supplier.material_code) || ' 来料不良'
  AND BTRIM(supplier.defect_description) <> '';
