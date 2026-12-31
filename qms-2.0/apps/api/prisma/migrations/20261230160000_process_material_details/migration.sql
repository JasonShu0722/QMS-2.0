ALTER TABLE process_defect_material_items
  ADD COLUMN failure_location varchar(100),
  ADD COLUMN failure_quantity integer NOT NULL DEFAULT 1 CHECK (failure_quantity > 0),
  ADD COLUMN pcba_number varchar(200),
  ADD COLUMN pcba_confirmed boolean NOT NULL DEFAULT false;

CREATE INDEX process_material_pending_sqe_idx
  ON process_defect_material_items (organization_id, sqe_user_id, defect_id)
  WHERE removed_at IS NULL AND verification = 'UNREVIEWED' AND sqe_user_id IS NOT NULL;

UPDATE process_defect_material_items item SET pcba_number = defect.trace_code
FROM process_defects defect WHERE item.organization_id = defect.organization_id AND item.defect_id = defect.id
  AND item.removed_at IS NULL AND defect.operation_sector IN ('PCBA', '装配') AND defect.trace_code IS NOT NULL;

-- 追溯码和板块也可能由自动补全或外部采集更新。原编号继续保留，只撤销核对。
CREATE FUNCTION reset_process_pcba_confirmation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE process_defect_material_items SET pcba_confirmed = false
    WHERE organization_id = NEW.organization_id AND defect_id = NEW.id AND removed_at IS NULL AND pcba_confirmed;
  RETURN NEW;
END;
$$;
CREATE TRIGGER process_pcba_context_changed AFTER UPDATE OF operation_sector, trace_code ON process_defects
  FOR EACH ROW WHEN (OLD.operation_sector IS DISTINCT FROM NEW.operation_sector OR OLD.trace_code IS DISTINCT FROM NEW.trace_code)
  EXECUTE FUNCTION reset_process_pcba_confirmation();

-- 业务详情按台账和事件读取，审计元数据中仍只保存受控字段名。
CREATE TABLE process_defect_update_details (
  event_id uuid PRIMARY KEY REFERENCES audit_events(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL,
  defect_id uuid NOT NULL,
  changes jsonb NOT NULL,
  FOREIGN KEY (organization_id, defect_id) REFERENCES process_defects(organization_id, id) ON DELETE CASCADE
);
