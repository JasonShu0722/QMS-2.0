INSERT INTO permissions (id, code, name) VALUES
  (gen_random_uuid(), 'material-defects:ledger:read', '查看物料不良一元表'),
  (gen_random_uuid(), 'material-analysis:requests:read', '查看物料解析'),
  (gen_random_uuid(), 'material-analysis:requests:create', '发起物料解析'),
  (gen_random_uuid(), 'material-analysis:requests:handle', '办理物料解析')
ON CONFLICT (code) DO NOTHING;
