INSERT INTO permissions (id, code, name) VALUES
  (gen_random_uuid(), 'customer-quality:issues:maintain', '维护客户问题报告'),
  (gen_random_uuid(), 'process-quality:issues:maintain', '维护制程问题报告'),
  (gen_random_uuid(), 'supplier-incoming:issues:maintain', '维护来料问题报告')
ON CONFLICT (code) DO NOTHING;
