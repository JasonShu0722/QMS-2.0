CREATE TABLE supplier_incoming_defects (
  id uuid PRIMARY KEY,
  owner_organization_id uuid NOT NULL REFERENCES organizations(id),
  source_type varchar(32) CHECK (source_type IN ('IQC', 'KEY_MATERIAL_CHECK')),
  source_id uuid,
  source_version integer CHECK (source_version > 0),
  facts jsonb NOT NULL CHECK (jsonb_typeof(facts) = 'object'),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  status varchar(16) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SUBMITTED')),
  problem_id uuid REFERENCES supplier_quality_problems(id) ON DELETE RESTRICT,
  legacy_problem_id uuid REFERENCES supplier_quality_problems(id) ON DELETE RESTRICT,
  created_by_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  submitted_at timestamptz(3),
  CHECK ((source_type IS NULL AND source_id IS NULL AND source_version IS NULL) OR (source_type IS NOT NULL AND source_id IS NOT NULL AND source_version IS NOT NULL)),
  UNIQUE (owner_organization_id, source_type, source_id)
);
CREATE INDEX supplier_incoming_defects_scope_idx ON supplier_incoming_defects(owner_organization_id, created_at DESC, id DESC);
CREATE INDEX supplier_incoming_defects_problem_idx ON supplier_incoming_defects(owner_organization_id, problem_id);

CREATE TABLE supplier_key_material_requirements (
  id uuid PRIMARY KEY,
  owner_organization_id uuid NOT NULL REFERENCES organizations(id),
  material_code varchar(100) NOT NULL CHECK (length(trim(material_code)) > 0),
  facts jsonb NOT NULL CHECK (jsonb_typeof(facts) = 'object'),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (owner_organization_id, material_code)
);

CREATE TABLE supplier_key_material_checks (
  id uuid PRIMARY KEY,
  owner_organization_id uuid NOT NULL REFERENCES organizations(id),
  material_code varchar(100) NOT NULL,
  inspection_id uuid REFERENCES supplier_incoming_inspections(id) ON DELETE RESTRICT,
  requirement_id uuid NOT NULL REFERENCES supplier_key_material_requirements(id) ON DELETE RESTRICT,
  requirement_version integer NOT NULL CHECK (requirement_version > 0),
  facts jsonb NOT NULL CHECK (jsonb_typeof(facts) = 'object'),
  status varchar(32) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'AWAITING_ASSIGNMENT', 'PENDING_REVIEW', 'SUPPLEMENT_REQUIRED', 'CONFIRMED')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX supplier_key_material_checks_scope_idx ON supplier_key_material_checks(owner_organization_id, created_at DESC, id DESC);

CREATE TABLE supplier_solderability_records (
  id uuid PRIMARY KEY,
  owner_organization_id uuid NOT NULL REFERENCES organizations(id),
  material_code varchar(100) NOT NULL CHECK (length(trim(material_code)) > 0),
  facts jsonb NOT NULL CHECK (jsonb_typeof(facts) = 'object'),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX supplier_solderability_records_scope_idx ON supplier_solderability_records(owner_organization_id, created_at DESC, id DESC);

CREATE TABLE supplier_incoming_fact_revisions (
  resource_type varchar(48) NOT NULL,
  resource_id uuid NOT NULL,
  owner_organization_id uuid NOT NULL REFERENCES organizations(id),
  version integer NOT NULL CHECK (version > 0),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  actor_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (resource_type, resource_id, version)
);

INSERT INTO permissions(id, code, name) VALUES
  (gen_random_uuid(), 'supplier-incoming:defects:read', '查看来料不良台账'),
  (gen_random_uuid(), 'supplier-incoming:defects:write', '维护来料不良台账'),
  (gen_random_uuid(), 'supplier-incoming:defects:issue', '来料不良手动发单'),
  (gen_random_uuid(), 'supplier-incoming:key-materials:read', '查看重点物料检查'),
  (gen_random_uuid(), 'supplier-incoming:key-materials:configure', '配置重点物料检查要求'),
  (gen_random_uuid(), 'supplier-incoming:key-materials:inspect', '维护重点物料检查'),
  (gen_random_uuid(), 'supplier-incoming:key-materials:review', '核对重点物料检查')
ON CONFLICT (code) DO NOTHING;
