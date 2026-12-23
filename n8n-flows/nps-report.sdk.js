import { workflow, node, trigger, ifElse, expr } from '@n8n/workflow-sdk';

// e-order-placement: nps report (2026-12-17, on request: an NPS survey report
// for Holli McCormick). GET e-order-placement/nps-report, read-only, exec and
// admin roles only (the token's roles claim). Page: docs/nps/ (not linked
// anywhere, URL only, user 2026-12-17).
// 2026-12-18 (user: "don't say whether they were surveyed, just say ... when
// they were added to the list"): the HubSpot survey-sent property went stale
// and is not used. Later the same day the AskNicely API turned out to list
// every send, and Chris chose to show sends on this page ("Like on the NPS
// page"): asknicely_sends is filled daily by asknicely sends sync
// (asknicely-sends-sync.sdk.js) straight from AskNicely.
// Reads nps_segment_members (list entries, filled hourly by nps survey sync,
// nps-survey-sync.sdk.js), asknicely_sends and hs_contacts. Weeks start Monday, US/Eastern
// like the other reports. Answers:
//   weeks:  [{ week "YYYY-MM-DD", entered, entered_ecomm, entered_branches,
//              sent, sent_ecomm, sent_branches }]: contacts added to a list
//           that week (each contact once a week, even if it joined both), and
//           surveys sent that week (every send, SMS included).
//   contacts: one row per HubSpot contact surveyed in the weeks shown, with
//           its newest send and how many sends (newest first, at most 2,000;
//           the page filters and sorts them in the browser). Chris, 2026-12-18:
//           "map it to the HubSpot contacts via phone slash email". Email sends
//           match hs_contacts (warehouse copy, hs contacts sync) by email, SMS
//           sends by phone (digits only, last 10). A contact on an NPS list
//           wins a tie, then not archived, then the lowest id. AskNicely's
//           anonymised Privacy User is left out of everything. Sends matching
//           no contact stay, matched_by null, one row per AskNicely contact.
//           contact: the matched HubSpot contact shaped like
//           e-order-placement/contacts' rows (id, firstname, lastname, title,
//           emails, phones, all_phones, customers, suggest []), customers
//           from hs_contact_companies without order counts; null when
//           unmatched. The page opens it in the contact sidebar (2026-12-18).
//   summary: last syncs, first and last send (Privacy User left out), counts for the 30 days per list, and the
//           match counts (email_sends / email_matched, sms_sends / sms_matched)
//           over the weeks shown; contacts_with_customer = matched contacts
//           with at least one customer.
//           Since 2026-12-18 the added / sent / answered counts are over the
//           weeks shown (they were the last 30 days); first_added and
//           first_week (the chart's first Monday) are there too.
//   days=30 (2026-12-21): weeks holds one row per day instead (week = the
//           day), totals and contacts over those days; summary.unit "day"
//           (else "week").
//   answers (2026-12-23, on request: "add actual nps scores ... nps over
//           time", with AskNicely's map): every answered survey ever, oldest
//           first, { d: answer day US/Eastern, a: 0 to 10, s: segment }, so
//           the page works out NPS for any range and the one before it. The
//           ones answered in the range shown also carry name, id (HubSpot
//           contact), customer, city, state, lat, lng: the contact's first
//           customer with coordinates (hs_customers, mostly the ZIP code's
//           centre). Counted by answer date, as AskNicely does.
//   contacts[].nps_score / nps_at: that contact's newest answer, whichever
//           send it was for. The 2,000 cap no longer drops a contact who
//           answered. summary.today = today, US/Eastern.
//   contacts[].nps_comment and answers[].c (2026-12-23): what the customer
//           wrote with that answer, null when nothing.

const JWT = { jwtAuth: { id: '6sDOPAJdRYI8fpxX', name: 'Fairbank session (JWT)' } };
const PG = { postgres: { id: 'wiJjdZBJJ71KnbxL', name: 'fairbank warehouse' } };

const hook = trigger({ type: 'n8n-nodes-base.webhook', version: 2, config: { name: 'Webhook', position: [0, 0], credentials: JWT,
  parameters: { httpMethod: 'GET', path: 'e-order-placement/nps-report', responseMode: 'responseNode', authentication: 'jwtAuth', options: { allowedOrigins: '*' } } } });

