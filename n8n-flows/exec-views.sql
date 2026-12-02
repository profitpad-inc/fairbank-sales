-- Executive Dash (HubSpot dashboard 21234379 "Executive Dash") in SQL. Safe to re-run.
-- Run by the "setup" path of workflow `executive dash db` (lzFlpbdePv4lYE8P); exec_refresh()
-- is called every 15 minutes by the same workflow. See HANDOFF "Executive Dash".
--
-- One row per generation = one HubSpot deal. Rules copied from the HubSpot reports (2026-11-26):
--   stage (Update HS Deal from Eclipse, hs_stage_lookup): Bid -> bid; the 9 open statuses -> open;
--     Invoice -> invoiced, or delivered when print status is N; Payment -> delivered; Cancel / Lost -> lost;
--     any other status gets no deal (stage NULL).
--   booked ("closed won") = open, invoiced or delivered (UNVERIFIED: HubSpot's won flags are not readable;
--     the report text says "anything past Bid that isn't Cancelled").
--   amount_excl = HubSpot amount_excluding_nonrevenue_gls = line ext_price minus lines whose product GL type
--     is one of the 30 non-revenue codes (e_gl_bucket() = 'non_revenue').
--   amount = HubSpot amount = header salesTotal.
--   was_bid: current status Bid always counts; otherwise e_order_bid_flags (2026-11-30, our own copy of HubSpot's
--     rule, per order, filled by n8n workflow `eclipse order bid flags` es9XmLh3TnSAGjY4); while an order has no
--     row there yet, exec_bid_flags (the 2026-11-26 HubSpot export, by e_sorder_id); else any stored version of any
--     generation of the order with status Bid. HubSpot's own rule (workflow GqRs1LcV1iVdu1s9):
--     status Bid, or the order's Eclipse change log mentions "bid status changed" / "status changed from .. to b"
--     / "status changed from b to"; set once, never changed.
--   region = HubSpot branch_region, from the HubSpot formula (given by the user 2026-11-26): ship branch
--     1,2,3,4,5,6,96,FAIRBANK -> plains; 7,8,9,10,12,14,15,16,17,21,22,97,98,BIGW -> west;
--     11,13,18,19,20,99 and anything else -> blank.
--   owner_id = HubSpot deal owner. HubSpot sets it with an integration we cannot read; it follows the Eclipse
--     outside salesperson (territory) code, so exec_owner_map holds code -> owner, read from HubSpot deals
--     2025-11 to 2026-11 (each code's owner on 90%+ of its deals). House accounts (*HOUSE) have no owner.

CREATE TABLE IF NOT EXISTS exec_owner_map (
  outside_salesperson TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL
);
INSERT INTO exec_owner_map (outside_salesperson, owner_id) VALUES
  ('A-F-YU-E', '485740941'), ('A-F-YU-W', '2084205625'), ('ANDDAV', '1343118045'), ('AZ-LP', '75834157'),
  ('BECCHR', '62490421'), ('C-F-FR-N', '1050338705'), ('C-F-FR-S', '76385511'), ('C-F-ST-N', '145992500'),
  ('C-F-ST-S', '1934926046'), ('CA-FT-SA', '1343118045'), ('CA-LP-N', '75834157'), ('CA-LP-S', '75834157'),
  ('CONORTH', '659390341'), ('COSOUTH', '659390341'), ('COXDAV', '75834157'), ('FULTY', '659390341'),
  ('ID-FT-N', '95565794'), ('ID-FT-S', '659399702'), ('IDAHOLP', '659587497'), ('KERJOH', '659399690'),
  ('KS-FT-NC', '659399692'), ('KS-FT-NE', '659399692'), ('KS-WEST', '659399691'), ('LINGER', '87802389'),
  ('MADKYL', '95565794'), ('MOFERT', '659390334'), ('MOTERR', '602086198'), ('NE-FT-E', '91550170'),
  ('NE-FT-W', '88554644'), ('NE-LP-E', '673808565'), ('NE-LP-W', '673808565'), ('NIXMIC', '665415024'),
  ('NIXMIC2', '665415024'), ('NV-FERT', '659399702'), ('NV-LP', '75834157'), ('NW-US', '659587497'),
  ('OK-LP', '87802389'), ('OR-FT-E', '659399702'), ('OR-FT-W', '659399700'), ('PANJOH', '602086198'),
  ('PANJOH2', '602086198'), ('ROSBRI', '574803858'), ('ROSBRI2', '574803858'), ('SD-LP-W', '673808565'),
  ('SNYBRI', '213147942'), ('STUKEL', '92166176'), ('UT-FERT', '659399702'), ('WA-FERT', '95565794'),
  ('WESTUS', '91217120'), ('WILSTE', '659399692')
ON CONFLICT (outside_salesperson) DO NOTHING;

-- "Used to be a bid" per Eclipse order (S1234567), HubSpot's rule computed here. Created and filled by
-- workflow `eclipse order bid flags` (es9XmLh3TnSAGjY4). Order level (user, 2026-11-30): every generation
-- counts as from a bid when any generation is a Bid now (how bid_now), any stored version of the order was a
-- Bid (local_history), or any single change log entry says the status went to or from B, "bid status
-- changed" or "canceled bid" (changelog). The same workflow writes the flag to HubSpot's
-- e_order_used_to_be_a_bid on every deal of the order (hs_synced_at).
-- A true flag stays true; a false one is checked again when the order's last_modified moves.
CREATE TABLE IF NOT EXISTS e_order_bid_flags (
  order_no TEXT PRIMARY KEY,
  was_bid BOOLEAN NOT NULL,
  how TEXT NOT NULL,
  order_modified TIMESTAMPTZ,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  hs_synced_at TIMESTAMPTZ
);
ALTER TABLE e_order_bid_flags ADD COLUMN IF NOT EXISTS hs_synced_at TIMESTAMPTZ;

-- Filled from the user's HubSpot export of "used to be a bid" deals (2026-11-26). Fallback only, for orders
-- e_order_bid_flags has not checked yet.
CREATE TABLE IF NOT EXISTS exec_bid_flags (
  e_sorder_id TEXT PRIMARY KEY,
  was_bid BOOLEAN NOT NULL,
  source TEXT,
  loaded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS exec_deals (
  e_sorder_id TEXT PRIMARY KEY,
  order_no TEXT NOT NULL,
  status TEXT,
  stage TEXT,
  booked BOOLEAN NOT NULL,
  print_status TEXT,
  full_invoice_id TEXT,
  order_date DATE,
  ship_date DATE,
  ship_branch TEXT,
  region TEXT,
  outside_salesperson TEXT,
  owner_id TEXT,
  was_bid BOOLEAN NOT NULL,
  amount NUMERIC NOT NULL DEFAULT 0,
  amount_excl NUMERIC NOT NULL DEFAULT 0,
  gl_types TEXT[] NOT NULL DEFAULT '{}',
  refreshed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS exec_deals_order_date_idx ON exec_deals (order_date);
CREATE INDEX IF NOT EXISTS exec_deals_ship_date_idx ON exec_deals (ship_date);

-- # Monthly summary (2026-11-27, performance): the webhook reads these few thousand rows instead of
-- all of exec_deals. One row per kind / GL / owner / region / month; sums and counts only, so any
-- owner and region filter is a plain SUM over the matching rows.
--   kind 'order': deals that were a bid or are booked, by order_date month; gl 'ALL' plus each of the
--     5 chart GL types the deal has a line in.
--   kind 'ship': booked, invoiced (full_invoice_id), print status N deals, by ship_date month; gl 'ALL'.
--   recent_date: the exact date for dates from the day before the refresh onward (NULL before that),
--     so the webhook can still tell "before today" / "up to today" exactly, even just after midnight.
CREATE TABLE IF NOT EXISTS exec_month_agg (
  kind TEXT NOT NULL,
  gl TEXT NOT NULL,
  owner_id TEXT,
  region TEXT,
  month DATE NOT NULL,
  recent_date DATE,
  n_bid_booked BIGINT NOT NULL DEFAULT 0,
  n_bid_open BIGINT NOT NULL DEFAULT 0,
  n_booked_nobid BIGINT NOT NULL DEFAULT 0,
  amt_bid NUMERIC,
  amt_bid_quote NUMERIC,
  amt_bid_booked NUMERIC,
  amt_booked NUMERIC,
  n_billed BIGINT NOT NULL DEFAULT 0,
  amt_billed NUMERIC,
  refreshed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS exec_month_agg_month_idx ON exec_month_agg (month);

-- Ever-a-Bid lookup in exec_refresh(): reads this small partial index instead of the whole e_sorders log.
CREATE INDEX IF NOT EXISTS e_sorders_bid_order_idx ON e_sorders (split_part(e_sorder_id, '.', 1)) WHERE e_status = 'Bid';

-- # Frozen months (2026-12-01, on request from Darrin via the user: "freeze the numbers at the 1st of the
-- month"). Once a month is over, its exec_month_agg rows are copied here once and never change again;
-- the webhook reads Booked and Billed (charts and the Last month booked-to-bill tile) for a frozen month
-- from here. Bids and Bid yield stay live. Earlier states can't be rebuilt, so Jan 2025 to Nov 2026 were
-- frozen with the data as of 2026-12-01 evening (user: "freeze jan 2025 to oct 2026 as well, with the
-- current data"). Each later month is frozen by the first exec_refresh() (every 15 min) at or after
-- 8:00 am US/Pacific on the 1st (user: "schedule the snapshots for 8am pst on the 1st of the month").
CREATE TABLE IF NOT EXISTS exec_month_frozen (LIKE exec_month_agg INCLUDING DEFAULTS);
ALTER TABLE exec_month_frozen ADD COLUMN IF NOT EXISTS frozen_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS exec_month_frozen_month_idx ON exec_month_frozen (month);

-- From 8:00 am US/Pacific on the 1st, copies last month from exec_month_agg into exec_month_frozen, only if
-- that month has no frozen rows yet. Returns the rows copied (0 when too early or already frozen).
CREATE OR REPLACE FUNCTION exec_freeze_last_month() RETURNS INTEGER LANGUAGE plpgsql AS $fz$
DECLARE pt TIMESTAMP := now() AT TIME ZONE 'America/Los_Angeles'; m DATE; n INTEGER;
BEGIN
  IF pt < date_trunc('month', pt) + interval '8 hours' THEN RETURN 0; END IF;
  m := (date_trunc('month', pt) - interval '1 month')::date;
  IF EXISTS (SELECT 1 FROM exec_month_frozen WHERE month = m) THEN RETURN 0; END IF;
  INSERT INTO exec_month_frozen (kind, gl, owner_id, region, month, recent_date, n_bid_booked, n_bid_open,
    n_booked_nobid, amt_bid, amt_bid_quote, amt_bid_booked, amt_booked, n_billed, amt_billed, refreshed_at, frozen_at)
  SELECT kind, gl, owner_id, region, month, recent_date, n_bid_booked, n_bid_open,
    n_booked_nobid, amt_bid, amt_bid_quote, amt_bid_booked, amt_booked, n_billed, amt_billed, refreshed_at, now()
  FROM exec_month_agg WHERE month = m;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$fz$;

-- work_mem for this function only: its joins and sorts fit in memory instead of temp files.
CREATE OR REPLACE FUNCTION exec_refresh() RETURNS INTEGER LANGUAGE plpgsql SET work_mem = '64MB' AS $fn$
DECLARE n INTEGER;
BEGIN
  CREATE TEMP TABLE exec_new ON COMMIT DROP AS
  WITH bid_orders AS (
    SELECT DISTINCT split_part(e_sorder_id, '.', 1) AS order_no FROM e_sorders WHERE e_status = 'Bid'
  ), lines AS (
    SELECT l.e_sorder_id,
      sum(l.ext_price) FILTER (WHERE e_gl_bucket(p.gl_type) IS DISTINCT FROM 'non_revenue') AS amount_excl,
      array_remove(array_agg(DISTINCT upper(btrim(p.gl_type))), NULL) AS gl_types
    FROM e_sorder_lines l LEFT JOIN e_products p ON p.product_id = l.product_id
    GROUP BY l.e_sorder_id
  ), g AS (
    SELECT o.*, split_part(o.e_sorder_id, '.', 1) AS order_no,
      CASE
        WHEN lower(o.status) = 'bid' THEN 'bid'
        WHEN lower(o.status) IN ('callwhenavailable', 'callwhencomplete', 'callwhenspecified', 'shipitemcomplete',
          'shipwhenavailable', 'shipwhencomplete', 'shipwhenspecified', 'pickupnow', 'direct') THEN 'open'
        WHEN lower(o.status) = 'invoice' AND o.print_status = 'N' THEN 'delivered'
        WHEN lower(o.status) = 'invoice' THEN 'invoiced'
        WHEN lower(o.status) IN ('payment', 'delivered') THEN 'delivered'
        WHEN lower(o.status) IN ('cancel', 'lost') THEN 'lost'
      END AS stage
    FROM e_sorders_v2 o
    WHERE (o.order_date >= DATE '2025-01-01' OR o.ship_date >= DATE '2025-01-01')
      AND NOT EXISTS (SELECT 1 FROM e_sorders_deleted d WHERE d.e_sorder_id = o.e_sorder_id)
  )
  SELECT g.e_sorder_id, g.order_no, g.status, g.stage,
    g.stage IN ('open', 'invoiced', 'delivered') AS booked,
    g.print_status, g.full_invoice_id, g.order_date, g.ship_date, btrim(g.ship_branch) AS ship_branch,
    CASE
      WHEN btrim(g.ship_branch) IN ('1', '2', '3', '4', '5', '6', '96', 'FAIRBANK') THEN 'plains'
      WHEN btrim(g.ship_branch) IN ('7', '8', '9', '10', '12', '14', '15', '16', '17', '21', '22', '97', '98', 'BIGW') THEN 'west'
    END AS region,
    g.outside_salesperson, m.owner_id,
    (lower(g.status) = 'bid' OR coalesce(ob.was_bid, f.was_bid, b.order_no IS NOT NULL)) AS was_bid,
    coalesce(g.sales_total, 0) AS amount,
    round(coalesce(ln.amount_excl, 0), 2) AS amount_excl,
    coalesce(ln.gl_types, '{}') AS gl_types,
    now() AS refreshed_at
  FROM g
  LEFT JOIN lines ln ON ln.e_sorder_id = g.e_sorder_id
  LEFT JOIN bid_orders b ON b.order_no = g.order_no
  LEFT JOIN e_order_bid_flags ob ON ob.order_no = g.order_no
  LEFT JOIN exec_bid_flags f ON f.e_sorder_id = g.e_sorder_id
  LEFT JOIN exec_owner_map m ON m.outside_salesperson = g.outside_salesperson
  WHERE g.stage IS NOT NULL;

  DELETE FROM exec_deals;
  INSERT INTO exec_deals SELECT * FROM exec_new;
  GET DIAGNOSTICS n = ROW_COUNT;

  DELETE FROM exec_month_agg;
  INSERT INTO exec_month_agg (kind, gl, owner_id, region, month, recent_date, n_bid_booked, n_bid_open, n_booked_nobid,
    amt_bid, amt_bid_quote, amt_bid_booked, amt_booked, n_billed, amt_billed, refreshed_at)
  WITH t AS (SELECT (now() AT TIME ZONE 'America/New_York')::date - 1 AS keep_from)
  SELECT 'order', g.gl, d.owner_id, d.region, date_trunc('month', d.order_date)::date,
    CASE WHEN d.order_date >= t.keep_from THEN d.order_date END,
    count(*) FILTER (WHERE d.was_bid AND d.booked), count(*) FILTER (WHERE d.was_bid AND NOT d.booked),
    count(*) FILTER (WHERE d.booked AND NOT d.was_bid),
    sum(d.amount_excl) FILTER (WHERE d.was_bid), sum(d.amount) FILTER (WHERE d.was_bid),
    sum(d.amount_excl) FILTER (WHERE d.was_bid AND d.booked), sum(d.amount_excl) FILTER (WHERE d.booked),
    0, NULL, now()
  FROM exec_new d CROSS JOIN t
  CROSS JOIN LATERAL (SELECT 'ALL'::text AS gl UNION ALL
    SELECT x FROM unnest(d.gl_types) x WHERE x IN ('FTHE', 'FTPT', 'LPHE', 'LPPT', 'TRLR')) g
  WHERE d.order_date IS NOT NULL AND (d.was_bid OR d.booked)
  GROUP BY 2, 3, 4, 5, 6
  UNION ALL
  SELECT 'ship', 'ALL', d.owner_id, d.region, date_trunc('month', d.ship_date)::date,
    CASE WHEN d.ship_date >= t.keep_from THEN d.ship_date END,
    0, 0, 0, NULL, NULL, NULL, NULL, count(*), sum(d.amount_excl), now()
  FROM exec_new d CROSS JOIN t
  WHERE d.booked AND d.full_invoice_id IS NOT NULL AND d.print_status = 'N' AND d.ship_date IS NOT NULL
  GROUP BY 3, 4, 5, 6;
  -- Fresh statistics, so the webhook's plan fits the new rows.
  ANALYZE exec_month_agg;
  -- Month-end freeze (2026-12-01): copies last month's rows into exec_month_frozen once.
  PERFORM exec_freeze_last_month();
  RETURN n;
END
$fn$;
