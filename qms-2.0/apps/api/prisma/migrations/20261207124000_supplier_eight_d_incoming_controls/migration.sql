ALTER TABLE supplier_incoming_defects
  ADD CONSTRAINT supplier_incoming_defect_organization_identity UNIQUE (owner_organization_id, id);

ALTER TABLE supplier_eight_d_controls
  ADD COLUMN incoming_source_id uuid,
  ADD COLUMN incoming_source_version integer CHECK (incoming_source_version > 0),
  ADD COLUMN professional_user_id uuid,
  ADD COLUMN collaborator_user_ids uuid[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT supplier_eight_d_incoming_source_unique UNIQUE (organization_id, incoming_source_id),
  ADD CONSTRAINT supplier_eight_d_incoming_source_fkey FOREIGN KEY (organization_id, incoming_source_id)
    REFERENCES supplier_incoming_defects(owner_organization_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT supplier_eight_d_incoming_professional_fkey FOREIGN KEY (organization_id, professional_user_id)
    REFERENCES users(organization_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT supplier_eight_d_incoming_facts_check CHECK (
    (incoming_source_id IS NULL AND incoming_source_version IS NULL AND professional_user_id IS NULL AND cardinality(collaborator_user_ids) = 0)
    OR (incoming_source_id IS NOT NULL AND incoming_source_version IS NOT NULL AND professional_user_id IS NOT NULL
      AND professional_user_id <> sqe_user_id AND analysis_due_at IS NOT NULL)
  );
