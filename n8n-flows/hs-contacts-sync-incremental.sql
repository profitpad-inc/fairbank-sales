-- hs contacts sync (CoD2JFx22F6Qm2bA): incremental every 15 min plus a nightly
-- full sweep (2026-12-10, on request: speed audit B1). Saved as an unpublished
-- draft; ops in archive/ops/hs-contacts-sync-incremental.ops.json (moved there
-- 2026-12-10 (on request), with hs-contacts-sync-incremental-fixes.ops.json).
--
-- Nothing here has to be run before publishing. The watermark lives in the
-- existing fairbank_sales_settings table (setting_id 'hs_contacts_sync'), and
-- the flow's finish node creates that row on its first run. With no row yet,
-- "read watermark" starts from the newest hs_contacts.hs_modified_at minus 5
-- minutes. The queries below are for checking, plus an optional seed.
--
-- Row shape: data = {
--   since:            ISO time the next incremental search starts from
--                     (lastmodifieddate >= since),
--   last_incremental: { run_id, mode, run_started_at, since, since_source,
--                       next_since, capped, stuck, hubspot_pages,
--                       hubspot_total, contacts, seen, archived_now, finished_at },
--   last_full:        the same fields for the last nightly or manual sweep
-- }

-- Optional seed (only if you want to pick the start point yourself; the flow
-- does the same on its own). Does nothing if the row already exists.
INSERT INTO fairbank_sales_settings (setting_id, data)
SELECT 'hs_contacts_sync', jsonb_build_object('since',
  to_char((max(hs_modified_at) - interval '5 minutes') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
FROM hs_contacts
HAVING max(hs_modified_at) IS NOT NULL
ON CONFLICT (setting_id) DO NOTHING;

-- Check after publishing.
SELECT data->>'since' AS since,
  data->'last_incremental' AS last_incremental,
  data->'last_full' AS last_full,
  row_updated_at
FROM fairbank_sales_settings WHERE setting_id = 'hs_contacts_sync';

-- Node "read watermark" (Every 15 min):
-- Incremental watermark (2026-12-10, on request: speed audit B1, incremental
-- sync). The since saved in fairbank_sales_settings row hs_contacts_sync by
-- the last good run; with no saved since, the newest hs_modified_at minus 5
-- minutes; with an empty table, the epoch (the search then reads 10,000
-- contacts per run until it catches up).
WITH saved AS (
  SELECT NULLIF(data->>'since', '')::timestamptz AS since
  FROM fairbank_sales_settings WHERE setting_id = 'hs_contacts_sync'
),
newest AS (SELECT max(hs_modified_at) AS m FROM hs_contacts),
pick AS (
  SELECT
    coalesce((SELECT since FROM saved), (SELECT m FROM newest) - interval '5 minutes', 'epoch'::timestamptz) AS since,
    CASE WHEN (SELECT since FROM saved) IS NOT NULL THEN 'saved'
      WHEN (SELECT m FROM newest) IS NOT NULL THEN 'newest hs_modified_at'
      ELSE 'epoch' END AS since_source
)
SELECT
  to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS run_started_at,
  'incremental' AS mode,
  to_char(since AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS since,
  floor(extract(epoch FROM since) * 1000)::bigint::text AS since_ms,
  since_source
FROM pick;

-- Node "start full sweep" (Nightly 2 AM, Run setup and load):
-- Full sweep start (2026-12-10, on request: nightly full sweep). Contacts not
-- seen since this moment are marked archived at the end, but only if the
-- sweep read every page.
SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS run_started_at, 'full' AS mode;

-- Node "mark archived and check" (both paths; an n8n expression, the {{ }} part is filled in by n8n):
-- Finish (2026-12-10, on request: incremental sync plus a nightly sweep).
-- Values, in order: run id, mode (full or incremental), sweep complete (true
-- only when the full sweep read every page), run start (DB time), next
-- incremental since (ISO; empty for the full sweep). Run info is the JSON
-- below.
-- Full sweep, and only when it read every page: contacts not seen since the
-- sweep started are gone from HubSpot (deleted or merged), so they are marked
-- archived. last_seen_at, not last_run, so a contact an incremental run wrote
-- while the sweep ran is not archived. Still only when this run saw at least
-- half of the live contacts, so a short HubSpot answer can never archive
-- everyone. Incremental runs never mark anything archived.
-- Watermark: an incremental run saves its next since in fairbank_sales_settings
-- row hs_contacts_sync; a complete sweep moves since up to its start minus 5
-- minutes (never back), so a backlog it already covered is skipped.
WITH seen AS (SELECT count(*) AS n FROM hs_contacts WHERE last_run = $1::text),
live AS (SELECT count(*) AS n FROM hs_contacts WHERE NOT archived),
arch AS (
  UPDATE hs_contacts SET archived = true
  WHERE $2::text = 'full' AND $3::text = 'true'
    AND NOT archived AND last_seen_at < $4::timestamptz
    AND (SELECT n FROM seen) * 2 >= (SELECT n FROM live)
  RETURNING 1
),
info AS (
  SELECT $hsinfo${{ JSON.stringify((() => { const t = $('to pages').first().json; return { "mode": t.mode, "run_started_at": t.run_started_at, "since": t.since, "since_source": t.since_source, "next_since": t.next_since, "capped": t.capped, "stuck": t.stuck, "hubspot_pages": t.hubspot_pages, "hubspot_total": t.hubspot_total, "contacts": t.total }; })()) }}$hsinfo$::jsonb
    || jsonb_build_object('run_id', $1::text, 'seen', (SELECT n FROM seen), 'archived_now', (SELECT count(*) FROM arch), 'finished_at', now()) AS j
),
cur AS (
  SELECT NULLIF(data->>'since', '')::timestamptz AS since
  FROM fairbank_sales_settings WHERE setting_id = 'hs_contacts_sync'
),
newdata AS (
  SELECT CASE
    WHEN $2::text = 'incremental' THEN jsonb_build_object('since', $5::text, 'last_incremental', (SELECT j FROM info))
    WHEN $3::text = 'true' AND (SELECT n FROM seen) * 2 >= (SELECT n FROM live) THEN jsonb_build_object(
      'since', to_char(greatest(coalesce((SELECT since FROM cur), '-infinity'::timestamptz), $4::timestamptz - interval '5 minutes') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'last_full', (SELECT j FROM info))
    ELSE jsonb_build_object('last_full', (SELECT j FROM info)) END AS d
),
state AS (
  INSERT INTO fairbank_sales_settings (setting_id, data)
  SELECT 'hs_contacts_sync', d FROM newdata
  ON CONFLICT (setting_id) DO UPDATE SET data = fairbank_sales_settings.data || EXCLUDED.data
  RETURNING data
)
SELECT
  $2::text AS mode,
  (SELECT n FROM seen) AS seen_this_run,
  (SELECT count(*) FROM arch) AS archived_now,
  (SELECT data->>'since' FROM state) AS next_since,
  (SELECT count(*) FROM hs_contacts k WHERE last_run = $1::text
     AND NOT EXISTS (SELECT 1 FROM hs_contact_companies cc WHERE cc.contact_id = k.hs_id)) AS no_company,
  (SELECT coalesce(sum(email_count), 0) FROM hs_contacts WHERE last_run = $1::text) AS email_links,
  (SELECT count(*) FROM hs_contacts WHERE last_run = $1::text AND email_count > 0) AS with_emails;
