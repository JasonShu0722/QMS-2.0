UPDATE customer_quality_complaints
SET ledger_maintenance = ledger_maintenance || jsonb_build_object('analysisStatus', CASE
  WHEN NULLIF(btrim(ledger_maintenance->>'analysisCompletedOn'), '') IS NOT NULL THEN 'COMPLETED'
  WHEN NULLIF(btrim(ledger_maintenance->>'analysisUserId'), '') IS NOT NULL
    OR COALESCE(ledger_maintenance->>'analysisNotes', '') ~ '[^[:space:]]' THEN 'IN_PROGRESS'
  ELSE 'PENDING'
END)
WHERE ledger_maintenance ? 'faOpen' AND NOT (ledger_maintenance ? 'analysisStatus');
