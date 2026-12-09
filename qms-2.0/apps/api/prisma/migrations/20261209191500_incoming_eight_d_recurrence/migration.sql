ALTER TABLE supplier_eight_d_controls
  ADD COLUMN incoming_recurrence TEXT,
  ADD COLUMN incoming_recurrence_reason VARCHAR(2000),
  ADD CONSTRAINT supplier_eight_d_incoming_recurrence_valid CHECK (
    (incoming_recurrence IS NULL AND incoming_recurrence_reason IS NULL)
    OR (incoming_source_id IS NOT NULL AND incoming_recurrence IS NOT NULL
        AND incoming_recurrence IN ('RECURRENCE', 'NOT_RECURRENCE'))
  );
