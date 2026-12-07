ALTER TABLE supplier_quality_problems ALTER COLUMN created_by_id DROP NOT NULL;
ALTER TABLE supplier_response_drafts ALTER COLUMN updated_by_id DROP NOT NULL;
ALTER TABLE supplier_eight_d_controls ALTER COLUMN updated_by DROP NOT NULL;
ALTER TABLE workflow_mutations ALTER COLUMN actor_user_id DROP NOT NULL;
CREATE UNIQUE INDEX workflow_mutations_system_key ON workflow_mutations(organization_id, key) WHERE actor_user_id IS NULL;
ALTER TABLE workflow_mutations ADD CONSTRAINT workflow_mutations_system_start_only CHECK (actor_user_id IS NOT NULL OR action = 'START');
