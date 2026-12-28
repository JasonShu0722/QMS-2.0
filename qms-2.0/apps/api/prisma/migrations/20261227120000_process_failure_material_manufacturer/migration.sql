ALTER TABLE process_defect_material_items ADD COLUMN manufacturer VARCHAR(240);

COMMENT ON COLUMN process_defect_material_items.manufacturer IS 'NULL: not maintained; empty string: explicitly cleared';
