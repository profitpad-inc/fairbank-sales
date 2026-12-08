import { workflow, node, trigger, ifElse, expr } from '@n8n/workflow-sdk';

// e-order-placement: admin dashboard (2026-12-08, on request: "in the users
// pane, similar to the outlook sync, i'd like to add a dashboard tab").
// GET e-order-placement/admin/dashboard?months=7, admins only, read-only.
// Three pairs of monthly counts per rep, the sales-site versions of the
// HubSpot reports 349638278 / 349636378 (deals), 349641160 / 349641345
// (contacts) and 349641997 / 349642069 (customers):
//   webtool: rows of the warehouse table fairbank_sales_activity (2026-12-08,
//            on request: "swap to a postgres table for user activities"),
//            written by create order, contact create, new prospect and new
//            customer; counted by the rep in its e_user_id. It also answers
//            quote and confirmation sends per rep (sends), which the page
//            does not chart yet.
//   eclipse: deals = Eclipse generations in e_sorders_v2 by writer and order
//            date, minus the logged webtool orders; contacts and customers =
//            HubSpot records with source "n8n" or "Eclipse-Celigo-HubSpot",
//            minus the logged webtool ones, counted by owner. (The warehouse
//            copies hs_contacts / hs_customers keep no created date or source,
//            so these two still come from HubSpot.)
// "Outside Sales" (user, 2026-12-08) = HubSpot users with an Eclipse user id
// (hs_users.e_user_id); anyone else is left out.

const JWT = { jwtAuth: { id: '6sDOPAJdRYI8fpxX', name: 'Fairbank session (JWT)' } };
const PG = { postgres: { id: 'wiJjdZBJJ71KnbxL', name: 'fairbank warehouse' } };
const HSW = { hubspotApi: { id: 'sVf2mkwjVlflhBbV', name: 'Fairbank Webtool' } };

const hook = trigger({ type: 'n8n-nodes-base.webhook', version: 2, config: { name: 'Webhook', position: [0, 0], credentials: JWT,
  parameters: { httpMethod: 'GET', path: 'e-order-placement/admin/dashboard', responseMode: 'responseNode', authentication: 'jwtAuth', options: { allowedOrigins: '*' } } } });

const readToken = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Read token', position: [220, 0],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// Admins (Eclipse user ids, upper case): keep in step with ADMIN_USERS in
// docs/order-placement/rail.js and the admin users flow.
const ADMINS = ['BECCHR'];
const HUB_ID = '43793456';
const item = $input.first().json;
const h = item.headers || {};
const m = String(h.authorization || '').match(/^Bearer\\s+(\\S+)$/i);
if (!m) return { "ok": false, "statusCode": 401, "body": { "error": "No session token." } };
return { "ok": true, "token": m[1], "ADMINS": ADMINS, "HUB_ID": HUB_ID, "query": item.query || {} };
` } } });

const hasToken = ifElse({ version: 2, config: { name: 'Has token?', position: [440, 0], parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: [{ id: 'd5b1a0e0-0000-4000-8000-000000000001', leftValue: expr('{{ $json.ok }}'), rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} } } });

const verify = node({ type: 'n8n-nodes-base.jwt', version: 1, config: { name: 'Verify session', position: [660, -100], credentials: JWT,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { operation: 'verify', token: expr('{{ $json.token }}'), options: { algorithm: 'HS256' } } } });

const check = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Check', position: [880, -100],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// Admins only. months = how many calendar months to show, this one included
// (default 7, 1 to 24). Months are US/Eastern, like the HubSpot reports.
const cfg = $('Read token').first().json;
const r = $input.first().json || {};
const deny = (status, msg) => ({ "ok": false, "statusCode": status, "body": { "error": msg } });
if (r.error) return deny(401, 'Session is not valid. Sign in again.');
const c = r.payload || r;
if (String(c.hub_id || '') !== cfg.HUB_ID || c.iss !== 'fairbank-sales') return deny(401, 'Session is not valid. Sign in again.');
const me = String(c.e_user_id || '').trim().toUpperCase();
if (!cfg.ADMINS.includes(me)) return deny(403, 'Only admins can open this page.');
let months = parseInt(String(cfg.query.months || '7'), 10);
if (!(months >= 1 && months <= 24)) months = 7;
const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));
const y = now.getFullYear(), mo = now.getMonth();
const list = [];
for (let i = months - 1; i >= 0; i--) {
  const d = new Date(y, mo - i, 1);
  list.push(d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'));
}
const since = list[0] + '-01';
// Midnight US/Eastern as UTC (05:00Z; 04:00Z in summer, so a record made in the
// first hour of a summer month may be missed; the month itself comes from Shape).
const sinceMs = String(Date.UTC(+list[0].slice(0, 4), +list[0].slice(5, 7) - 1, 1, 4));
const SRC = ['n8n', 'Eclipse-Celigo-HubSpot'];
const recordSearch = { filterGroups: [{ filters: [
  { propertyName: 'hs_object_source_detail_1', operator: 'IN', values: SRC },
  { propertyName: 'createdate', operator: 'GTE', value: sinceMs },
] }] };
return { "ok": true, "months": list, "since": since, "recordSearch": JSON.stringify(recordSearch) };
` } } });

