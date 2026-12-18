import { workflow, node, trigger, ifElse, expr } from '@n8n/workflow-sdk';

// e-order-placement: nps report (2026-12-17, on request: an NPS survey report
// for Holli McCormick, "are customers who order actually getting surveyed, and
// is the weekly survey count right?"). GET e-order-placement/nps-report,
// read-only, exec and admin roles only (the token's roles claim). Page:
// docs/nps/ (not linked anywhere, URL only, user 2026-12-17).
// Reads nps_segment_members (filled hourly by nps survey sync,
// nps-survey-sync.sdk.js). Weeks start Monday, US/Eastern like the other
// reports. Answers:
//   weeks:   [{ week "YYYY-MM-DD", entered, entered_ecomm, entered_branches,
//              surveyed }]: contacts that joined a segment that week (each
//              contact once a week, even if it joined both) and contacts whose
//              latest survey send (asknicely_recent_survey_date) falls in it.
//   missing: contacts that joined in the last 30 days and were not surveyed:
//            no send on or after the day they joined, and none in the 6 months
//            before (AskNicely resurveys a contact at most every 6 months, so
//            those are "skipped", not missed). Newest first, at most 200.
//   summary: last survey sent, last sync, counts for the 30 days.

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
-- Each entry with its status: surveyed (a send on or after the day it
-- joined), skipped (a send in the 6 months before), else not surveyed.
e AS (
  SELECT m.*,
    (date_trunc('week', m.added_at AT TIME ZONE p.tz))::date AS week,
    CASE
      WHEN m.survey_sent_at >= date_trunc('day', m.added_at AT TIME ZONE p.tz) AT TIME ZONE p.tz THEN 'surveyed'
      WHEN m.survey_sent_at >= m.added_at - interval '6 months' THEN 'skipped'
      ELSE 'not_surveyed'
    END AS status
  FROM nps_segment_members m, p
),
entered AS (
  SELECT week, count(DISTINCT contact_id) AS n,
    count(DISTINCT contact_id) FILTER (WHERE list_id = '792') AS ecomm,
    count(DISTINCT contact_id) FILTER (WHERE list_id = '802') AS branches
  FROM e, p WHERE week >= p.first_week GROUP BY week
),
sent AS (
  SELECT (date_trunc('week', s.survey_sent_at AT TIME ZONE p.tz))::date AS week, count(*) AS n
  FROM (SELECT DISTINCT contact_id, survey_sent_at FROM nps_segment_members WHERE survey_sent_at IS NOT NULL) s, p
  WHERE s.survey_sent_at >= p.first_week::timestamp AT TIME ZONE p.tz
  GROUP BY 1
),
-- Last 30 days, one line per contact (a contact in both segments shows once).
recent AS (
  SELECT contact_id,
    bool_or(status = 'surveyed') AS surveyed,
    bool_or(status = 'skipped') AS skipped,
    max(added_at) AS added_at,
    string_agg(DISTINCT segment, ', ') AS segments
  FROM e WHERE added_at >= now() - interval '30 days'
  GROUP BY contact_id
),
missing AS (
  SELECT r.contact_id, r.added_at, r.segments, x.firstname, x.lastname, x.email, x.order_id, x.writer, x.ship_date
  FROM recent r
  JOIN LATERAL (
    SELECT * FROM nps_segment_members m WHERE m.contact_id = r.contact_id ORDER BY m.added_at DESC LIMIT 1
  ) x ON true
  WHERE NOT r.surveyed AND NOT r.skipped
  ORDER BY r.added_at DESC
)
SELECT json_build_object(
  'weeks', (SELECT json_agg(json_build_object('week', w.week, 'entered', coalesce(en.n, 0),
      'entered_ecomm', coalesce(en.ecomm, 0), 'entered_branches', coalesce(en.branches, 0),
      'surveyed', coalesce(s.n, 0)) ORDER BY w.week)
    FROM w LEFT JOIN entered en ON en.week = w.week LEFT JOIN sent s ON s.week = w.week),
  'missing', (SELECT coalesce(json_agg(json_build_object('contact_id', contact_id, 'name', NULLIF(btrim(concat_ws(' ', firstname, lastname)), ''),
      'email', email, 'segments', segments, 'order_id', order_id, 'writer', writer, 'ship_date', ship_date, 'added_at', added_at) ORDER BY added_at DESC), '[]'::json)
    FROM (SELECT * FROM missing LIMIT 200) t),
  'summary', json_build_object(
    'last_survey_sent', (SELECT max(survey_sent_at) FROM nps_segment_members),
    'last_sync', (SELECT max(last_seen_at) FROM nps_segment_members),
    'recent_total', (SELECT count(*) FROM recent),
    'recent_surveyed', (SELECT count(*) FROM recent WHERE surveyed),
    'recent_skipped', (SELECT count(*) FROM recent WHERE skipped AND NOT surveyed),
    'recent_missing', (SELECT count(*) FROM missing)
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
