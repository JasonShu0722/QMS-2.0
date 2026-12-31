-- 仅处理在办解析与唯一来源明细的差异。保留申请快照、历史复核人和业务事件，不代替用户签名。
WITH active AS (
  SELECT id, organization_id, source_domain, source_id, material_object_id, assignee_user_id
  FROM material_analyses
  WHERE deleted_at IS NULL AND status IN ('PENDING', 'IN_ANALYSIS') AND source_domain IN ('PROCESS', 'CUSTOMER')
), customer_items AS (
  SELECT c.organization_id, c.id, m.item, m.ordinality, lower(m.item->>'id') AS material_id,
    count(*) OVER (PARTITION BY c.organization_id, c.id, lower(m.item->>'id')) AS matches
  FROM customer_quality_complaints c
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c.ledger_maintenance->'materials') = 'array'
    THEN c.ledger_maintenance->'materials' ELSE '[]'::jsonb END) WITH ORDINALITY m(item, ordinality)
  WHERE c.deleted_at IS NULL AND c.archived_at IS NULL AND c.status <> 'ARCHIVED' AND EXISTS (
    SELECT 1 FROM active a WHERE a.source_domain = 'CUSTOMER' AND a.organization_id = c.organization_id AND a.source_id = c.id
  )
), links AS (
  SELECT a.*, m.sqe_user_id::text AS source_sqe
  FROM active a
  JOIN process_defects d ON d.organization_id = a.organization_id AND d.id = a.source_id AND d.archived_at IS NULL
  JOIN process_defect_material_items m ON m.organization_id = d.organization_id AND m.defect_id = d.id
    AND m.id = a.material_object_id AND m.removed_at IS NULL
  WHERE a.source_domain = 'PROCESS' AND m.sqe_user_id IS DISTINCT FROM a.assignee_user_id
  UNION ALL
  SELECT a.*, lower(m.item->>'responsibleSqeId')
  FROM active a JOIN customer_items m ON m.organization_id = a.organization_id AND m.id = a.source_id
    AND m.material_id = a.material_object_id::text AND m.matches = 1
  WHERE a.source_domain = 'CUSTOMER' AND lower(m.item->>'responsibleSqeId') IS DISTINCT FROM a.assignee_user_id::text
), candidates AS (
  SELECT DISTINCT l.organization_id, u.id, u.full_name
  FROM links l JOIN users u ON u.organization_id = l.organization_id AND u.id::text IN (l.assignee_user_id::text, l.source_sqe)
  JOIN organizations o ON o.id = u.organization_id AND o.type = 'INTERNAL' AND o.status = 'ACTIVE'
    AND o.deleted_at IS NULL AND NOT o.configuration_required
  WHERE u.account_type = 'INTERNAL' AND u.status = 'ACTIVE' AND u.deleted_at IS NULL
    AND NOT u.configuration_required AND NOT u.must_change_password
), assignments AS (
  SELECT up.organization_id, up.user_id, up.position_id
  FROM candidates u JOIN user_positions up ON up.organization_id = u.organization_id AND up.user_id = u.id
  JOIN positions p ON p.organization_id = up.organization_id AND p.id = up.position_id
  LEFT JOIN departments d ON d.organization_id = p.organization_id AND d.id = p.department_id
  WHERE up.started_at <= statement_timestamp() AND (up.ended_at IS NULL OR up.ended_at > statement_timestamp())
    AND p.status = 'ACTIVE' AND p.deleted_at IS NULL AND NOT p.configuration_required
    AND (p.department_id IS NULL OR (d.status = 'ACTIVE' AND d.deleted_at IS NULL AND NOT d.configuration_required))
), memberships AS (
  SELECT ur.organization_id, ur.user_id, ur.role_id FROM candidates u JOIN user_roles ur ON ur.user_id = u.id
  UNION
  SELECT a.organization_id, a.user_id, pr.role_id FROM assignments a
  JOIN position_roles pr ON pr.organization_id = a.organization_id AND pr.position_id = a.position_id
), eligible AS (
  -- 同步遵循责任 SQE 岗位、解析查看和办理权限。制程另需台账查看权限。
  SELECT u.organization_id, u.id, u.full_name,
    bool_or(p.code IN ('platform:admin', 'process-quality:defects:read')) AS process_read
  FROM candidates u JOIN memberships m ON m.user_id = u.id
  JOIN roles r ON r.id = m.role_id AND r.archived_at IS NULL AND (r.organization_id IS NULL OR r.organization_id = m.organization_id)
  JOIN role_permissions rp ON rp.role_id = r.id JOIN permissions p ON p.id = rp.permission_id
  JOIN organizations o ON o.id = m.organization_id AND o.type = 'INTERNAL' AND o.status = 'ACTIVE'
  LEFT JOIN LATERAL (
    SELECT stages->'SQE' AS allowed FROM problem_workflow_configuration_revisions
    WHERE organization_id = u.organization_id AND scope = 'BUSINESS_PEOPLE' ORDER BY version DESC LIMIT 1
  ) config ON true
  WHERE (m.organization_id = u.organization_id OR p.code = 'platform:admin')
    AND (config.allowed IS NULL OR config.allowed = '[]'::jsonb OR EXISTS (
      SELECT 1 FROM assignments a WHERE a.user_id = u.id AND a.organization_id = u.organization_id AND config.allowed ? a.position_id::text
    ))
  GROUP BY u.organization_id, u.id, u.full_name
  HAVING bool_or(p.code = 'platform:admin') OR
    (bool_or(p.code = 'material-analysis:requests:read') AND bool_or(p.code = 'material-analysis:requests:handle'))
), resolved AS (
  -- 优先保留有效在办指派。没有有效候选人时保留原值供人工处理。
  SELECT DISTINCT ON (l.id) l.*, e.id AS sqe, coalesce(nullif(btrim(e.full_name), ''), '姓名未填写') AS sqe_name
  FROM links l JOIN eligible e ON e.organization_id = l.organization_id AND e.id::text IN (l.assignee_user_id::text, l.source_sqe)
    AND (l.source_domain <> 'PROCESS' OR e.process_read)
  ORDER BY l.id, (e.id = l.assignee_user_id) DESC NULLS LAST
), changed_process AS (
  UPDATE process_defect_material_items m SET sqe_user_id = r.sqe, updated_at = statement_timestamp()
  FROM resolved r WHERE r.source_domain = 'PROCESS' AND m.organization_id = r.organization_id
    AND m.defect_id = r.source_id AND m.id = r.material_object_id AND m.sqe_user_id IS DISTINCT FROM r.sqe
  RETURNING m.organization_id, m.defect_id
), changed_defects AS (
  UPDATE process_defects d SET version = version + 1, updated_at = statement_timestamp()
  WHERE EXISTS (SELECT 1 FROM changed_process m WHERE m.organization_id = d.organization_id AND m.defect_id = d.id)
), rebuilt AS (
  SELECT m.organization_id, m.id, jsonb_agg(CASE WHEN r.id IS NULL THEN m.item ELSE m.item ||
    jsonb_build_object('responsibleSqeId', r.sqe, 'responsibleSqeName', r.sqe_name) END ORDER BY m.ordinality) AS materials
  FROM customer_items m LEFT JOIN resolved r ON r.source_domain = 'CUSTOMER' AND r.organization_id = m.organization_id
    AND r.source_id = m.id AND r.material_object_id::text = m.material_id AND r.source_sqe IS DISTINCT FROM r.sqe::text
  GROUP BY m.organization_id, m.id HAVING count(r.id) > 0
), changed_complaints AS (
  UPDATE customer_quality_complaints c SET ledger_maintenance = jsonb_set(c.ledger_maintenance, '{materials}', b.materials),
    version = version + 1, updated_at = statement_timestamp()
  FROM rebuilt b WHERE c.organization_id = b.organization_id AND c.id = b.id
)
UPDATE material_analyses a SET assignee_user_id = r.sqe, version = version + 1, updated_at = statement_timestamp(),
  details = a.details || jsonb_build_object('sqeAlignment', jsonb_build_object('sourceSqeId', r.source_sqe,
    'assigneeUserId', r.assignee_user_id, 'resolvedSqeId', r.sqe, 'migratedAt', statement_timestamp()))
FROM resolved r WHERE a.organization_id = r.organization_id AND a.id = r.id;