const okQ = ifElse({ version: 2, config: { name: 'OK?', position: [1100, -100], parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: [{ id: 'd5b1a0e0-0000-4000-8000-000000000002', leftValue: expr('{{ $json.ok }}'), rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} } } });

const pgNode = node({ type: 'n8n-nodes-base.postgres', version: 2.6, config: { name: 'Postgres: activity, orders and users', position: [1320, -200], credentials: PG,
  onError: 'continueRegularOutput', alwaysOutputData: true, executeOnce: true,
  parameters: { operation: 'executeQuery', query: `-- e-order-placement/admin/dashboard: outside sales users, the webtool activity log
-- and Eclipse orders per rep and month (months in US/Eastern).
-- $1 first day shown (date).
WITH p AS (SELECT $1::date AS since, ($1::date::timestamp AT TIME ZONE 'America/New_York') AS since_ts),
u AS (
  SELECT DISTINCT ON (upper(btrim(u.e_user_id))) upper(btrim(u.e_user_id)) AS e_user_id, o.id AS owner_id,
    NULLIF(btrim(concat_ws(' ', o.first_name, o.last_name)), '') AS name
  FROM hs_users u LEFT JOIN hs_owners o ON o.user_id = u.hs_internal_user_id AND NOT o.archived
  WHERE btrim(coalesce(u.e_user_id, '')) <> ''
  ORDER BY upper(btrim(u.e_user_id)), o.id NULLS LAST
),
w AS (
  SELECT CASE a.activity WHEN 'order_created' THEN 'deals' WHEN 'contact_created' THEN 'contacts'
      WHEN 'prospect_created' THEN 'customers' WHEN 'customer_created' THEN 'customers'
      WHEN 'quote_sent' THEN 'quotes' WHEN 'confirmation_sent' THEN 'confirmations' END AS k,
    to_char(a.logged_at AT TIME ZONE 'America/New_York', 'YYYY-MM') AS m, upper(btrim(a.e_user_id)) AS who, count(*) AS n
  FROM fairbank_sales_activity a, p
  WHERE a.logged_at >= p.since_ts AND upper(btrim(a.e_user_id)) IN (SELECT e_user_id FROM u)
  GROUP BY 1, 2, 3
),
d AS (
  SELECT to_char(s.order_date, 'YYYY-MM') AS m, upper(btrim(s.writer)) AS who, count(*) AS n
  FROM e_sorders_v2 s, p
  WHERE s.order_date >= p.since AND upper(btrim(s.writer)) IN (SELECT e_user_id FROM u)
    AND NOT EXISTS (SELECT 1 FROM fairbank_sales_activity a WHERE a.activity = 'order_created' AND a.ref_id = s.e_sorder_id)
  GROUP BY 1, 2
)
SELECT json_build_object(
  'users', (SELECT coalesce(json_agg(json_build_object('e_user_id', e_user_id, 'owner_id', owner_id, 'name', name)), '[]'::json) FROM u),
  'orders', (SELECT coalesce(json_agg(json_build_array(m, who, n) ORDER BY m, who), '[]'::json) FROM d),
  'webtool', (SELECT coalesce(json_object_agg(k, rows), '{}'::json) FROM (
    SELECT k, json_agg(json_build_array(m, who, n) ORDER BY m, who) AS rows FROM w WHERE k IS NOT NULL GROUP BY k) x),
  'skip_contacts', (SELECT coalesce(json_agg(DISTINCT hs_object_id), '[]'::json) FROM fairbank_sales_activity
    WHERE activity = 'contact_created' AND hs_object_id IS NOT NULL),
  'skip_companies', (SELECT coalesce(json_agg(DISTINCT hs_object_id), '[]'::json) FROM fairbank_sales_activity
    WHERE activity IN ('prospect_created', 'customer_created') AND hs_object_id IS NOT NULL),
  'skip_customers', (SELECT coalesce(json_agg(DISTINCT e_customer_id), '[]'::json) FROM fairbank_sales_activity
    WHERE activity = 'customer_created' AND e_customer_id IS NOT NULL),
  'first_activity', (SELECT min(logged_at) FROM fairbank_sales_activity)
) AS r;
`, options: { queryReplacement: expr("{{ [$('Check').first().json.since] }}") } } } });

const hsContacts = node({ type: 'CUSTOM.hubspotApi', version: 1, config: { name: 'HubSpot: contacts', position: [1540, -200], credentials: HSW,
  onError: 'continueRegularOutput', alwaysOutputData: true, executeOnce: true,
  parameters: { resource: 'objects', objectType: '0-1', operation: 'search', searchInputMode: 'json',
    filterJson: expr("{{ $('Check').first().json.recordSearch }}"),
    returnAll: true, returnAllMode: 'allInOne', maxPages: 50, properties: ['createdate', 'hubspot_owner_id'] } } });

