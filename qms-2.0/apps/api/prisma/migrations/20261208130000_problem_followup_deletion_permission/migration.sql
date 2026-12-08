INSERT INTO permissions(id, code, name) VALUES
  (gen_random_uuid(), 'problem-index:followup:delete', '删除问题跟进记录')
ON CONFLICT (code) DO NOTHING;
