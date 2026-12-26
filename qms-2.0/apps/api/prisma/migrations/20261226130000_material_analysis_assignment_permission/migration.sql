INSERT INTO permissions (id, code, name) VALUES
  (gen_random_uuid(), 'material-analysis:requests:assign', '配置物料解析跟进工程师')
ON CONFLICT (code) DO NOTHING;
