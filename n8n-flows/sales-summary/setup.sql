-- Sales summary setup (2026-12-09). Safe to re-run. Runs first in `sales summary: daily`.
-- sales_summary_state: the summary last written to HubSpot per company, so each run only
-- sends the companies whose text changed (user, 2026-12-09: "only update the ones that
-- have actually changed").
CREATE TABLE IF NOT EXISTS sales_summary_state (
  hs_id TEXT PRIMARY KEY,
  summary TEXT NOT NULL DEFAULT '',
  written_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- "Jan 1, 2026"
CREATE OR REPLACE FUNCTION sales_summary_date(d date) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN d IS NULL THEN NULL ELSE to_char(d, 'Mon FMDD, YYYY') END
$$;

-- A line description's product name. Eclipse descriptions are usually
-- "<code or serial>\n<name>\n<more>": when the first line is one word and a second line
-- exists, the name is the second line, else the first line. Max 80 characters.
CREATE OR REPLACE FUNCTION sales_summary_name(descr text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT left(btrim(regexp_replace(
    CASE
      WHEN btrim(split_part(t, E'\n', 2)) <> '' AND btrim(split_part(t, E'\n', 1)) !~ '\s'
        THEN split_part(t, E'\n', 2)
      ELSE split_part(t, E'\n', 1)
    END, '\s+', ' ', 'g')), 80)
  FROM (SELECT replace(btrim(coalesce(descr, '')), E'\r', '') AS t) x
$$;

-- The serial: the description's first word when it holds at least one digit
-- (user, 2026-12-09: product 2304 → LV4403TR96, 99074 → 130066). Used by
-- e-order-placement/customer-purchases.
CREATE OR REPLACE FUNCTION sales_serial(descr text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN w ~ '[0-9]' THEN w END
  FROM (SELECT (regexp_split_to_array(btrim(coalesce(descr, '')), '\s+'))[1] AS w) x
$$;
