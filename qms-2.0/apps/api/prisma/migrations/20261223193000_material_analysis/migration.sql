CREATE TABLE material_analyses (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  number varchar(100) NOT NULL,
  source_domain varchar(16) NOT NULL CHECK (source_domain IN ('PROCESS', 'CUSTOMER', 'INCOMING')),
  source_id uuid NOT NULL,
  material_object_id uuid NOT NULL,
  source_version integer NOT NULL CHECK (source_version > 0),
  source_snapshot jsonb NOT NULL,
  material_code varchar(100) NOT NULL,
  material_name varchar(240),
  material_batch varchar(200),
  supplier_id uuid NOT NULL,
  supplier_name varchar(240),
  assignee_user_id uuid NOT NULL,
  submitted_by_id uuid NOT NULL,
  status varchar(16) NOT NULL CHECK (status IN ('PENDING', 'IN_ANALYSIS', 'COMPLETED', 'REJECTED', 'WITHDRAWN', 'TERMINATED')),
  due_on date NOT NULL,
  accepted_at timestamptz(3),
  completed_at timestamptz(3),
  previous_id uuid,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz(3) NOT NULL,
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, number),
  FOREIGN KEY (organization_id, previous_id) REFERENCES material_analyses(organization_id, id) ON DELETE RESTRICT,
  CHECK ((status = 'COMPLETED') = (completed_at IS NOT NULL))
);

CREATE UNIQUE INDEX material_analyses_active_source_object_key ON material_analyses(organization_id, source_domain, source_id, material_object_id)
  WHERE status IN ('PENDING', 'IN_ANALYSIS');
CREATE INDEX material_analyses_order_idx ON material_analyses(organization_id, updated_at, id);
CREATE INDEX material_analyses_source_idx ON material_analyses(organization_id, source_domain, source_id);
CREATE INDEX material_analyses_assignee_idx ON material_analyses(organization_id, assignee_user_id, status, due_on);

CREATE TABLE material_analysis_events (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  analysis_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  action varchar(16) NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  changes jsonb NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (organization_id, analysis_id) REFERENCES material_analyses(organization_id, id) ON DELETE RESTRICT,
  UNIQUE (analysis_id, version)
);

CREATE TABLE material_analysis_source_completions (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  source_domain varchar(16) NOT NULL CHECK (source_domain IN ('PROCESS', 'INCOMING')),
  source_id uuid NOT NULL,
  source_version integer NOT NULL CHECK (source_version > 0),
  basis jsonb NOT NULL,
  conclusion text NOT NULL,
  confirmed_by_id uuid NOT NULL,
  confirmed_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (organization_id, source_domain, source_id)
);