const readToken = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Read token', position: [220, 0],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// Who may see it comes from the token's roles claim (Check).
const HUB_ID = '43793456';
const item = $input.first().json;
const h = item.headers || {};
const m = String(h.authorization || '').match(/^Bearer\\s+(\\S+)$/i);
if (!m) return { "ok": false, "statusCode": 401, "body": { "error": "No session token." } };
return { "ok": true, "token": m[1], "HUB_ID": HUB_ID, "query": item.query || {} };
` } } });

const hasToken = ifElse({ version: 2, config: { name: 'Has token?', position: [440, 0], parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: [{ id: 'a7e3c1f0-0000-4000-8000-000000000001', leftValue: expr('{{ $json.ok }}'), rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} } } });

const verify = node({ type: 'n8n-nodes-base.jwt', version: 1, config: { name: 'Verify session', position: [660, -100], credentials: JWT,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { operation: 'verify', token: expr('{{ $json.token }}'), options: { algorithm: 'HS256' } } } });

const check = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Check', position: [880, -100],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// Exec and admin roles only. weeks = how many weeks to show, this one
// included (default 12, 4 to 52), or "all" (sent to the query as 0: from
// the week of the first list add or send; the page's range toggle,
// 2026-12-18), or days (below).
const cfg = $('Read token').first().json;
const r = $input.first().json || {};
const deny = (status, msg) => ({ "ok": false, "statusCode": status, "body": { "error": msg } });
if (r.error) return deny(401, 'Session is not valid. Sign in again.');
const c = r.payload || r;
if (String(c.hub_id || '') !== cfg.HUB_ID || c.iss !== 'fairbank-sales') return deny(401, 'Session is not valid. Sign in again.');
const roles = Array.isArray(c.roles) ? c.roles : [];
if (!roles.includes('exec') && !roles.includes('admin')) return deny(403, 'This report is not available to you.');
const wq = String(cfg.query.weeks || '12').trim().toLowerCase();
let weeks = wq === 'all' ? 0 : parseInt(wq, 10);
if (weeks !== 0 && !(weeks >= 4 && weeks <= 52)) weeks = 12;
// days = N (7 to 90; the page sends 30, 2026-12-21): the last N days, today
// included, one chart column per day; weeks is then ignored.
let days = parseInt(String(cfg.query.days || ''), 10);
if (!(days >= 7 && days <= 90)) days = 0;
return { "ok": true, "weeks": weeks, "days": days };
` } } });

const okQ = ifElse({ version: 2, config: { name: 'OK?', position: [1100, -100], parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: [{ id: 'a7e3c1f0-0000-4000-8000-000000000002', leftValue: expr('{{ $json.ok }}'), rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} } } });

