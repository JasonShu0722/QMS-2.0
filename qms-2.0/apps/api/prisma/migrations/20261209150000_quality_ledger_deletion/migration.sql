ALTER TABLE customer_quality_complaints ADD COLUMN deleted_at timestamptz(3);
ALTER TABLE supplier_incoming_inspections ADD COLUMN deleted_at timestamptz(3);
ALTER TABLE supplier_incoming_defects ADD COLUMN deleted_at timestamptz(3);
ALTER TABLE supplier_key_material_requirements ADD COLUMN deleted_at timestamptz(3);
ALTER TABLE supplier_key_material_checks ADD COLUMN deleted_at timestamptz(3);
ALTER TABLE supplier_solderability_records ADD COLUMN deleted_at timestamptz(3);

ALTER TABLE supplier_key_material_requirements
  DROP CONSTRAINT supplier_key_material_require_owner_organization_id_materia_key;
CREATE UNIQUE INDEX supplier_key_material_requirements_active_material_key
  ON supplier_key_material_requirements (owner_organization_id, material_code)
  WHERE deleted_at IS NULL;

ALTER TABLE supplier_incoming_defects
  DROP CONSTRAINT supplier_incoming_defects_owner_organization_id_source_type_key;
CREATE UNIQUE INDEX supplier_incoming_defects_source_retained_key
  ON supplier_incoming_defects (owner_organization_id, source_type, source_id)
  WHERE deleted_at IS NULL OR problem_id IS NOT NULL OR legacy_problem_id IS NOT NULL;

INSERT INTO permissions(id, code, name) VALUES
  (gen_random_uuid(), 'customer-quality:complaints:delete', '删除客诉台账')
ON CONFLICT (code) DO NOTHING;
