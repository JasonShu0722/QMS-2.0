CREATE TABLE problem_workflow_configuration_revisions (
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
    scope TEXT NOT NULL CHECK (scope IN ('CUSTOMER_LEDGER', 'CUSTOMER_EIGHT_D', 'INCOMING_LEDGER', 'INCOMING_EIGHT_D')),
    version INTEGER NOT NULL CHECK (version > 0),
    stages JSONB NOT NULL CHECK (jsonb_typeof(stages) = 'object'),
    updated_by_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (organization_id, scope, version)
);

ALTER TABLE customer_quality_complaints
    ADD COLUMN ledger_maintenance JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(ledger_maintenance) = 'object');