const pgNode = node({ type: 'n8n-nodes-base.postgres', version: 2.6, config: { name: 'Postgres: report', position: [1320, -200], credentials: PG,
  onError: 'continueRegularOutput', alwaysOutputData: true, executeOnce: true,
  parameters: { operation: 'executeQuery', query: `-- e-order-placement/nps-report. $1 = number of weeks, this one included;
-- 0 = all time, from the week of the first list add or send, whichever is
-- earlier (Chris, 2026-12-18: "a toggle for either last 3 months or all time").
-- $2 = number of days, today included; above 0 the buckets are days, not
-- weeks, and $1 is ignored (Chris, 2026-12-21: "last 30 days which shows
-- per-day"). The answer keeps the names weeks / week for either; summary.unit
-- says which ("week" or "day").
WITH
-- AskNicely's anonymised Privacy User is left out everywhere (Chris,
-- 2026-12-18: "let's completely ignore the privacy user"); the sync no
-- longer stores it either.
sends AS (
  SELECT * FROM asknicely_sends
  WHERE NOT (lower(btrim(coalesce(email, ''))) ~ '^privacy([-@.]|$)' OR lower(btrim(coalesce(name, ''))) = 'privacy user')
),
p AS (
  SELECT CASE WHEN $2::int > 0
      THEN ((now() AT TIME ZONE 'America/New_York')::date - ($2::int - 1))
      WHEN $1::int > 0
      THEN (date_trunc('week', now() AT TIME ZONE 'America/New_York') - ($1::int - 1) * interval '1 week')::date
      ELSE coalesce(date_trunc('week', least(
        (SELECT min(added_at) FROM nps_segment_members), (SELECT min(sent_at) FROM sends)) AT TIME ZONE 'America/New_York')::date,
        (date_trunc('week', now() AT TIME ZONE 'America/New_York') - 11 * interval '1 week')::date)
    END AS first_week,
    'America/New_York'::text AS tz,
    CASE WHEN $2::int > 0 THEN 'day' ELSE 'week' END AS unit
),
w AS (
  SELECT generate_series(p.first_week, (now() AT TIME ZONE p.tz)::date, ('1 ' || p.unit)::interval)::date AS week FROM p
),
entered AS (
  SELECT (date_trunc(p.unit, m.added_at AT TIME ZONE p.tz))::date AS week,
    count(DISTINCT contact_id) AS n,
    count(DISTINCT contact_id) FILTER (WHERE list_id = '792') AS ecomm,
    count(DISTINCT contact_id) FILTER (WHERE list_id = '802') AS branches
  FROM nps_segment_members m, p
  WHERE m.added_at >= p.first_week::timestamp AT TIME ZONE p.tz
  GROUP BY 1
),
sent AS (
  SELECT (date_trunc(p.unit, s.sent_at AT TIME ZONE p.tz))::date AS week,
    count(*) AS n,
    count(*) FILTER (WHERE s.segment = 'eComm') AS ecomm,
    count(*) FILTER (WHERE s.segment = 'branches') AS branches
  FROM sends s, p
  WHERE s.sent_at >= p.first_week::timestamp AT TIME ZONE p.tz
  GROUP BY 1
),
-- The totals, over the weeks shown (they were the last 30 days until the
-- range toggle, 2026-12-18): list entries, one per contact and list, and sends.
added30 AS (
  SELECT DISTINCT m.list_id, m.contact_id FROM nps_segment_members m, p WHERE m.added_at >= p.first_week::timestamp AT TIME ZONE p.tz
),
sends30 AS (
  SELECT s.* FROM sends s, p WHERE s.sent_at >= p.first_week::timestamp AT TIME ZONE p.tz
),
-- Every send in the chart's weeks, with how to match it: SMS sends by phone
-- (AskNicely gives them a made-up ...@sms.asknice.ly email), email sends by
-- email. Phones compare on their last 10 digits, so a leading 1 does not matter.
win AS MATERIALIZED (
  SELECT s.*,
    (s.sent_at >= p.first_week::timestamp AT TIME ZONE p.tz) AS in_win,
    (coalesce(s.delivery_method, '') = 'sms' OR coalesce(s.email, '') LIKE '%@sms.asknice.ly') AS is_sms,
    CASE WHEN s.email LIKE '%@sms.asknice.ly' THEN NULL ELSE s.email END AS real_email,
    CASE WHEN length(s.phone) >= 10 THEN right(s.phone, 10) END AS phone10
  FROM sends s, p
  WHERE s.sent_at >= p.first_week::timestamp AT TIME ZONE p.tz
    -- Answered in the weeks shown though sent before them: for the map only.
    OR s.responded_at >= p.first_week::timestamp AT TIME ZONE p.tz
),
-- HubSpot contacts (warehouse copy, hs contacts sync) whose email or phone is
-- on one of those sends. Preferred: on an NPS list, then not archived, then
-- the lowest id. MATERIALIZED so each is built once, not once per send.
hs_email AS MATERIALIZED (
  SELECT DISTINCT c.hs_id::text AS hs_id, lower(btrim(e)) AS email, coalesce(c.archived, false) AS archived
  FROM hs_contacts c, unnest(c.emails) e
  WHERE lower(btrim(e)) IN (SELECT real_email FROM win WHERE real_email IS NOT NULL)
),
hs_phone AS MATERIALIZED (
  SELECT DISTINCT c.hs_id::text AS hs_id, right(regexp_replace(ph, '\\D', '', 'g'), 10) AS phone10, coalesce(c.archived, false) AS archived
  FROM hs_contacts c, unnest(c.phones) ph
  WHERE length(regexp_replace(ph, '\\D', '', 'g')) >= 10
    AND right(regexp_replace(ph, '\\D', '', 'g'), 10) IN (SELECT phone10 FROM win WHERE phone10 IS NOT NULL)
),
members AS MATERIALIZED (
  SELECT DISTINCT contact_id::text AS hs_id FROM nps_segment_members
),
-- One HubSpot contact per email and per phone (the preference above), then
-- plain joins: a lookup per send was 10 s on the whole history.
best_email AS (
  SELECT DISTINCT ON (h.email) h.email, h.hs_id FROM hs_email h
  ORDER BY h.email, (h.hs_id IN (SELECT hs_id FROM members)) DESC, h.archived, length(h.hs_id), h.hs_id
),
best_phone AS (
  SELECT DISTINCT ON (h.phone10) h.phone10, h.hs_id FROM hs_phone h
  ORDER BY h.phone10, (h.hs_id IN (SELECT hs_id FROM members)) DESC, h.archived, length(h.hs_id), h.hs_id
),
matched AS (
  SELECT s.*, coalesce(bm.hs_id, bp.hs_id) AS hs_contact_id,
    CASE WHEN bm.hs_id IS NOT NULL THEN 'email' WHEN bp.hs_id IS NOT NULL THEN 'phone' END AS matched_by
  FROM win s
  LEFT JOIN best_email bm ON NOT s.is_sms AND bm.email = s.real_email
  LEFT JOIN best_phone bp ON s.is_sms AND bp.phone10 = s.phone10
),
-- One row per contact: its newest send, and how many sends it had in the
-- weeks shown. Unmatched sends stay, one row per AskNicely contact.
per_contact AS (
  SELECT DISTINCT ON (k) *, count(*) OVER (PARTITION BY k) AS sends_n
  FROM (SELECT m.*, coalesce('hs:' || m.hs_contact_id, 'an:' || m.contact_id, 'r:' || m.response_id) AS k FROM matched m WHERE m.in_win) x
  ORDER BY k, sent_at DESC
),
-- Each AskNicely contact's newest answer, whichever send it was for.
last_answer AS (
  SELECT DISTINCT ON (contact_id) contact_id, answer AS nps_score, responded_at AS nps_at, comment AS nps_comment
  FROM sends WHERE answer IS NOT NULL AND contact_id IS NOT NULL
  ORDER BY contact_id, responded_at DESC NULLS LAST
),
scored AS (
  SELECT pc.*, coalesce(la.nps_score, pc.answer) AS nps_score, coalesce(la.nps_at, pc.responded_at) AS nps_at,
    CASE WHEN la.contact_id IS NOT NULL THEN la.nps_comment ELSE pc.comment END AS nps_comment,
    row_number() OVER (ORDER BY pc.sent_at DESC) AS rn
  FROM per_contact pc LEFT JOIN last_answer la ON la.contact_id = pc.contact_id
),
listed0 AS (
  SELECT pc.*, c.hs_id AS hs_key, nullif(btrim(concat_ws(' ', c.firstname, c.lastname)), '') AS hs_name,
    c.firstname AS hs_first, c.lastname AS hs_last, c.title AS hs_title, c.emails AS hs_emails, c.phones AS hs_phones,
    to_jsonb(c)->>'all_phones' AS hs_all_phones
  FROM scored pc
  LEFT JOIN hs_contacts c ON c.hs_id::text = pc.hs_contact_id
  -- The newest 2,000, and everyone with a score.
  WHERE pc.rn <= 2000 OR pc.nps_score IS NOT NULL
),
-- The contact's customers (hs_contact_companies, as the Contacts page's
-- contacts list builds them, without the order counts), for the contact
-- sidebar the page opens on a row click (Chris, 2026-12-18: "clicking on the
-- contact should open that contacts customer ... in the same way as it works
-- on the contact page").
listed AS (
  SELECT l.*, cu.customers
  FROM listed0 l
  LEFT JOIN LATERAL (
    SELECT json_agg(json_build_object('hs_id', h.hs_id, 'e_customer_id', h.e_customer_id, 'name', h.name, 'flag', h.billto_shipto_flag,
        'address', concat_ws(', ', NULLIF(btrim(h.address), ''), NULLIF(btrim(h.address2), ''), NULLIF(btrim(h.city), ''),
          NULLIF(btrim(concat_ws(' ', NULLIF(btrim(h.state_2char), ''), NULLIF(btrim(h.zip), ''))), '')),
        'owner_name', (SELECT NULLIF(btrim(concat_ws(' ', o.first_name, o.last_name)), '') FROM hs_owners o WHERE o.id = h.owner_id))
      ORDER BY lower(h.name), h.hs_id) AS customers
    FROM hs_contact_companies cc
    JOIN hs_customers h ON h.hs_id = cc.company_id AND NOT coalesce(h.archived, false)
    WHERE l.hs_key IS NOT NULL AND cc.contact_id = l.hs_key
  ) cu ON true
),
-- Where the contacts who answered are: the first of their customers that has
-- coordinates.
geo AS (
  SELECT DISTINCT ON (cc.contact_id) cc.contact_id::text AS hs_id, h.name AS customer, h.city, h.state_2char AS state, h.latitude, h.longitude
  FROM hs_contact_companies cc
  JOIN hs_customers h ON h.hs_id = cc.company_id AND NOT coalesce(h.archived, false)
  WHERE cc.contact_id IN (SELECT hs_contact_id FROM matched WHERE answer IS NOT NULL AND hs_contact_id IS NOT NULL)
    AND h.latitude IS NOT NULL AND h.longitude IS NOT NULL AND NOT (h.latitude = 0 AND h.longitude = 0)
  ORDER BY cc.contact_id, lower(h.name), h.hs_id
),
answers AS (
  SELECT s.responded_at, (s.responded_at AT TIME ZONE p.tz)::date AS d, s.answer, s.segment, s.comment,
    m.response_id IS NOT NULL AS shown, m.hs_contact_id, g.customer, g.city, g.state, g.latitude, g.longitude,
    coalesce(nullif(btrim(concat_ws(' ', c.firstname, c.lastname)), ''), s.name) AS name
  FROM sends s CROSS JOIN p
  LEFT JOIN matched m ON m.response_id = s.response_id AND m.responded_at >= p.first_week::timestamp AT TIME ZONE p.tz
  LEFT JOIN geo g ON g.hs_id = m.hs_contact_id
  LEFT JOIN hs_contacts c ON c.hs_id::text = m.hs_contact_id
  WHERE s.answer IS NOT NULL AND s.responded_at IS NOT NULL
)
SELECT json_build_object(
  'weeks', (SELECT json_agg(json_build_object('week', w.week,
      'entered', coalesce(en.n, 0), 'entered_ecomm', coalesce(en.ecomm, 0), 'entered_branches', coalesce(en.branches, 0),
      'sent', coalesce(se.n, 0), 'sent_ecomm', coalesce(se.ecomm, 0), 'sent_branches', coalesce(se.branches, 0)) ORDER BY w.week)
    FROM w LEFT JOIN entered en ON en.week = w.week LEFT JOIN sent se ON se.week = w.week),
  'contacts', (SELECT coalesce(json_agg(json_build_object('hs_contact_id', hs_contact_id, 'matched_by', matched_by,
      'name', coalesce(hs_name, name), 'email', real_email, 'phone', CASE WHEN is_sms THEN phone END,
      'segment', segment, 'delivery', CASE WHEN is_sms THEN 'sms' ELSE coalesce(delivery_method, 'email') END,
      'order_id', order_id, 'writer', writer, 'sends', sends_n,
      'sent_at', sent_at, 'opened_at', opened_at, 'responded_at', responded_at, 'answer', answer,
      'nps_score', nps_score, 'nps_at', nps_at, 'nps_comment', nps_comment,
      -- The HubSpot contact, shaped like e-order-placement/contacts' rows.
      'contact', CASE WHEN hs_key IS NOT NULL THEN json_build_object('id', hs_contact_id,
        'firstname', coalesce(hs_first, ''), 'lastname', coalesce(hs_last, ''), 'title', coalesce(hs_title, ''),
        'emails', to_json(coalesce(hs_emails, '{}'::text[])), 'phones', to_json(coalesce(hs_phones, '{}'::text[])),
        'all_phones', coalesce(hs_all_phones, ''), 'customers', coalesce(customers, '[]'::json), 'suggest', '[]'::json) END
      ) ORDER BY sent_at DESC), '[]'::json)
    FROM listed),
  'answers', (SELECT coalesce(json_agg(CASE WHEN shown
      THEN json_build_object('d', d, 'a', answer, 's', segment, 'c', comment, 'name', name, 'id', hs_contact_id, 'customer', customer,
        'city', city, 'state', state, 'lat', latitude::float8, 'lng', longitude::float8)
      ELSE json_build_object('d', d, 'a', answer, 's', segment) END ORDER BY responded_at), '[]'::json)
    FROM answers),
  'summary', json_build_object(
    'today', (SELECT (now() AT TIME ZONE tz)::date FROM p),
    'last_sync', (SELECT max(last_seen_at) FROM nps_segment_members),
    'last_send_sync', (SELECT max(last_seen_at) FROM asknicely_sends),
    'last_sent', (SELECT max(sent_at) FROM sends),
    'first_sent', (SELECT min(sent_at) FROM sends),
    'first_added', (SELECT min(added_at) FROM nps_segment_members),
    'first_week', (SELECT first_week FROM p),
    'unit', (SELECT unit FROM p),
    'added_total', (SELECT count(DISTINCT contact_id) FROM added30),
    'added_ecomm', (SELECT count(*) FROM added30 WHERE list_id = '792'),
    'added_branches', (SELECT count(*) FROM added30 WHERE list_id = '802'),
    'sent_total', (SELECT count(*) FROM sends30),
    'sent_ecomm', (SELECT count(*) FROM sends30 WHERE segment = 'eComm'),
    'sent_branches', (SELECT count(*) FROM sends30 WHERE segment = 'branches'),
    'answered_total', (SELECT count(*) FROM sends30 WHERE responded_at IS NOT NULL),
    'answered_ecomm', (SELECT count(*) FROM sends30 WHERE responded_at IS NOT NULL AND segment = 'eComm'),
    'answered_branches', (SELECT count(*) FROM sends30 WHERE responded_at IS NOT NULL AND segment = 'branches'),
    -- Matching, over every send in the weeks shown.
    'email_sends', (SELECT count(*) FROM matched WHERE in_win AND NOT is_sms),
    'email_matched', (SELECT count(*) FROM matched WHERE in_win AND NOT is_sms AND hs_contact_id IS NOT NULL),
    'sms_sends', (SELECT count(*) FROM matched WHERE in_win AND is_sms),
    'sms_matched', (SELECT count(*) FROM matched WHERE in_win AND is_sms AND hs_contact_id IS NOT NULL),
    'contacts_total', (SELECT count(*) FROM per_contact),
    'contacts_with_customer', (SELECT count(*) FROM per_contact pc JOIN hs_contacts c ON c.hs_id::text = pc.hs_contact_id
      WHERE EXISTS (SELECT 1 FROM hs_contact_companies cc JOIN hs_customers h ON h.hs_id = cc.company_id AND NOT coalesce(h.archived, false)
        WHERE cc.contact_id = c.hs_id))
  )
) AS r;
`, options: { queryReplacement: expr("{{ [$('Check').first().json.weeks, $('Check').first().json.days] }}") } } } });

const shape = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Shape', position: [1540, -200],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `const pg = ($('Postgres: report').first().json || {}).r;
if (!pg) return { "statusCode": 500, "body": { "error": "The warehouse did not answer. Try again in a minute." } };
return { "statusCode": 200, "body": Object.assign({ "success": true, "hubspot_portal": "43793456" }, pg) };
` } } });

const respond = node({ type: 'n8n-nodes-base.respondToWebhook', version: 1.1, config: { name: 'Respond', position: [1760, 0],
  parameters: { respondWith: 'json', responseBody: expr('{{ JSON.stringify($json.body) }}'), options: { responseCode: expr('{{ $json.statusCode || 200 }}') } } } });

export default workflow('nps-report', 'e-order-placement: nps report')
  .add(hook).to(readToken).to(hasToken
    .onTrue(verify.to(check).to(okQ
      .onTrue(pgNode.to(shape).to(respond))
      .onFalse(respond)))
    .onFalse(respond));
