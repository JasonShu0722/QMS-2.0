-- 正文变更与成功审计事件同事务保存，不把报告内容写入通用审计元数据。
CREATE TABLE eight_d_flow_changes (
  event_id uuid PRIMARY KEY REFERENCES audit_events(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  resource_type varchar(100) NOT NULL CHECK (resource_type IN ('ProcessEightDReport', 'CustomerEightDReport', 'NewProductEightDReport', 'SupplierEightD')),
  resource_id uuid NOT NULL,
  supplier_organization_id uuid REFERENCES organizations(id),
  details jsonb NOT NULL CHECK (jsonb_typeof(details) = 'array'),
  added uuid[] NOT NULL,
  removed uuid[] NOT NULL,
  CHECK (supplier_organization_id IS NULL OR resource_type = 'SupplierEightD')
);
CREATE INDEX eight_d_flow_changes_resource ON eight_d_flow_changes (organization_id, resource_type, resource_id);
