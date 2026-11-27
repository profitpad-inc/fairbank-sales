-- Project Harvest views. Safe to re-run (CREATE OR REPLACE only).
-- Rules follow HubSpot dataset 815286374 "Total, equipement and parts revenue" (see HANDOFF):
--   invoiced generations (status Invoice), dated by ORDER date, from 2025-01-01;
--   revenue = line amount (price x shipped qty), minus 33 excluded product ids;
--   no GL non-revenue exclusion; parts = FTPT/LPPT/OTPT; equipment = FTHE/LPHE/OTHE/FTTK/TRLR;
--   LY YTD = last year, day of year <= today's; target = LY full x 1.1; target YTD = target x days since Jan 1 / 365.
-- "Today" is US/Eastern (HubSpot portal timezone).

CREATE TABLE IF NOT EXISTS e_sorders_deleted (
  e_sorder_id TEXT PRIMARY KEY,
  last_status TEXT,
  detected_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE VIEW v_ph_lines AS
SELECT o.e_sorder_id, o.bill_to_id, o.ship_to_id, o.order_date,
  l.line_id, l.product_id, l.ext_price AS amount, l.ext_cogs AS cogs,
  upper(btrim(coalesce(p.gl_type, ''))) AS gl_type,
  CASE
    WHEN upper(btrim(coalesce(p.gl_type, ''))) IN ('FTPT', 'LPPT', 'OTPT') THEN 'parts'
    WHEN upper(btrim(coalesce(p.gl_type, ''))) IN ('FTHE', 'LPHE', 'OTHE', 'FTTK', 'TRLR') THEN 'equipment'
    ELSE 'other'
  END AS ph_bucket
FROM e_sorders_v2 o
JOIN e_sorder_lines l ON l.e_sorder_id = o.e_sorder_id
LEFT JOIN e_products p ON p.product_id = l.product_id
WHERE o.status = 'Invoice'
  AND o.order_date >= DATE '2025-01-01'
  -- Generations deleted in Eclipse (found by the "deleted check" every 15 minutes).
  AND NOT EXISTS (SELECT 1 FROM e_sorders_deleted d WHERE d.e_sorder_id = o.e_sorder_id)
  AND (l.product_id IS NULL OR l.product_id NOT IN (10508, 71443, 86798, 144109, 88318, 99744, 15500, 17752, 15675,
    17736, 28643, 21899, 102140, 68436, 144728, 57000, 13406, 63062, 15680, 73096, 60512, 29472, 143798, 15676,
    21732, 17657, 49809, 144537, 25397, 144536, 144535, 144534, 144533));

-- Revenue per customer id, once rolled up as bill-to and once as ship-to.
CREATE OR REPLACE VIEW v_ph_revenue AS
WITH d AS (
  SELECT t.today, date_trunc('year', t.today)::date AS ty_start,
    (date_trunc('year', t.today) - interval '1 year')::date AS ly_start,
    extract(doy FROM t.today) AS today_doy
  FROM (SELECT (now() AT TIME ZONE 'America/New_York')::date AS today) t
)
SELECT
  CASE WHEN GROUPING(l.bill_to_id) = 0 THEN 'bill_to' ELSE 'ship_to' END AS key_type,
  coalesce(l.bill_to_id, l.ship_to_id) AS e_customer_id,
  round(coalesce(sum(l.amount) FILTER (WHERE l.order_date >= d.ty_start AND l.order_date <= d.today), 0), 2) AS ty_ytd,
  round(coalesce(sum(l.amount) FILTER (WHERE l.order_date >= d.ty_start AND l.order_date <= d.today AND l.ph_bucket = 'parts'), 0), 2) AS ty_ytd_parts,
  round(coalesce(sum(l.amount) FILTER (WHERE l.order_date >= d.ty_start AND l.order_date <= d.today AND l.ph_bucket = 'equipment'), 0), 2) AS ty_ytd_equipment,
  round(coalesce(sum(l.amount) FILTER (WHERE l.order_date >= d.ly_start AND l.order_date < d.ty_start AND extract(doy FROM l.order_date) <= d.today_doy), 0), 2) AS ly_ytd,
  round(coalesce(sum(l.amount) FILTER (WHERE l.order_date >= d.ly_start AND l.order_date < d.ty_start AND extract(doy FROM l.order_date) <= d.today_doy AND l.ph_bucket = 'parts'), 0), 2) AS ly_ytd_parts,
  round(coalesce(sum(l.amount) FILTER (WHERE l.order_date >= d.ly_start AND l.order_date < d.ty_start AND extract(doy FROM l.order_date) <= d.today_doy AND l.ph_bucket = 'equipment'), 0), 2) AS ly_ytd_equipment,
  round(coalesce(sum(l.amount) FILTER (WHERE l.order_date >= d.ly_start AND l.order_date < d.ty_start), 0), 2) AS ly_full,
  round(coalesce(sum(l.amount) FILTER (WHERE l.order_date >= d.ly_start AND l.order_date < d.ty_start AND l.ph_bucket = 'parts'), 0), 2) AS ly_full_parts,
  round(coalesce(sum(l.amount) FILTER (WHERE l.order_date >= d.ly_start AND l.order_date < d.ty_start AND l.ph_bucket = 'equipment'), 0), 2) AS ly_full_equipment,
  round(coalesce(sum(l.cogs) FILTER (WHERE l.order_date >= d.ty_start AND l.order_date <= d.today), 0), 2) AS ty_ytd_cogs,
  max(l.order_date) AS last_order_date,
  (d.today - d.ty_start)::numeric / 365 AS year_fraction,
  -- Added 2026-11-26 (Top Customers COGS / gross margin columns); appended so CREATE OR REPLACE VIEW works.
  round(coalesce(sum(l.cogs) FILTER (WHERE l.order_date >= d.ly_start AND l.order_date < d.ty_start AND extract(doy FROM l.order_date) <= d.today_doy), 0), 2) AS ly_ytd_cogs,
  round(coalesce(sum(l.cogs) FILTER (WHERE l.order_date >= d.ly_start AND l.order_date < d.ty_start), 0), 2) AS ly_full_cogs
FROM v_ph_lines l CROSS JOIN d
GROUP BY GROUPING SETS ((l.bill_to_id, d.today, d.ty_start, d.ly_start, d.today_doy), (l.ship_to_id, d.today, d.ty_start, d.ly_start, d.today_doy));

-- Project Harvest: stored revenue table + views on it. Safe to re-run.
-- v_ph_lines / v_ph_revenue (created by the first ph views run) do the math; ph_refresh() stores
-- v_ph_revenue in ph_revenue so the report views are fast. Refreshed by "Every 15 min" in this workflow.
CREATE TABLE IF NOT EXISTS ph_revenue (
  key_type          TEXT NOT NULL,
  e_customer_id     TEXT NOT NULL,
  ty_ytd            NUMERIC NOT NULL DEFAULT 0,
  ty_ytd_parts      NUMERIC NOT NULL DEFAULT 0,
  ty_ytd_equipment  NUMERIC NOT NULL DEFAULT 0,
  ly_ytd            NUMERIC NOT NULL DEFAULT 0,
  ly_ytd_parts      NUMERIC NOT NULL DEFAULT 0,
  ly_ytd_equipment  NUMERIC NOT NULL DEFAULT 0,
  ly_full           NUMERIC NOT NULL DEFAULT 0,
  ly_full_parts     NUMERIC NOT NULL DEFAULT 0,
  ly_full_equipment NUMERIC NOT NULL DEFAULT 0,
  ty_ytd_cogs       NUMERIC NOT NULL DEFAULT 0,
  ly_ytd_cogs       NUMERIC NOT NULL DEFAULT 0,
  ly_full_cogs      NUMERIC NOT NULL DEFAULT 0,
  last_order_date   DATE,
  refreshed_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (key_type, e_customer_id)
);

ALTER TABLE ph_revenue ADD COLUMN IF NOT EXISTS ly_ytd_cogs NUMERIC NOT NULL DEFAULT 0;
ALTER TABLE ph_revenue ADD COLUMN IF NOT EXISTS ly_full_cogs NUMERIC NOT NULL DEFAULT 0;

-- # Report totals count each order once (2026-11-26, on request: "it should just sum everything but
-- make sure to unique by e_sorder_id"): the reports list bill-tos and ship-tos, and an order sits under
-- both its bill-to and its ship-to, so the totals sum ph_orders (one row per generation, same rules
-- as v_ph_revenue) for the orders behind the listed companies, not the rows. Unrounded per order.
CREATE OR REPLACE VIEW v_ph_order_revenue AS
WITH d AS (
  SELECT t.today, date_trunc('year', t.today)::date AS ty_start,
    (date_trunc('year', t.today) - interval '1 year')::date AS ly_start,
    extract(doy FROM t.today) AS today_doy
  FROM (SELECT (now() AT TIME ZONE 'America/New_York')::date AS today) t
)
SELECT l.e_sorder_id, min(l.bill_to_id) AS bill_to_id, min(l.ship_to_id) AS ship_to_id, max(l.order_date) AS order_date,
  coalesce(sum(l.amount) FILTER (WHERE l.order_date >= d.ty_start AND l.order_date <= d.today), 0) AS ty_ytd,
  coalesce(sum(l.amount) FILTER (WHERE l.order_date >= d.ty_start AND l.order_date <= d.today AND l.ph_bucket = 'parts'), 0) AS ty_ytd_parts,
  coalesce(sum(l.amount) FILTER (WHERE l.order_date >= d.ty_start AND l.order_date <= d.today AND l.ph_bucket = 'equipment'), 0) AS ty_ytd_equipment,
  coalesce(sum(l.amount) FILTER (WHERE l.order_date >= d.ly_start AND l.order_date < d.ty_start AND extract(doy FROM l.order_date) <= d.today_doy), 0) AS ly_ytd,
  coalesce(sum(l.amount) FILTER (WHERE l.order_date >= d.ly_start AND l.order_date < d.ty_start), 0) AS ly_full,
  coalesce(sum(l.cogs) FILTER (WHERE l.order_date >= d.ty_start AND l.order_date <= d.today), 0) AS ty_ytd_cogs
FROM v_ph_lines l CROSS JOIN d
GROUP BY l.e_sorder_id;

CREATE TABLE IF NOT EXISTS ph_orders (
  e_sorder_id      TEXT PRIMARY KEY,
  bill_to_id       TEXT,
  ship_to_id       TEXT,
  order_date       DATE,
  ty_ytd           NUMERIC NOT NULL DEFAULT 0,
  ty_ytd_parts     NUMERIC NOT NULL DEFAULT 0,
  ty_ytd_equipment NUMERIC NOT NULL DEFAULT 0,
  ly_ytd           NUMERIC NOT NULL DEFAULT 0,
  ly_full          NUMERIC NOT NULL DEFAULT 0,
  ty_ytd_cogs      NUMERIC NOT NULL DEFAULT 0,
  refreshed_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ph_orders_bill_to_idx ON ph_orders (bill_to_id);
CREATE INDEX IF NOT EXISTS ph_orders_ship_to_idx ON ph_orders (ship_to_id);

-- work_mem for this function only (2026-11-27, performance): its sorts fit in memory instead of temp files.
-- Also fills ph_accounts / ph_new_customers (stored copies of v_ph_accounts / v_ph_new_customers, created
-- at the end of this file) so the reports webhook never scans the wide hs_customers table.
CREATE OR REPLACE FUNCTION ph_refresh()
RETURNS INTEGER SET work_mem = '64MB' AS $$
DECLARE n INTEGER;
BEGIN
  -- One transaction: readers keep seeing the old rows until this commits.
  DELETE FROM ph_revenue;
  INSERT INTO ph_revenue (key_type, e_customer_id, ty_ytd, ty_ytd_parts, ty_ytd_equipment, ly_ytd, ly_ytd_parts,
    ly_ytd_equipment, ly_full, ly_full_parts, ly_full_equipment, ty_ytd_cogs, ly_ytd_cogs, ly_full_cogs, last_order_date, refreshed_at)
  SELECT key_type, e_customer_id, ty_ytd, ty_ytd_parts, ty_ytd_equipment, ly_ytd, ly_ytd_parts,
    ly_ytd_equipment, ly_full, ly_full_parts, ly_full_equipment, ty_ytd_cogs, ly_ytd_cogs, ly_full_cogs, last_order_date, now()
  FROM v_ph_revenue WHERE e_customer_id IS NOT NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  DELETE FROM ph_orders;
  INSERT INTO ph_orders (e_sorder_id, bill_to_id, ship_to_id, order_date, ty_ytd, ty_ytd_parts, ty_ytd_equipment,
    ly_ytd, ly_full, ty_ytd_cogs, refreshed_at)
  SELECT e_sorder_id, bill_to_id, ship_to_id, order_date, ty_ytd, ty_ytd_parts, ty_ytd_equipment,
    ly_ytd, ly_full, ty_ytd_cogs, now()
  FROM v_ph_order_revenue;
  IF to_regclass('ph_accounts') IS NOT NULL THEN
    DELETE FROM ph_accounts;
    INSERT INTO ph_accounts SELECT * FROM v_ph_accounts;
  END IF;
  IF to_regclass('ph_new_customers') IS NOT NULL THEN
    DELETE FROM ph_new_customers;
    INSERT INTO ph_new_customers SELECT * FROM v_ph_new_customers;
  END IF;
  -- Fresh statistics, so the reports webhook's plans fit the new rows.
  IF to_regclass('ph_accounts') IS NOT NULL THEN ANALYZE ph_accounts; END IF;
  IF to_regclass('ph_new_customers') IS NOT NULL THEN ANALYZE ph_new_customers; END IF;
  ANALYZE ph_orders;
  RETURN n;
END;
$$ LANGUAGE plpgsql;

-- Joining hs_customers (owned by the "hs customers sync" workflow) by Eclipse id.
CREATE INDEX IF NOT EXISTS hs_customers_e_customer_id_idx ON hs_customers (e_customer_id);
-- # Deals on the New Customers report counts generations by bill-to or ship-to (2026-11-26).
CREATE INDEX IF NOT EXISTS e_sorders_v2_bill_to_idx ON e_sorders_v2 (bill_to_id);
CREATE INDEX IF NOT EXISTS e_sorders_v2_ship_to_idx ON e_sorders_v2 (ship_to_id);

DROP VIEW IF EXISTS v_ph_customers;
CREATE VIEW v_ph_customers AS
WITH f AS (SELECT ((now() AT TIME ZONE 'America/New_York')::date - date_trunc('year', now() AT TIME ZONE 'America/New_York')::date)::numeric / 365 AS yf)
SELECT c.hs_id, c.e_customer_id, c.name, c.city, coalesce(nullif(c.state_2char, ''), c.state) AS state,
  c.owner_id, c.billto_shipto_flag, c.ph_type, c.ph_notes, c.ph_notes_parts, c.ph_notes_equipment,
  c.scale_total, c.scale_parts, c.scale_equipment, c.open_to_team_selling, c.hs_created_at,
  (coalesce(c.ph_exclude, false) OR ';' || coalesce(c.ph_type, '') || ';' LIKE '%;Exclude from PH;%') AS ph_excluded,
  coalesce(r.ty_ytd, 0) AS ty_ytd, coalesce(r.ty_ytd_parts, 0) AS ty_ytd_parts, coalesce(r.ty_ytd_equipment, 0) AS ty_ytd_equipment,
  coalesce(r.ly_ytd, 0) AS ly_ytd, coalesce(r.ly_ytd_parts, 0) AS ly_ytd_parts, coalesce(r.ly_ytd_equipment, 0) AS ly_ytd_equipment,
  coalesce(r.ly_full, 0) AS ly_full, coalesce(r.ly_full_parts, 0) AS ly_full_parts, coalesce(r.ly_full_equipment, 0) AS ly_full_equipment,
  round(coalesce(r.ly_full, 0) * 1.1, 2) AS target_total,
  round(coalesce(r.ly_full_parts, 0) * 1.1, 2) AS target_parts,
  round(coalesce(r.ly_full_equipment, 0) * 1.1, 2) AS target_equipment,
  round(coalesce(r.ly_full, 0) * 1.1 * f.yf, 2) AS target_ytd,
  round(coalesce(r.ly_full_parts, 0) * 1.1 * f.yf, 2) AS target_ytd_parts,
  round(coalesce(r.ly_full_equipment, 0) * 1.1 * f.yf, 2) AS target_ytd_equipment,
  round(coalesce(r.ty_ytd, 0) - coalesce(r.ly_ytd, 0), 2) AS variance_ly,
  round(coalesce(r.ty_ytd, 0) - coalesce(r.ly_full, 0) * 1.1 * f.yf, 2) AS variance_target,
  coalesce(r.ty_ytd_cogs, 0) AS ty_ytd_cogs,
  coalesce(r.ly_ytd_cogs, 0) AS ly_ytd_cogs,
  coalesce(r.ly_full_cogs, 0) AS ly_full_cogs,
  r.last_order_date,
  r.refreshed_at
FROM hs_customers c
CROSS JOIN f
LEFT JOIN ph_revenue r ON r.key_type = 'bill_to' AND r.e_customer_id = c.e_customer_id
WHERE NOT coalesce(c.archived, false)
  AND c.e_customer_id IS NOT NULL
  AND coalesce(c.billto_shipto_flag, '') LIKE '%bill_to%';

-- # Prospect reports show bill-tos and ship-tos (2026-11-26, on request: "we should be showing
-- both billtos and shiptos"): same columns as v_ph_customers plus billto_shipto_flag, one row per
-- HubSpot company that is a bill-to, a ship-to or both. Revenue is the company's own: rolled up as
-- bill-to when it is one (a Bill/Ship keeps its bill-to totals, as on v_ph_customers), else as ship-to.
-- v_ph_customers (Top, Leaky) stays bill-to only so revenue is not counted twice there.
DROP VIEW IF EXISTS v_ph_accounts;
CREATE VIEW v_ph_accounts AS
WITH f AS (SELECT ((now() AT TIME ZONE 'America/New_York')::date - date_trunc('year', now() AT TIME ZONE 'America/New_York')::date)::numeric / 365 AS yf)
SELECT c.hs_id, c.e_customer_id, c.name, c.city, coalesce(nullif(c.state_2char, ''), c.state) AS state,
  c.owner_id, c.billto_shipto_flag, c.ph_type, c.ph_notes, c.ph_notes_parts, c.ph_notes_equipment,
  c.scale_total, c.scale_parts, c.scale_equipment, c.open_to_team_selling, c.hs_created_at,
  (coalesce(c.ph_exclude, false) OR ';' || coalesce(c.ph_type, '') || ';' LIKE '%;Exclude from PH;%') AS ph_excluded,
  coalesce(r.ty_ytd, 0) AS ty_ytd, coalesce(r.ty_ytd_parts, 0) AS ty_ytd_parts, coalesce(r.ty_ytd_equipment, 0) AS ty_ytd_equipment,
  coalesce(r.ly_ytd, 0) AS ly_ytd, coalesce(r.ly_ytd_parts, 0) AS ly_ytd_parts, coalesce(r.ly_ytd_equipment, 0) AS ly_ytd_equipment,
  coalesce(r.ly_full, 0) AS ly_full, coalesce(r.ly_full_parts, 0) AS ly_full_parts, coalesce(r.ly_full_equipment, 0) AS ly_full_equipment,
  round(coalesce(r.ly_full, 0) * 1.1, 2) AS target_total,
  round(coalesce(r.ly_full_parts, 0) * 1.1, 2) AS target_parts,
  round(coalesce(r.ly_full_equipment, 0) * 1.1, 2) AS target_equipment,
  round(coalesce(r.ly_full, 0) * 1.1 * f.yf, 2) AS target_ytd,
  round(coalesce(r.ly_full_parts, 0) * 1.1 * f.yf, 2) AS target_ytd_parts,
  round(coalesce(r.ly_full_equipment, 0) * 1.1 * f.yf, 2) AS target_ytd_equipment,
  round(coalesce(r.ty_ytd, 0) - coalesce(r.ly_ytd, 0), 2) AS variance_ly,
  round(coalesce(r.ty_ytd, 0) - coalesce(r.ly_full, 0) * 1.1 * f.yf, 2) AS variance_target,
  coalesce(r.ty_ytd_cogs, 0) AS ty_ytd_cogs,
  coalesce(r.ly_ytd_cogs, 0) AS ly_ytd_cogs,
  coalesce(r.ly_full_cogs, 0) AS ly_full_cogs,
  r.last_order_date,
  r.refreshed_at
FROM hs_customers c
CROSS JOIN f
LEFT JOIN ph_revenue r
  ON r.key_type = CASE WHEN coalesce(c.billto_shipto_flag, '') LIKE '%bill_to%' THEN 'bill_to' ELSE 'ship_to' END
  AND r.e_customer_id = c.e_customer_id
WHERE NOT coalesce(c.archived, false)
  AND c.e_customer_id IS NOT NULL
  AND (coalesce(c.billto_shipto_flag, '') LIKE '%bill_to%' OR coalesce(c.billto_shipto_flag, '') LIKE '%ship_to%');

DROP VIEW IF EXISTS v_ph_new_customers;
CREATE VIEW v_ph_new_customers AS
SELECT c.hs_id, c.e_customer_id, c.name, c.city, coalesce(nullif(c.state_2char, ''), c.state) AS state,
  c.owner_id, c.billto_shipto_flag, c.ph_type, c.ph_notes, c.hs_created_at, c.open_to_team_selling,
  (coalesce(c.ph_exclude, false) OR ';' || coalesce(c.ph_type, '') || ';' LIKE '%;Exclude from PH;%') AS ph_excluded,
  coalesce(rb.ty_ytd, 0) + coalesce(rs.ty_ytd, 0) AS ty_ytd
FROM hs_customers c
LEFT JOIN ph_revenue rb ON rb.key_type = 'bill_to' AND rb.e_customer_id = c.e_customer_id
LEFT JOIN ph_revenue rs ON rs.key_type = 'ship_to' AND rs.e_customer_id = c.e_customer_id
WHERE NOT coalesce(c.archived, false)
  AND c.e_customer_id IS NOT NULL
  AND (c.hs_created_at AT TIME ZONE 'America/New_York')::date >= date_trunc('year', now() AT TIME ZONE 'America/New_York')::date
  AND coalesce(rb.ty_ytd, 0) = 0 AND coalesce(rs.ty_ytd, 0) = 0;

-- # Stored report tables (2026-11-27, performance): the reports webhook reads these instead of the
-- views. Rebuilt here so their columns always match the views (this whole file runs in one
-- transaction, and ph_refresh() below fills them); ph_refresh() refreshes them every 15 minutes.
DROP TABLE IF EXISTS ph_accounts;
CREATE TABLE ph_accounts AS SELECT * FROM v_ph_accounts WITH NO DATA;
CREATE INDEX ph_accounts_owner_idx ON ph_accounts (owner_id);
DROP TABLE IF EXISTS ph_new_customers;
CREATE TABLE ph_new_customers AS SELECT * FROM v_ph_new_customers WITH NO DATA;

-- Fill it now, then check.
SELECT ph_refresh() AS ph_revenue_rows,
  (SELECT json_build_object('ty_ytd', round(sum(ty_ytd)), 'ly_ytd', round(sum(ly_ytd)), 'ly_full', round(sum(ly_full)),
     'ty_parts', round(sum(ty_ytd_parts)), 'ty_equipment', round(sum(ty_ytd_equipment)))
   FROM ph_revenue WHERE key_type = 'bill_to') AS totals_all_bill_tos;
SELECT
  (SELECT count(*) FROM ph_orders) AS ph_orders_rows,
  (SELECT round(sum(ty_ytd)) FROM ph_orders) AS ph_orders_ty_ytd,
  (SELECT count(*) FROM v_ph_customers WHERE NOT ph_excluded AND ty_ytd > 0) AS top_rows,
  (SELECT count(*) FROM v_ph_customers WHERE NOT ph_excluded AND ty_ytd < ly_ytd) AS leaky_rows,
  (SELECT count(*) FROM v_ph_accounts WHERE NOT ph_excluded AND ';' || coalesce(ph_type, '') || ';' LIKE '%;Equipment Prospect;%') AS equipment_prospects,
  (SELECT count(*) FROM v_ph_accounts WHERE NOT ph_excluded AND ';' || coalesce(ph_type, '') || ';' LIKE '%;Parts Prospect;%') AS parts_prospects,
  (SELECT count(*) FROM v_ph_new_customers WHERE NOT ph_excluded) AS new_customers,
  (SELECT json_agg(x) FROM (SELECT e_customer_id, name, ty_ytd, ly_ytd, ly_full, target_ytd, variance_ly FROM v_ph_customers WHERE NOT ph_excluded ORDER BY ty_ytd DESC LIMIT 5) x) AS top5;