const hsCompanies = node({ type: 'CUSTOM.hubspotApi', version: 1, config: { name: 'HubSpot: customers', position: [1760, -200], credentials: HSW,
  onError: 'continueRegularOutput', alwaysOutputData: true, executeOnce: true,
  parameters: { resource: 'objects', objectType: '0-2', operation: 'search', searchInputMode: 'json',
    filterJson: expr("{{ $('Check').first().json.recordSearch }}"),
    returnAll: true, returnAllMode: 'allInOne', maxPages: 50, properties: ['createdate', 'hubspot_owner_id', 'e_customer_id'] } } });

const shape = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Shape', position: [1980, -200],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// Rows are [month "YYYY-MM", Eclipse user id, count].
const chk = $('Check').first().json;
const warnings = [];
const pg = ($('Postgres: activity, orders and users').first().json || {}).r;
if (!pg) warnings.push('The warehouse did not answer, so the webtool counts, Eclipse orders and rep names are missing.');
const users = (pg && pg.users) || [];
const byOwner = {};
users.forEach((u) => { if (u.owner_id) byOwner[String(u.owner_id)] = u.e_user_id; });
const inRange = {};
chk.months.forEach((m) => { inRange[m] = true; });
// Month in US/Eastern without toLocaleString (slow in the code sandbox): DST
// runs from the second Sunday of March 2:00 to the first Sunday of November 2:00.
const dst = {};
const dstOf = (y) => {
  if (!dst[y]) {
    const mar = (7 - new Date(Date.UTC(y, 2, 1)).getUTCDay()) % 7;
    const nov = (7 - new Date(Date.UTC(y, 10, 1)).getUTCDay()) % 7;
    dst[y] = [Date.UTC(y, 2, 8 + mar, 7), Date.UTC(y, 10, 1 + nov, 6)];
  }
  return dst[y];
};
const monthOf = (v) => {
  const ms = /^\\d+$/.test(String(v)) ? Number(v) : Date.parse(v);
  if (!isFinite(ms)) return '';
  const r = dstOf(new Date(ms).getUTCFullYear());
  return new Date(ms - (ms >= r[0] && ms < r[1] ? 4 : 5) * 3600000).toISOString().slice(0, 7);
};
const recs = (name) => {
  const all = $(name).all();
  const err = all.find((i) => i.json && i.json.error);
  if (err) warnings.push(name.replace('HubSpot: ', 'HubSpot ') + ' could not be read: ' + String(err.json.error.message || err.json.error).slice(0, 200));
  return all.flatMap((i) => Array.isArray(i.json.results) ? i.json.results : (i.json.id ? [i.json] : []));
};
const setOf = (a) => { const o = {}; (a || []).forEach((x) => { o[String(x)] = true; }); return o; };
const skipContacts = setOf(pg && pg.skip_contacts);
const skipCompanies = setOf(pg && pg.skip_companies);
const skipCustomers = setOf(pg && pg.skip_customers);
const tally = (list, skip) => {
  const t = {};
  list.forEach((r) => {
    const p = r.properties || {};
    if (skip(r, p)) return;
    const m = monthOf(p.createdate);
    const who = byOwner[String(p.hubspot_owner_id || '')] || '';
    if (!m || !inRange[m] || !who) return;
    const k = m + '|' + who;
    t[k] = (t[k] || 0) + 1;
  });
  return Object.keys(t).sort().map((k) => { const [m, who] = k.split('|'); return [m, who, t[k]]; });
};
const contacts = recs('HubSpot: contacts');
const companies = recs('HubSpot: customers');
const wt = (pg && pg.webtool) || {};
const reports = {
  deals: { webtool: wt.deals || [], eclipse: (pg && pg.orders) || [] },
  contacts: { webtool: wt.contacts || [], eclipse: tally(contacts, (r) => skipContacts[String(r.id)]) },
  customers: { webtool: wt.customers || [], eclipse: tally(companies, (r, p) => skipCompanies[String(r.id)] || skipCustomers[String(p.e_customer_id || '').trim()]) },
};
const since = pg && pg.first_activity ? String(pg.first_activity).slice(0, 10) : null;
return { "statusCode": 200, "body": { "success": true, "months": chk.months, "users": users, "reports": reports,
  "sends": { quotes: wt.quotes || [], confirmations: wt.confirmations || [] },
  // e_sorders started logging Eclipse orders on 2026-08-24 (min(row_created_at), read 2026-12-08).
  "orders_logged_since": "2026-08-24",
  "activity_logged_since": since, "webtool_marked_since": since, "warnings": warnings } };
` } } });

const respond = node({ type: 'n8n-nodes-base.respondToWebhook', version: 1.1, config: { name: 'Respond', position: [2200, 0],
  parameters: { respondWith: 'json', responseBody: expr('{{ JSON.stringify($json.body) }}'), options: { responseCode: expr('{{ $json.statusCode || 200 }}') } } } });

export default workflow('admin-dashboard', 'e-order-placement: admin dashboard')
  .add(hook).to(readToken).to(hasToken
    .onTrue(verify.to(check).to(okQ
      .onTrue(pgNode.to(hsContacts).to(hsCompanies).to(shape).to(respond))
      .onFalse(respond)))
    .onFalse(respond));
