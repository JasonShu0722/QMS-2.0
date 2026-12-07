CREATE TABLE supplier_incoming_issue_settings (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT true,
  professional_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  version integer NOT NULL CHECK (version > 0),
  updated_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
