ALTER TABLE problem_workflow_configuration_revisions
  DROP CONSTRAINT problem_workflow_configuration_revisions_scope_check,
  ADD CONSTRAINT problem_workflow_configuration_revisions_scope_check CHECK (scope IN ('CUSTOMER_LEDGER','CUSTOMER_EIGHT_D','INCOMING_LEDGER','INCOMING_EIGHT_D','BUSINESS_PEOPLE'));

UPDATE permissions SET name = '交接客诉质量工程师'
WHERE code = 'customer-quality:complaints:reassign' AND name = '人工交接任职已失效的客诉跟进人';
UPDATE permissions SET name = '配置物料解析责任 SQE'
WHERE code = 'material-analysis:requests:assign' AND name = '配置物料解析跟进工程师';
