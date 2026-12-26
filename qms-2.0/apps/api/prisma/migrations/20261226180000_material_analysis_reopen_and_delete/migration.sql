BEGIN;

ALTER TABLE material_analyses ADD COLUMN deleted_at timestamptz(3);

DROP INDEX material_analyses_active_source_object_key;
CREATE UNIQUE INDEX material_analyses_active_source_object_key ON material_analyses(organization_id, source_domain, source_id, material_object_id)
  WHERE deleted_at IS NULL AND status IN ('PENDING', 'IN_ANALYSIS');

INSERT INTO permissions (id, code, name) VALUES
  (gen_random_uuid(), 'material-analysis:requests:delete', '删除物料解析单')
ON CONFLICT (code) DO NOTHING;

COMMIT;
