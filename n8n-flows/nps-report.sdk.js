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
//           wins a tie, then not archived, then the lowest id. Sends matching
//           no contact stay, matched_by null, one row per AskNicely contact.
//   summary: last syncs, last send, counts for the 30 days per list, and the
//           match counts (email_sends / email_matched, sms_sends / sms_matched)
//           over the weeks shown.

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
// included (default 12, 4 to 52).
const cfg = $('Read token').first().json;
const r = $input.first().json || {};
const deny = (status, msg) => ({ "ok": false, "statusCode": status, "body": { "error": msg } });
if (r.error) return deny(401, 'Session is not valid. Sign in again.');
const c = r.payload || r;
if (String(c.hub_id || '') !== cfg.HUB_ID || c.iss !== 'fairbank-sales') return deny(401, 'Session is not valid. Sign in again.');
const roles = Array.isArray(c.roles) ? c.roles : [];
if (!roles.includes('exec') && !roles.includes('admin')) return deny(403, 'This report is not available to you.');
let weeks = parseInt(String(cfg.query.weeks || '12'), 10);
if (!(weeks >= 4 && weeks <= 52)) weeks = 12;
return { "ok": true, "weeks": weeks };
` } } });

const okQ = ifElse({ version: 2, config: { name: 'OK?', position: [1100, -100], parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: [{ id: 'a7e3c1f0-0000-4000-8000-000000000002', leftValue: expr('{{ $json.ok }}'), rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} } } });

const pgNode = node({ type: 'n8n-nodes-base.postgres', version: 2.6, config: { name: 'Postgres: report', position: [1320, -200], credentials: PG,
  onError: 'continueRegularOutput', alwaysOutputData: true, executeOnce: true,
  parameters: { operation: 'executeQuery', query: `-- e-order-placement/nps-report. $1 = number of weeks, this one included.
WITH p AS (
  SELECT (date_trunc('week', now() AT TIME ZONE 'America/New_York') - ($1::int - 1) * interval '1 week')::date AS first_week,
    'America/New_York'::text AS tz
),
w AS (
  SELECT generate_series(p.first_week, (now() AT TIME ZONE p.tz)::date, interval '1 week')::date AS week FROM p
),
entered AS (
  SELECT (date_trunc('week', m.added_at AT TIME ZONE p.tz))::date AS week,
    count(DISTINCT contact_id) AS n,
    count(DISTINCT contact_id) FILTER (WHERE list_id = '792') AS ecomm,
    count(DISTINCT contact_id) FILTER (WHERE list_id = '802') AS branches
  FROM nps_segment_members m, p
  WHERE m.added_at >= p.first_week::timestamp AT TIME ZONE p.tz
  GROUP BY 1
),
sent AS (
  SELECT (date_trunc('week', s.sent_at AT TIME ZONE p.tz))::date AS week,
    count(*) AS n,
    count(*) FILTER (WHERE s.segment = 'eComm') AS ecomm,
    count(*) FILTER (WHERE s.segment = 'branches') AS branches
  FROM asknicely_sends s, p
  WHERE s.sent_at >= p.first_week::timestamp AT TIME ZONE p.tz
  GROUP BY 1
),
-- List entries in the last 30 days, one per contact and list.
added30 AS (
  SELECT DISTINCT list_id, contact_id FROM nps_segment_members WHERE added_at >= now() - interval '30 days'
),
sends30 AS (
  SELECT * FROM asknicely_sends WHERE sent_at >= now() - interval '30 days'
),
-- Every send in the chart's weeks, with how to match it: SMS sends by phone
-- (AskNicely gives them a made-up ...@sms.asknice.ly email), email sends by
-- email. Phones compare on their last 10 digits, so a leading 1 does not matter.
win AS MATERIALIZED (
  SELECT s.*,
    (coalesce(s.delivery_method, '') = 'sms' OR coalesce(s.email, '') LIKE '%@sms.asknice.ly') AS is_sms,
    CASE WHEN s.email LIKE '%@sms.asknice.ly' THEN NULL ELSE s.email END AS real_email,
    CASE WHEN length(s.phone) >= 10 THEN right(s.phone, 10) END AS phone10
  FROM asknicely_sends s, p
  WHERE s.sent_at >= p.first_week::timestamp AT TIME ZONE p.tz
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
matched AS (
  SELECT s.*, coalesce(bm.hs_id, bp.hs_id) AS hs_contact_id,
    CASE WHEN bm.hs_id IS NOT NULL THEN 'email' WHEN bp.hs_id IS NOT NULL THEN 'phone' END AS matched_by
  FROM win s
  LEFT JOIN LATERAL (
    SELECT h.hs_id FROM hs_email h
    WHERE NOT s.is_sms AND h.email = s.real_email
    ORDER BY (h.hs_id IN (SELECT hs_id FROM members)) DESC, h.archived, length(h.hs_id), h.hs_id LIMIT 1
  ) bm ON true
  LEFT JOIN LATERAL (
    SELECT h.hs_id FROM hs_phone h
    WHERE s.is_sms AND h.phone10 = s.phone10
    ORDER BY (h.hs_id IN (SELECT hs_id FROM members)) DESC, h.archived, length(h.hs_id), h.hs_id LIMIT 1
  ) bp ON true
),
-- One row per contact: its newest send, and how many sends it had in the
-- weeks shown. Unmatched sends stay, one row per AskNicely contact.
per_contact AS (
  SELECT DISTINCT ON (k) *, count(*) OVER (PARTITION BY k) AS sends_n
  FROM (SELECT m.*, coalesce('hs:' || m.hs_contact_id, 'an:' || m.contact_id, 'r:' || m.response_id) AS k FROM matched m) x
  ORDER BY k, sent_at DESC
),
listed AS (
  SELECT pc.*, nullif(btrim(concat_ws(' ', c.firstname, c.lastname)), '') AS hs_name
  FROM per_contact pc
  LEFT JOIN hs_contacts c ON c.hs_id::text = pc.hs_contact_id
  ORDER BY pc.sent_at DESC
  LIMIT 2000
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
      'sent_at', sent_at, 'opened_at', opened_at, 'responded_at', responded_at, 'answer', answer) ORDER BY sent_at DESC), '[]'::json)
    FROM listed),
  'summary', json_build_object(
    'last_sync', (SELECT max(last_seen_at) FROM nps_segment_members),
    'last_send_sync', (SELECT max(last_seen_at) FROM asknicely_sends),
    'last_sent', (SELECT max(sent_at) FROM asknicely_sends),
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
    'email_sends', (SELECT count(*) FROM matched WHERE NOT is_sms),
    'email_matched', (SELECT count(*) FROM matched WHERE NOT is_sms AND hs_contact_id IS NOT NULL),
    'sms_sends', (SELECT count(*) FROM matched WHERE is_sms),
    'sms_matched', (SELECT count(*) FROM matched WHERE is_sms AND hs_contact_id IS NOT NULL),
    'contacts_total', (SELECT count(*) FROM per_contact)
  )
) AS r;
`, options: { queryReplacement: expr("{{ [$('Check').first().json.weeks] }}") } } } });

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
