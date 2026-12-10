-- e-order-placement/contacts (2026-12-07): HubSpot contacts from the warehouse
-- copy (hs_contacts / hs_contact_companies, filled every 15 minutes by
-- `hs contacts sync`), joined to hs_customers and the owners cache.
-- Parameters (checked by the flow's Check node before they get here):
-- $1 q          lower-case words; every word must be in the name, title, an
--               email, a phone (digits also match without separators) or a
--               customer name
-- $2 owner      mine | all
-- $3 owner_id   '' | none | a HubSpot owner id
-- $4 e_user_id  the rep, for mine
-- $5 match      all | matched | unmatched
-- $6 sort       firstname | lastname | title | customers | email_count
-- $7 dir        asc | desc
-- $8 offset, $9 limit
-- $10 company   a HubSpot company id: that customer's contacts only (the
--               customer panel's Contacts tab); every other filter is ignored
-- A contact's owners: the owners of its customers when it has any customers,
-- else its own HubSpot owner (user, 2026-12-07).
-- Suggestions (2026-12-07, on request: "an easy way for the reps to review
-- their contacts and associate them to customers"): for each contact on the
-- page, up to 3 customers it is not linked to yet, ranked by how many other
-- contacts with the same email domain are linked to that customer, plus 5 when
-- the customer's HubSpot domain is that domain. Free mail domains are skipped.
-- Only for contacts with no customer, on the All and Unmatched tabs
-- (2026-12-07, on request: "we can show the suggested matches in the all
-- customers table too (only for the ones that have zero matches)"); each has
-- the customer's city and state (place).
WITH p AS MATERIALIZED (
  SELECT coalesce($1::text, '') AS q, coalesce($2::text, 'all') AS owner, coalesce($3::text, '') AS owner_id,
    coalesce($4::text, '') AS e_user_id, coalesce($5::text, 'all') AS match, coalesce($6::text, 'email_count') AS sort,
    coalesce($7::text, 'desc') AS dir, coalesce($8::int, 0) AS off, coalesce($9::int, 100) AS lim,
    NULLIF($10::text, '') AS company
),
free AS MATERIALIZED (
  SELECT unnest(ARRAY['gmail.com','yahoo.com','hotmail.com','aol.com','outlook.com','icloud.com','live.com','msn.com',
    'protonmail.com','proton.me','yandex.com','mail.com','sbcglobal.net','comcast.net','att.net','call.com','sms.asknice.ly',
    'fairbankequipment.com','windstream.net','cox.net','ymail.com','verizon.net','me.com','charter.net','bellsouth.net',
    'frontiernet.net','centurylink.net','earthlink.net','rocketmail.com','gmx.com','zoho.com','hughes.net','q.com',
    'pldi.net','ruraltel.net','wbsnet.org']) AS d
),
me AS MATERIALIZED (
  SELECT (SELECT o.id FROM hs_users u JOIN hs_owners o ON o.user_id = u.hs_internal_user_id
          WHERE upper(btrim(u.e_user_id)) = upper(btrim((SELECT e_user_id FROM p))) LIMIT 1) AS id
),
links AS MATERIALIZED (
  SELECT cc.contact_id, c.hs_id, c.name, c.e_customer_id, c.owner_id, c.billto_shipto_flag
  FROM hs_contact_companies cc
  JOIN hs_customers c ON c.hs_id = cc.company_id AND NOT coalesce(c.archived, false)
),
agg AS MATERIALIZED (
  SELECT contact_id,
    json_agg(json_build_object('hs_id', hs_id, 'e_customer_id', e_customer_id, 'name', name, 'flag', billto_shipto_flag)
      ORDER BY lower(name), hs_id) AS customers,
    count(*) AS n_customers,
    min(lower(name)) AS first_customer,
    string_agg(lower(coalesce(name, '')), ' ') AS names,
    array_remove(array_agg(DISTINCT owner_id), NULL) AS owners
  FROM links GROUP BY contact_id
),
base AS (
  SELECT k.hs_id, k.firstname, k.lastname, k.title, k.emails, k.phones, to_jsonb(k)->>'all_phones' AS all_phones, k.email_count, k.owner_id,
    coalesce(a.customers, '[]'::json) AS customers, coalesce(a.n_customers, 0) AS n_customers, a.first_customer,
    CASE WHEN a.contact_id IS NOT NULL THEN a.owners
         WHEN k.owner_id IS NOT NULL THEN ARRAY[k.owner_id]
         ELSE '{}'::text[] END AS owners,
    k.search || ' ' || coalesce(a.names, '') AS hay
  FROM hs_contacts k
  LEFT JOIN agg a ON a.contact_id = k.hs_id
  CROSS JOIN p
  WHERE NOT k.archived
    AND (p.company IS NULL OR EXISTS (
      SELECT 1 FROM hs_contact_companies x WHERE x.contact_id = k.hs_id AND x.company_id = p.company))
),
filtered AS MATERIALIZED (
  SELECT b.* FROM base b CROSS JOIN p CROSS JOIN me
  WHERE p.company IS NOT NULL OR (
    (p.match = 'all' OR (p.match = 'matched') = (b.n_customers > 0))
    AND (p.owner_id = ''
      OR (p.owner_id = 'none' AND cardinality(b.owners) = 0)
      OR (p.owner_id NOT IN ('', 'none') AND p.owner_id = ANY (b.owners)))
    AND (p.owner <> 'mine' OR p.owner_id <> '' OR me.id = ANY (b.owners))
    AND (p.q = '' OR NOT EXISTS (
      SELECT 1 FROM unnest(string_to_array(p.q, ' ')) w
      WHERE w <> '' AND strpos(b.hay, w) = 0
        AND NOT (length(regexp_replace(w, '\D', '', 'g')) >= 3
                 AND strpos(b.hay, regexp_replace(w, '\D', '', 'g')) > 0)))
  )
),
ranked AS (
  SELECT f.*, row_number() OVER (ORDER BY
    CASE WHEN p.company IS NOT NULL THEN -f.email_count END,
    CASE WHEN p.sort = 'firstname' AND p.dir = 'asc' THEN lower(f.firstname) END ASC NULLS LAST,
    CASE WHEN p.sort = 'firstname' AND p.dir = 'desc' THEN lower(f.firstname) END DESC NULLS LAST,
    CASE WHEN p.sort = 'lastname' AND p.dir = 'asc' THEN lower(f.lastname) END ASC NULLS LAST,
    CASE WHEN p.sort = 'lastname' AND p.dir = 'desc' THEN lower(f.lastname) END DESC NULLS LAST,
    CASE WHEN p.sort = 'title' AND p.dir = 'asc' THEN lower(f.title) END ASC NULLS LAST,
    CASE WHEN p.sort = 'title' AND p.dir = 'desc' THEN lower(f.title) END DESC NULLS LAST,
    CASE WHEN p.sort = 'customers' AND p.dir = 'asc' THEN f.first_customer END ASC NULLS LAST,
    CASE WHEN p.sort = 'customers' AND p.dir = 'desc' THEN f.first_customer END DESC NULLS LAST,
    CASE WHEN p.sort = 'email_count' AND p.dir = 'asc' THEN f.email_count END ASC,
    CASE WHEN p.sort = 'email_count' AND p.dir = 'desc' THEN f.email_count END DESC,
    lower(f.lastname) NULLS LAST, lower(f.firstname) NULLS LAST, f.hs_id) AS rn
  FROM filtered f CROSS JOIN p
),
page AS MATERIALIZED (
  SELECT r.* FROM ranked r CROSS JOIN p WHERE r.rn > p.off AND r.rn <= p.off + p.lim
),
pd AS MATERIALIZED (
  SELECT DISTINCT pg.hs_id AS contact_id, lower(split_part(e, '@', 2)) AS d
  FROM page pg, unnest(pg.emails) e
  WHERE pg.n_customers = 0
    AND split_part(e, '@', 2) <> '' AND lower(split_part(e, '@', 2)) NOT IN (SELECT d FROM free)
),
hits AS (
  SELECT x.d, cc.company_id, count(DISTINCT x.contact_id) AS score
  FROM (SELECT k.hs_id AS contact_id, lower(split_part(e, '@', 2)) AS d
        FROM hs_contacts k, unnest(k.emails) e
        WHERE NOT k.archived AND lower(split_part(e, '@', 2)) IN (SELECT d FROM pd)) x
  JOIN hs_contact_companies cc ON cc.contact_id = x.contact_id
  GROUP BY 1, 2
  UNION ALL
  SELECT lower(regexp_replace(regexp_replace(btrim(c.domain), '^(https?://)?(www\.)?', '', 'i'), '/.*$', '')), c.hs_id, 5
  FROM hs_customers c
  WHERE coalesce(c.domain, '') <> '' AND NOT coalesce(c.archived, false)
    AND lower(regexp_replace(regexp_replace(btrim(c.domain), '^(https?://)?(www\.)?', '', 'i'), '/.*$', '')) IN (SELECT d FROM pd)
),
sugg AS (
  SELECT pd.contact_id, c.hs_id, c.name, c.e_customer_id, c.billto_shipto_flag AS flag,
    concat_ws(', ', NULLIF(btrim(c.city), ''), NULLIF(btrim(c.state_2char), '')) AS place, sum(h.score) AS score,
    row_number() OVER (PARTITION BY pd.contact_id ORDER BY sum(h.score) DESC, lower(c.name), c.hs_id) AS n
  FROM pd
  JOIN hits h ON h.d = pd.d
  JOIN hs_customers c ON c.hs_id = h.company_id AND NOT coalesce(c.archived, false)
  WHERE NOT EXISTS (SELECT 1 FROM hs_contact_companies x WHERE x.contact_id = pd.contact_id AND x.company_id = c.hs_id)
  GROUP BY pd.contact_id, c.hs_id, c.name, c.e_customer_id, c.billto_shipto_flag, c.city, c.state_2char
),
sugg_json AS (
  SELECT contact_id, json_agg(json_build_object('hs_id', hs_id, 'e_customer_id', e_customer_id, 'name', name, 'flag', flag,
    'place', place) ORDER BY n) AS suggest
  FROM sugg WHERE n <= 3 GROUP BY contact_id
),
-- The page's contacts' customers in full (2026-12-07, on request, for the
-- contact sidebar's Customers tab: "address, and ag/lp pill, the owner, and
-- number of orders"): address, owner name and orders (distinct Eclipse
-- orders, generations counted once, bids left out, where the customer is
-- the bill-to or the ship-to, from e_sorders_v2).
pcust AS MATERIALIZED (
  SELECT DISTINCT pg.hs_id AS contact_id, c.hs_id, c.e_customer_id, c.name, c.billto_shipto_flag, c.owner_id,
    concat_ws(', ', NULLIF(btrim(c.address), ''), NULLIF(btrim(c.address2), ''), NULLIF(btrim(c.city), ''),
      NULLIF(btrim(concat_ws(' ', NULLIF(btrim(c.state_2char), ''), NULLIF(btrim(c.zip), ''))), '')) AS address
  FROM page pg
  JOIN hs_contact_companies cc ON cc.contact_id = pg.hs_id
  JOIN hs_customers c ON c.hs_id = cc.company_id AND NOT coalesce(c.archived, false)
),
oc AS (
  SELECT x.e_customer_id, count(DISTINCT x.o) AS n FROM (
    SELECT s.bill_to_id::text AS e_customer_id, split_part(s.e_sorder_id, '.', 1) AS o FROM e_sorders_v2 s
    WHERE s.bill_to_id::text IN (SELECT e_customer_id FROM pcust) AND coalesce(s.status, '') <> 'Bid'
    UNION ALL
    SELECT s.ship_to_id::text, split_part(s.e_sorder_id, '.', 1) FROM e_sorders_v2 s
    WHERE s.ship_to_id::text IN (SELECT e_customer_id FROM pcust) AND coalesce(s.status, '') <> 'Bid'
  ) x GROUP BY x.e_customer_id
),
pc AS (
  SELECT u.contact_id, json_agg(json_build_object('hs_id', u.hs_id, 'e_customer_id', u.e_customer_id, 'name', u.name,
    'flag', u.billto_shipto_flag, 'address', u.address,
    'owner_name', (SELECT NULLIF(btrim(concat_ws(' ', o.first_name, o.last_name)), '') FROM hs_owners o WHERE o.id = u.owner_id),
    'orders', coalesce(oc.n, 0)) ORDER BY lower(u.name), u.hs_id) AS customers
  FROM pcust u LEFT JOIN oc ON oc.e_customer_id = u.e_customer_id
  GROUP BY u.contact_id
)
SELECT json_build_object(
  'success', true,
  'total', (SELECT count(*) FROM filtered),
  'offset', (SELECT off FROM p),
  'contacts', coalesce((
    SELECT json_agg(json_build_object(
      'id', r.hs_id, 'firstname', coalesce(r.firstname, ''), 'lastname', coalesce(r.lastname, ''),
      'title', coalesce(r.title, ''), 'emails', to_json(r.emails), 'phones', to_json(r.phones),
      'all_phones', coalesce(r.all_phones, ''),
      'email_count', r.email_count, 'owner_id', coalesce(r.owner_id, ''), 'customers', coalesce(pc.customers, '[]'::json),
      'suggest', coalesce(s.suggest, '[]'::json)
    ) ORDER BY r.rn)
    FROM page r LEFT JOIN sugg_json s ON s.contact_id = r.hs_id LEFT JOIN pc ON pc.contact_id = r.hs_id), '[]'::json),
  'owners', CASE WHEN (SELECT company FROM p) IS NOT NULL THEN '[]'::json ELSE coalesce((
    SELECT json_agg(json_build_object('id', o.id,
      'name', coalesce(NULLIF(btrim(concat_ws(' ', o.first_name, o.last_name)), ''), o.email, o.id))
      ORDER BY lower(coalesce(NULLIF(btrim(concat_ws(' ', o.first_name, o.last_name)), ''), o.email, o.id)))
    FROM hs_owners o WHERE NOT o.archived), '[]'::json) END,
  'my_owner_id', (SELECT id FROM me),
  'synced_at', (SELECT max(last_seen_at) FROM hs_contacts),
  'warnings', CASE WHEN (SELECT owner FROM p) = 'mine' AND (SELECT owner_id FROM p) = '' AND (SELECT id FROM me) IS NULL
    THEN json_build_array('No HubSpot owner was found for Eclipse user ' || (SELECT e_user_id FROM p) || ', so My contacts is empty.')
    ELSE '[]'::json END
) AS body;
