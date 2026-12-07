-- Dashboard (Outlook Sync, 2026-12-07): per synced user, emails sent,
-- received and unique contacts, optionally between two dates, plus (daily=1)
-- the same sent / received counts per user per day for the over-time chart.
-- $1 from, $2 to: YYYY-MM-DD, both inclusive, as days in the time zone $3;
--    blank (or not a date) leaves that end open, so no params = all time,
--    the same answer as before.
-- $3 tz: IANA time zone for day boundaries (the browser's); unknown = UTC.
-- $4 daily: '1' adds daily = [[day, mailbox email, sent, received], ...].
-- An email's time: received time for incoming, sent time for outgoing
-- (the same "at" as the Emails tab).
WITH params AS MATERIALIZED (
  SELECT
    z.tz,
    CASE WHEN a.f ~ '^\d{4}-\d{2}-\d{2}$' THEN (a.f::date)::timestamp AT TIME ZONE z.tz END AS t0,
    CASE WHEN a.t ~ '^\d{4}-\d{2}-\d{2}$' THEN ((a.t::date) + 1)::timestamp AT TIME ZONE z.tz END AS t1,
    CASE WHEN a.f ~ '^\d{4}-\d{2}-\d{2}$' THEN a.f END AS f,
    CASE WHEN a.t ~ '^\d{4}-\d{2}-\d{2}$' THEN a.t END AS t,
    coalesce($4::text, '') = '1' AS daily
  FROM (SELECT trim(coalesce($1::text, '')) AS f, trim(coalesce($2::text, '')) AS t) a
  CROSS JOIN LATERAL (
    SELECT coalesce((SELECT name FROM pg_timezone_names WHERE name = trim(coalesce($3::text, '')) LIMIT 1), 'UTC') AS tz
  ) z
),
sync_users AS (
  SELECT DISTINCT ON (lower(trim(u ->> 'email')))
    lower(trim(u ->> 'email')) AS email_address,
    NULLIF(u ->> 'e_user_id', '') AS e_user_id,
    NULLIF(u ->> 'hs_owner_id', '') AS hs_owner_id
  FROM fairbank_sales_settings s
  CROSS JOIN LATERAL jsonb_array_elements(s.data::jsonb -> 'users') AS u
  WHERE s.setting_id = 'users_to_sync'
    AND NULLIF(trim(u ->> 'email'), '') IS NOT NULL
),
em AS MATERIALIZED (
  SELECT x.* FROM (
    SELECT e.ms_email_id, e.from_email,
      concat_ws(',', e.to_emails, e.cc_emails, e.bcc_emails) AS rcpts,
      CASE WHEN e.direction = 'incoming' THEN coalesce(e.received_datetime, e.sent_datetime)
           ELSE coalesce(e.sent_datetime, e.received_datetime) END AS at
    FROM ms_emails e
  ) x
  CROSS JOIN params p
  WHERE (p.t0 IS NULL OR x.at >= p.t0)
    AND (p.t1 IS NULL OR x.at < p.t1)
),
sent_rows AS (
  SELECT su.email_address, e.at
  FROM em e
  JOIN sync_users su ON su.email_address = lower(e.from_email)
),
recv_rows AS (
  SELECT DISTINCT su.email_address, e.ms_email_id, e.at
  FROM em e
  CROSS JOIN LATERAL regexp_split_to_table(e.rcpts, '\s*,\s*') AS r(email)
  JOIN sync_users su ON su.email_address = lower(r.email)
),
sent AS (
  SELECT email_address, count(*) AS emails_sent FROM sent_rows GROUP BY 1
),
received AS (
  SELECT email_address, count(*) AS emails_received FROM recv_rows GROUP BY 1
),
-- Everyone a synced user has emailed (to, cc, bcc) or received email from
contact_pairs AS (
  SELECT su.email_address, lower(trim(r.email)) AS contact
  FROM em e
  JOIN sync_users su ON su.email_address = lower(e.from_email)
  CROSS JOIN LATERAL regexp_split_to_table(e.rcpts, '\s*,\s*') AS r(email)
  UNION
  SELECT su.email_address, lower(trim(e.from_email)) AS contact
  FROM em e
  CROSS JOIN LATERAL regexp_split_to_table(e.rcpts, '\s*,\s*') AS r(email)
  JOIN sync_users su ON su.email_address = lower(r.email)
),
contacts AS (
  SELECT email_address, count(DISTINCT contact) AS unique_contacts
  FROM contact_pairs
  WHERE NULLIF(contact, '') IS NOT NULL
    AND contact <> email_address
  GROUP BY 1
),
result AS (
  SELECT
    su.email_address,
    su.e_user_id,
    su.hs_owner_id,
    COALESCE(s.emails_sent, 0) AS emails_sent,
    COALESCE(r.emails_received, 0) AS emails_received,
    COALESCE(c.unique_contacts, 0) AS unique_contacts
  FROM sync_users su
  LEFT JOIN sent s ON s.email_address = su.email_address
  LEFT JOIN received r ON r.email_address = su.email_address
  LEFT JOIN contacts c ON c.email_address = su.email_address
),
daily AS (
  SELECT d, email_address, sum(s)::int AS s, sum(r)::int AS r
  FROM (
    SELECT to_char(sr.at AT TIME ZONE p.tz, 'YYYY-MM-DD') AS d, sr.email_address, 1 AS s, 0 AS r
    FROM sent_rows sr CROSS JOIN params p
    WHERE p.daily AND sr.at IS NOT NULL
    UNION ALL
    SELECT to_char(rr.at AT TIME ZONE p.tz, 'YYYY-MM-DD'), rr.email_address, 0, 1
    FROM recv_rows rr CROSS JOIN params p
    WHERE p.daily AND rr.at IS NOT NULL
  ) x
  GROUP BY 1, 2
)
SELECT
  (SELECT COALESCE(json_agg(row_to_json(res) ORDER BY res.emails_sent DESC, res.emails_received DESC), '[]'::json)
     FROM result res) AS users_json,
  CASE WHEN p.daily THEN
    (SELECT COALESCE(json_agg(json_build_array(d, email_address, s, r) ORDER BY d, email_address), '[]'::json) FROM daily)
  END AS daily,
  json_build_object('from', p.f, 'to', p.t, 'tz', p.tz) AS range
FROM params p;
