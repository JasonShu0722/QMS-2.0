-- Only first-time XLSX onboarding receipts had configurationRequired set at creation.
-- Structural recovery records the affected users in immutable deletion receipts.
UPDATE users AS u
SET configuration_required = false
FROM organizations AS o
WHERE o.id = u.organization_id
  AND o.type = 'INTERNAL' AND o.status = 'ACTIVE'
  AND o.deleted_at IS NULL AND NOT o.configuration_required
  AND u.account_type = 'INTERNAL' AND u.status = 'DISABLED'
  AND u.deleted_at IS NULL AND u.configuration_required
  AND EXISTS (
    SELECT 1 FROM account_batch_rows AS r
    WHERE r.result->>'userId' = u.id::text
      AND r.result->>'status' = 'SUCCESS'
      AND r.result->'configurationRequired' = 'true'::jsonb
  )
  AND NOT EXISTS (
    SELECT 1 FROM administrative_deletions AS d
    WHERE (d.entity_kind = 'ORGANIZATION' AND (d.impact->'userIds') ? u.id::text)
       OR (d.entity_kind IN ('DEPARTMENT', 'POSITION') AND (d.impact->'unavailableUserIds') ? u.id::text)
  );
