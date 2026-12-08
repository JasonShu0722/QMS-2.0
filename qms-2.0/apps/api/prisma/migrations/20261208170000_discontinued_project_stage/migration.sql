BEGIN;

ALTER TABLE component_project_records
  DROP CONSTRAINT component_project_records_stage_check,
  ADD CONSTRAINT component_project_records_stage_check CHECK (stage IN ('NEW_PRODUCT', 'MASS_PRODUCTION', 'DISCONTINUED'));

ALTER TABLE customer_quality_complaints
  DROP CONSTRAINT customer_quality_complaints_registered_stage_check,
  ADD CONSTRAINT customer_quality_complaints_registered_stage_check CHECK (registered_stage IN ('NEW_PRODUCT', 'MASS_PRODUCTION', 'DISCONTINUED'));

COMMIT;
