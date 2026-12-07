-- Emails tab (Outlook Sync, 2026-12-07): one page of ms_emails, newest first.
-- Customers are matched by email domain: an outside address whose domain is
-- an HubSpot company's domain (hs_customers.domain). Companies that share a
-- domain (a chain's branches) are one customer here, named by its bill-to,
-- else its record with an Eclipse id, else its shortest name.
-- $1 q: keyword or address, anywhere in subject / from / to / cc / bcc, or a
--       customer name (emails with that customer's domain)
-- $2 owner: mailbox email
-- $3 customer: domain, from the customers list this query returns
-- $4 limit (1 to 500, default 100), $5 offset
WITH params AS MATERIALIZED (
  SELECT
    lower(trim(coalesce($1::text, ''))) AS q,
    lower(trim(coalesce($2::text, ''))) AS owner,
    lower(trim(coalesce($3::text, ''))) AS customer,
    least(greatest(coalesce(NULLIF(regexp_replace(coalesce($4::text, ''), '\D', '', 'g'), '')::int, 100), 1), 500) AS lim,
    coalesce(NULLIF(regexp_replace(coalesce($5::text, ''), '\D', '', 'g'), '')::int, 0) AS off
),
-- Domains that say nothing about the customer: our own and free mail.
skip_domains(d) AS (
  VALUES ('fairbankequipment.com'), ('bigwsales.com'),
    ('gmail.com'), ('yahoo.com'), ('hotmail.com'), ('outlook.com'), ('live.com'), ('msn.com'),
    ('aol.com'), ('icloud.com'), ('me.com'), ('mac.com'), ('comcast.net'), ('att.net'),
    ('sbcglobal.net'), ('verizon.net'), ('ymail.com'), ('rocketmail.com'), ('protonmail.com'),
    ('proton.me'), ('mail.com'), ('gmx.com'), ('charter.net'), ('cox.net'), ('bellsouth.net'),
    ('earthlink.net'), ('frontier.com'), ('windstream.net'), ('centurylink.net'), ('q.com')
),
cust AS (
  SELECT * FROM (
    SELECT hs_id, name, e_customer_id, billto_shipto_flag,
      regexp_replace(regexp_replace(lower(trim(domain)), '^(https?://)?(www\.)?', ''), '[/:?#].*$', '') AS d
    FROM hs_customers
    WHERE NULLIF(trim(domain), '') IS NOT NULL AND NOT coalesce(archived, false)
  ) c
  WHERE d ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$' AND d NOT IN (SELECT d FROM skip_domains)
),
doms AS MATERIALIZED (
  SELECT DISTINCT ON (d)
    d AS domain, coalesce(NULLIF(trim(name), ''), d) AS name, hs_id, e_customer_id,
    count(*) OVER (PARTITION BY d) AS records
  FROM cust
  ORDER BY d, (coalesce(billto_shipto_flag, '') LIKE 'bill_to%') DESC, (e_customer_id IS NOT NULL) DESC,
    length(coalesce(NULLIF(trim(name), ''), d)), hs_id
),
-- "@domain," of every customer whose name holds the keyword, worked out
-- once (MATERIALIZED, one row joined below): left inline, Postgres redid it
-- for every email and a search took 100 s.
qd AS MATERIALIZED (
  SELECT coalesce(array_agg('@' || dm.domain || ','), '{}'::text[]) AS tags
  FROM doms dm, params p
  WHERE p.q <> '' AND strpos(lower(dm.name), p.q) > 0
),
filtered AS (
  SELECT e.ms_email_id, e.subject, e.direction, e.mailbox_email, e.sent_datetime, e.received_datetime,
    e.from_email, e.to_emails, e.cc_emails, e.bcc_emails,
    CASE WHEN e.direction = 'incoming' THEN coalesce(e.received_datetime, e.sent_datetime)
         ELSE coalesce(e.sent_datetime, e.received_datetime) END AS at,
    lower(concat_ws(', ', e.from_email, e.to_emails, e.cc_emails, e.bcc_emails)) || ',' AS addrs
  FROM ms_emails e
  CROSS JOIN params p
  CROSS JOIN qd
  WHERE (p.owner = '' OR lower(e.mailbox_email) = p.owner)
    AND (p.customer = '' OR strpos(lower(concat_ws(', ', e.from_email, e.to_emails, e.cc_emails, e.bcc_emails)) || ',', '@' || p.customer || ',') > 0)
    AND (p.q = ''
      OR strpos(lower(concat_ws(' | ', e.subject, e.from_email, e.to_emails, e.cc_emails, e.bcc_emails)), p.q) > 0
      OR (cardinality(qd.tags) > 0 AND EXISTS (
        SELECT 1 FROM unnest(qd.tags) AS tag
        WHERE strpos(lower(concat_ws(', ', e.from_email, e.to_emails, e.cc_emails, e.bcc_emails)) || ',', tag) > 0)))
),
page AS (
  SELECT * FROM filtered
  ORDER BY at DESC NULLS LAST, ms_email_id
  LIMIT (SELECT lim FROM params) OFFSET (SELECT off FROM params)
),
page_cust AS (
  SELECT pg.ms_email_id,
    json_agg(json_build_object('domain', dm.domain, 'name', dm.name, 'hs_id', dm.hs_id, 'e_customer_id', dm.e_customer_id) ORDER BY dm.name) AS customers
  FROM page pg
  JOIN LATERAL (
    SELECT DISTINCT split_part(trim(a), '@', 2) AS d
    FROM regexp_split_to_table(pg.addrs, '\s*,\s*') AS a
    WHERE a LIKE '%@%'
  ) x ON true
  JOIN doms dm ON dm.domain = x.d
  GROUP BY 1
)
SELECT json_build_object(
  'total', (SELECT count(*) FROM filtered),
  'limit', (SELECT lim FROM params),
  'offset', (SELECT off FROM params),
  'emails', coalesce((
    SELECT json_agg(json_build_object(
      'ms_email_id', pg.ms_email_id, 'subject', pg.subject, 'direction', pg.direction,
      'mailbox_email', pg.mailbox_email, 'at', pg.at,
      'from_email', pg.from_email, 'to_emails', pg.to_emails, 'cc_emails', pg.cc_emails, 'bcc_emails', pg.bcc_emails,
      'customers', coalesce(pc.customers, '[]'::json)
    ) ORDER BY pg.at DESC NULLS LAST, pg.ms_email_id)
    FROM page pg
    LEFT JOIN page_cust pc ON pc.ms_email_id = pg.ms_email_id
  ), '[]'::json),
  'customers', coalesce((
    SELECT json_agg(json_build_object('domain', domain, 'name', name, 'hs_id', hs_id, 'e_customer_id', e_customer_id, 'records', records) ORDER BY lower(name), domain)
    FROM doms
  ), '[]'::json)
) AS result;
