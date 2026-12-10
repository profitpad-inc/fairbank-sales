-- Emails tab (Outlook Sync, 2026-12-07): one page of ms_emails, newest first.
-- Customers are matched by email domain: an outside address whose domain is
-- an HubSpot company's domain (hs_customers.domain). Companies that share a
-- domain (a chain's branches) are one customer here, named by its bill-to,
-- else its record with an Eclipse id, else its shortest name.
-- $1 q: keyword or address, anywhere in subject / from / to / cc / bcc, or a
--       customer name (emails with that customer's domain)
-- $2 owner: mailbox email
-- $3 customer: domain, from the customers list this query returns, or 'none'
--       for unmatched emails (no address on a customer's domain; a domain
--       always has a dot, so 'none' can't clash)
-- $4 limit (1 to 500, default 100), $5 offset
-- Each email also has party (its other address) and contact (that address's
-- HubSpot contact with customers and suggest, or null), see "party" below.
-- The customer filter and search still use the domain match.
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
filtered0 AS (
  SELECT e.ms_email_id, e.subject, e.direction, e.mailbox_email, e.sent_datetime, e.received_datetime,
    e.from_email, e.to_emails, e.cc_emails, e.bcc_emails,
    CASE WHEN e.direction = 'incoming' THEN coalesce(e.received_datetime, e.sent_datetime)
         ELSE coalesce(e.sent_datetime, e.received_datetime) END AS at,
    lower(concat_ws(', ', e.from_email, e.to_emails, e.cc_emails, e.bcc_emails)) || ',' AS addrs
  FROM ms_emails e
  CROSS JOIN params p
  CROSS JOIN qd
  WHERE (p.owner = '' OR lower(e.mailbox_email) = p.owner)
    AND (p.customer IN ('', 'none') OR strpos(lower(concat_ws(', ', e.from_email, e.to_emails, e.cc_emails, e.bcc_emails)) || ',', '@' || p.customer || ',') > 0)
    AND (p.q = ''
      OR strpos(lower(concat_ws(' | ', e.subject, e.from_email, e.to_emails, e.cc_emails, e.bcc_emails)), p.q) > 0
      OR (cardinality(qd.tags) > 0 AND EXISTS (
        SELECT 1 FROM unnest(qd.tags) AS tag
        WHERE strpos(lower(concat_ws(', ', e.from_email, e.to_emails, e.cc_emails, e.bcc_emails)) || ',', tag) > 0)))
),
-- Unmatched (customer = 'none', 2026-12-07): the emails with an address on a
-- customer's domain, found in one pass (a hash join on the split addresses,
-- not a lookup per email), then left out below. Empty unless asked for.
matched AS MATERIALIZED (
  SELECT DISTINCT f.ms_email_id
  FROM filtered0 f
  JOIN LATERAL regexp_split_to_table(f.addrs, '\s*,\s*') AS a ON true
  JOIN doms dm ON dm.domain = split_part(trim(a), '@', 2)
  WHERE (SELECT customer FROM params) = 'none'
),
filtered AS (
  SELECT f.* FROM filtered0 f
  WHERE (SELECT customer FROM params) <> 'none'
    OR f.ms_email_id NOT IN (SELECT ms_email_id FROM matched)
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
),
-- ── The email's HubSpot contact (2026-12-07, on request: "make the emails
-- tab in the outlook sync also get the customer matching logic ... the right
-- sidebar should show exactly the same thing as the contact sidebar, and the
-- customers column in the table should have the same as well") ──
-- The other party: the first outside address (not our domains, not the
-- mailbox): received emails look at from, then to, cc, bcc; sent emails at
-- to, cc, bcc, then from (fixed later 2026-12-07: a "received" email from a
-- rep's own alias to a customer had no party, so it had no contact). Its
-- contact: the hs_contacts row holding that address (most emails first).
-- The contact carries the same fields as e-order-placement/contacts (its
-- customers with address, owner_name and orders; suggestions when it has no
-- customer, same ranking as contacts-list.sql). Page rows only.
party AS MATERIALIZED (
  SELECT pg.ms_email_id, (
    SELECT lower(trim(t.a))
    FROM regexp_split_to_table(
      CASE WHEN pg.direction = 'incoming' THEN concat_ws(',', pg.from_email, pg.to_emails, pg.cc_emails, pg.bcc_emails)
           ELSE concat_ws(',', pg.to_emails, pg.cc_emails, pg.bcc_emails, pg.from_email) END, '\s*,\s*') WITH ORDINALITY AS t(a, n)
    WHERE t.a LIKE '%@%'
      AND split_part(lower(trim(t.a)), '@', 2) NOT IN ('fairbankequipment.com', 'bigwsales.com')
      AND lower(trim(t.a)) <> lower(trim(coalesce(pg.mailbox_email, '')))
    ORDER BY t.n LIMIT 1) AS addr
  FROM page pg
),
ce AS MATERIALIZED (
  SELECT k.hs_id, lower(btrim(x)) AS addr, k.email_count
  FROM hs_contacts k, unnest(k.emails) x
  WHERE NOT k.archived AND lower(btrim(x)) IN (SELECT addr FROM party WHERE addr IS NOT NULL)
),
pcon AS MATERIALIZED (
  SELECT DISTINCT ON (addr) addr, hs_id FROM ce ORDER BY addr, email_count DESC NULLS LAST, hs_id
),
pk AS MATERIALIZED (SELECT DISTINCT hs_id FROM pcon),
kcust AS MATERIALIZED (
  SELECT DISTINCT pk.hs_id AS contact_id, c.hs_id, c.e_customer_id, c.name, c.billto_shipto_flag, c.owner_id,
    concat_ws(', ', NULLIF(btrim(c.address), ''), NULLIF(btrim(c.address2), ''), NULLIF(btrim(c.city), ''),
      NULLIF(btrim(concat_ws(' ', NULLIF(btrim(c.state_2char), ''), NULLIF(btrim(c.zip), ''))), '')) AS address
  FROM pk
  JOIN hs_contact_companies cc ON cc.contact_id = pk.hs_id
  JOIN hs_customers c ON c.hs_id = cc.company_id AND NOT coalesce(c.archived, false)
),
koc AS (
  SELECT x.e_customer_id, count(DISTINCT x.o) AS n FROM (
    SELECT s.bill_to_id::text AS e_customer_id, split_part(s.e_sorder_id, '.', 1) AS o FROM e_sorders_v2 s
    WHERE s.bill_to_id::text IN (SELECT e_customer_id FROM kcust) AND coalesce(s.status, '') <> 'Bid'
    UNION ALL
    SELECT s.ship_to_id::text, split_part(s.e_sorder_id, '.', 1) FROM e_sorders_v2 s
    WHERE s.ship_to_id::text IN (SELECT e_customer_id FROM kcust) AND coalesce(s.status, '') <> 'Bid'
  ) x GROUP BY x.e_customer_id
),
kpc AS (
  SELECT u.contact_id, json_agg(json_build_object('hs_id', u.hs_id, 'e_customer_id', u.e_customer_id, 'name', u.name,
    'flag', u.billto_shipto_flag, 'address', u.address,
    'owner_name', (SELECT NULLIF(btrim(concat_ws(' ', o.first_name, o.last_name)), '') FROM hs_owners o WHERE o.id = u.owner_id),
    'orders', coalesce(koc.n, 0)) ORDER BY lower(u.name), u.hs_id) AS customers
  FROM kcust u LEFT JOIN koc ON koc.e_customer_id = u.e_customer_id
  GROUP BY u.contact_id
),
-- Suggestions: free mail and our own domain skipped (the contacts list's set).
free AS MATERIALIZED (
  SELECT unnest(ARRAY['gmail.com','yahoo.com','hotmail.com','aol.com','outlook.com','icloud.com','live.com','msn.com',
    'protonmail.com','proton.me','yandex.com','mail.com','sbcglobal.net','comcast.net','att.net','call.com','sms.asknice.ly',
    'fairbankequipment.com','windstream.net','cox.net','ymail.com','verizon.net','me.com','charter.net','bellsouth.net',
    'frontiernet.net','centurylink.net','earthlink.net','rocketmail.com','gmx.com','zoho.com','hughes.net','q.com',
    'pldi.net','ruraltel.net','wbsnet.org','bigwsales.com']) AS d
),
kd AS MATERIALIZED (
  SELECT DISTINCT k.hs_id AS contact_id, lower(split_part(e, '@', 2)) AS d
  FROM pk
  JOIN hs_contacts k ON k.hs_id = pk.hs_id
  CROSS JOIN LATERAL unnest(k.emails) e
  WHERE NOT EXISTS (SELECT 1 FROM kcust x WHERE x.contact_id = pk.hs_id)
    AND split_part(e, '@', 2) <> '' AND lower(split_part(e, '@', 2)) NOT IN (SELECT d FROM free)
),
khits AS (
  SELECT x.d, cc.company_id, count(DISTINCT x.contact_id) AS score
  FROM (SELECT k.hs_id AS contact_id, lower(split_part(e, '@', 2)) AS d
        FROM hs_contacts k, unnest(k.emails) e
        WHERE NOT k.archived AND lower(split_part(e, '@', 2)) IN (SELECT d FROM kd)) x
  JOIN hs_contact_companies cc ON cc.contact_id = x.contact_id
  GROUP BY 1, 2
  UNION ALL
  SELECT lower(regexp_replace(regexp_replace(btrim(c.domain), '^(https?://)?(www\.)?', '', 'i'), '/.*', '')), c.hs_id, 5
  FROM hs_customers c
  WHERE coalesce(c.domain, '') <> '' AND NOT coalesce(c.archived, false)
    AND lower(regexp_replace(regexp_replace(btrim(c.domain), '^(https?://)?(www\.)?', '', 'i'), '/.*', '')) IN (SELECT d FROM kd)
),
ksugg AS (
  SELECT kd.contact_id, c.hs_id, c.name, c.e_customer_id, c.billto_shipto_flag AS flag,
    concat_ws(', ', NULLIF(btrim(c.city), ''), NULLIF(btrim(c.state_2char), '')) AS place,
    row_number() OVER (PARTITION BY kd.contact_id ORDER BY sum(h.score) DESC, lower(c.name), c.hs_id) AS n
  FROM kd
  JOIN khits h ON h.d = kd.d
  JOIN hs_customers c ON c.hs_id = h.company_id AND NOT coalesce(c.archived, false)
  WHERE NOT EXISTS (SELECT 1 FROM hs_contact_companies x WHERE x.contact_id = kd.contact_id AND x.company_id = c.hs_id)
  GROUP BY kd.contact_id, c.hs_id, c.name, c.e_customer_id, c.billto_shipto_flag, c.city, c.state_2char
),
ksugg_json AS (
  SELECT contact_id, json_agg(json_build_object('hs_id', hs_id, 'e_customer_id', e_customer_id, 'name', name, 'flag', flag,
    'place', place) ORDER BY n) AS suggest
  FROM ksugg WHERE n <= 3 GROUP BY contact_id
),
kjson AS (
  SELECT k.hs_id, json_build_object(
    'id', k.hs_id, 'firstname', coalesce(k.firstname, ''), 'lastname', coalesce(k.lastname, ''),
    'title', coalesce(k.title, ''), 'emails', to_json(k.emails), 'phones', to_json(k.phones),
    'all_phones', coalesce(to_jsonb(k)->>'all_phones', ''),
    'email_count', k.email_count, 'owner_id', coalesce(k.owner_id, ''),
    'customers', coalesce(kpc.customers, '[]'::json), 'suggest', coalesce(ks.suggest, '[]'::json)) AS contact
  FROM pk
  JOIN hs_contacts k ON k.hs_id = pk.hs_id
  LEFT JOIN kpc ON kpc.contact_id = k.hs_id
  LEFT JOIN ksugg_json ks ON ks.contact_id = k.hs_id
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
      'customers', coalesce(pc.customers, '[]'::json),
      'party', pa.addr, 'contact', kj.contact
    ) ORDER BY pg.at DESC NULLS LAST, pg.ms_email_id)
    FROM page pg
    LEFT JOIN page_cust pc ON pc.ms_email_id = pg.ms_email_id
    LEFT JOIN party pa ON pa.ms_email_id = pg.ms_email_id
    LEFT JOIN pcon pn ON pn.addr = pa.addr
    LEFT JOIN kjson kj ON kj.hs_id = pn.hs_id
  ), '[]'::json),
  'customers', coalesce((
    SELECT json_agg(json_build_object('domain', domain, 'name', name, 'hs_id', hs_id, 'e_customer_id', e_customer_id, 'records', records) ORDER BY lower(name), domain)
    FROM doms
  ), '[]'::json)
) AS result;
