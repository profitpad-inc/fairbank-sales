-- Prospecting (2026-12-09): hs_customers.prospecting_stage, from HubSpot's company
-- property `prospecting_stage`. A trigger fills it from props, like setup coordinates and
-- setup source, so hs_customers_upsert() stays as it is. Safe to re-run.
--
-- Live since 2026-12-09 as node `setup prospecting` in `hs customers sync` (cqgb1t1fk4tKso0K),
-- after `setup source`, without the backfill UPDATE below (the sync fills new stages).
ALTER TABLE hs_customers
  ADD COLUMN IF NOT EXISTS prospecting_stage TEXT;
CREATE OR REPLACE FUNCTION hs_customers_set_prospecting()
RETURNS TRIGGER AS $$
BEGIN
  NEW.prospecting_stage = NULLIF(btrim(NEW.props->>'prospecting_stage'), '');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_hs_customers_prospecting ON hs_customers;
CREATE TRIGGER trg_hs_customers_prospecting BEFORE INSERT OR UPDATE ON hs_customers
FOR EACH ROW EXECUTE FUNCTION hs_customers_set_prospecting();
-- Backfill from what props already holds (empty until the sync asks for the property).
UPDATE hs_customers SET prospecting_stage = NULLIF(btrim(props->>'prospecting_stage'), '')
WHERE prospecting_stage IS DISTINCT FROM NULLIF(btrim(props->>'prospecting_stage'), '');
CREATE INDEX IF NOT EXISTS hs_customers_prospecting_idx ON hs_customers (prospecting_stage) WHERE prospecting_stage IS NOT NULL;
SELECT prospecting_stage, count(*) FROM hs_customers WHERE NOT archived GROUP BY 1 ORDER BY 2 DESC;
