ALTER TABLE process_defects ADD COLUMN analysis_revision integer NOT NULL DEFAULT 0;
ALTER TABLE supplier_incoming_defects ADD COLUMN analysis_revision integer NOT NULL DEFAULT 0;

CREATE FUNCTION bump_process_analysis_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.analysis_progress IS DISTINCT FROM OLD.analysis_progress
    OR NEW.responsibility_category IS DISTINCT FROM OLD.responsibility_category THEN
    NEW.analysis_revision := OLD.analysis_revision + 1;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER process_analysis_revision BEFORE UPDATE OF analysis_progress, responsibility_category ON process_defects
FOR EACH ROW EXECUTE FUNCTION bump_process_analysis_revision();

CREATE FUNCTION bump_incoming_analysis_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.facts->'materialCode', NEW.facts->'profileId', NEW.facts->'incomingBatch', NEW.facts->'defectDescription', NEW.facts->'reelCode')
    IS DISTINCT FROM ROW(OLD.facts->'materialCode', OLD.facts->'profileId', OLD.facts->'incomingBatch', OLD.facts->'defectDescription', OLD.facts->'reelCode') THEN
    NEW.analysis_revision := OLD.analysis_revision + 1;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER incoming_analysis_revision BEFORE UPDATE OF facts ON supplier_incoming_defects
FOR EACH ROW EXECUTE FUNCTION bump_incoming_analysis_revision();
