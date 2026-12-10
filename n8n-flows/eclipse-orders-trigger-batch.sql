-- e_sorders: refresh e_sorders_v2 / e_sorder_lines once per statement instead of once per row
-- (2026-12-10, on request: "yes, change the trigger to run once per batch").
-- Why: the per-row trigger trg_e_sorders_after_write called e_refresh_current(ARRAY[one id])
-- for every row, about 38 ms each, so the 2020 backfill crawled (one month = thousands of
-- generations). Same work, one set-based e_refresh_current(ids) per INSERT / UPDATE statement.
-- Statement triggers with transition tables need one trigger per event, hence two.
-- The per-row triggers set_e_sorders_row_updated_at and trg_e_sorders_undelete are unchanged.
-- Safe to re-run. Rollback: see the bottom of this file.
SET lock_timeout = '15s';

CREATE OR REPLACE FUNCTION e_sorders_after_write_stmt()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
DECLARE ids TEXT[];
BEGIN
  SELECT array_agg(DISTINCT e_sorder_id) INTO ids FROM new_rows;
  IF ids IS NOT NULL THEN  -- e_refresh_current(NULL) would refresh every order
    BEGIN
      PERFORM e_refresh_current(ids);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'e_refresh_current(% ids) failed: %', cardinality(ids), SQLERRM;
    END;
  END IF;
  RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_e_sorders_after_write ON e_sorders;
DROP TRIGGER IF EXISTS trg_e_sorders_after_insert ON e_sorders;
DROP TRIGGER IF EXISTS trg_e_sorders_after_update ON e_sorders;
CREATE TRIGGER trg_e_sorders_after_insert AFTER INSERT ON e_sorders
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION e_sorders_after_write_stmt();
CREATE TRIGGER trg_e_sorders_after_update AFTER UPDATE ON e_sorders
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION e_sorders_after_write_stmt();

SELECT json_agg(pg_get_triggerdef(t.oid)) AS triggers
FROM pg_trigger t WHERE t.tgrelid = 'e_sorders'::regclass AND NOT t.tgisinternal;

-- Rollback (back to the per-row trigger; e_sorders_after_write() is kept):
-- DROP TRIGGER IF EXISTS trg_e_sorders_after_insert ON e_sorders;
-- DROP TRIGGER IF EXISTS trg_e_sorders_after_update ON e_sorders;
-- CREATE TRIGGER trg_e_sorders_after_write AFTER INSERT OR UPDATE ON public.e_sorders
--   FOR EACH ROW EXECUTE FUNCTION e_sorders_after_write();
