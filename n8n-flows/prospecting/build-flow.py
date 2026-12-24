#!/usr/bin/python3
# Writes n8n-flows/prospecting.json (GET e-order-placement/prospecting) from
# n8n-flows/reports.json: same webhook (JWT), Valid? check, owner cache and
# Respond nodes; its own Validate, Build and Shape code. Run from the repo root:
#   /usr/bin/python3 n8n-flows/prospecting/build-flow.py
import copy
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
FLOWS = os.path.dirname(HERE)

VALIDATE = r"""// Prospecting (docs/prospecting/), read-only, from the fairbank warehouse
// (hs_customers.prospecting_stage, HubSpot company property `prospecting_stage`).
//   ?stage=new|attempting|connected|nurture|qualified|customer|disqualified  (default new; prospect, the old name, means qualified)
//   &owner=mine|all     mine (default) = the rep's HubSpot owner (from e_user_id)
//   &owner_id=N|none    one HubSpot owner, or companies with no owner; replaces mine
//   &e_user_id=X        the rep (the page's FB_USER, so acting as a rep works)
//   &report=qualified|first_purchase   the monthly report behind a metric box (2026-12-23); stage is then ignored
//   &report=summary       both reports' counts by owner and month since 2025-01 (2026-12-23), no year
//   &year=2025 or later   with report: that year only; without it, everything since 2026-01-01
const p = $input.first().json.query || {};
const bad = (msg) => ({ "ok": false, "statusCode": 400, "body": { "error": msg } });
const STAGES = ['new', 'attempting', 'connected', 'nurture', 'qualified', 'customer', 'disqualified'];
const stage0 = String(p.stage || 'new').toLowerCase();
const stage = stage0 === 'prospect' ? 'qualified' : stage0;
if (!STAGES.includes(stage)) return bad('Bad stage');
const report = String(p.report || '').toLowerCase();
if (report && !['qualified', 'first_purchase', 'summary'].includes(report)) return bad('Bad report');
const year = String(p.year || '');
if (year && (!/^20\d\d$/.test(year) || Number(year) < 2025)) return bad('Bad year');
const ownerId = String(p.owner_id || '').trim().toLowerCase();
if (ownerId && !/^(\d{1,15}|none)$/.test(ownerId)) return bad('Bad owner_id');
const eUserId = String(p.e_user_id || '').trim().toUpperCase();
if (eUserId && !/^[A-Z0-9._-]{1,30}$/.test(eUserId)) return bad('Bad e_user_id');
const mine = String(p.owner || 'mine').toLowerCase() !== 'all' && !ownerId;
if (mine && !eUserId) return bad('My prospects needs your Eclipse user id (e_user_id).');
return {
  "ok": true,
  "stage": stage,
  "report": report,
  "year": year,
  "mine": mine,
  "ownerId": ownerId,
  "eUserId": eUserId
};
"""

BUILD = r"""// The rep's HubSpot owner (hs_owners / hs_users cache), then the SQL. Every
// value put into the SQL is checked digits or a fixed word.
const v = $('Validate').first().json;
const c = $('cache: owners').first().json || {};
const myOwnerId = /^\d+$/.test(String(c.my_owner_id || '')) ? String(c.my_owner_id) : '';
let ownerSql = '';
if (v.ownerId === 'none') ownerSql = " AND coalesce(c.owner_id, '') = ''";
else if (v.ownerId) ownerSql = " AND c.owner_id = '" + v.ownerId + "'";
else if (v.mine) ownerSql = " AND c.owner_id = '" + (myOwnerId || '0') + "'";
// Stage values (HubSpot, confirmed 2026-12-09: New, Attempting, Connected, Nurture,
// Qualified (was Prospect until 2026-12-09), Customer, Disqualified) are matched on letters
// only, lower case, by prefix ("disqualified" does not start with "qualif").
// Qualified became Profiled in HubSpot on 2026-12-23; the key stays qualified.
const KEYS = [['new', 'new'], ['attempting', 'attempt'], ['connected', 'connect'], ['nurture', 'nurtur'],
  ['qualified', 'profil'], ['qualified', 'qualif'], ['customer', 'customer'], ['disqualified', 'disqualif']];
const stageKey = 'CASE ' + KEYS.map(([k, pre]) => "WHEN z.k LIKE '" + pre + "%' THEN '" + k + "'").join(' ') + ' END';
const ET = "(now() AT TIME ZONE 'America/New_York')";
const TM = "date_trunc('month', " + ET + ")";
const LM = "(" + TM + " - interval '1 month')";
const TY = "date_trunc('year', " + ET + ")";
const LIMIT = 2000;
// HubSpot company property date_prospect_became_qualified (2026-12-09, on
// request), kept in hs_customers.props by hs customers sync. A date property:
// "YYYY-MM-DD" (or a timestamp at midnight UTC) becomes a plain date.
const QD = "c.props->>'date_prospect_became_qualified'";
const QON = "(CASE WHEN btrim(coalesce(" + QD + ", '')) = '' THEN NULL WHEN " + QD + " ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN left(" + QD + ", 10)::date " +
  "ELSE (hs_ts(" + QD + ") AT TIME ZONE 'UTC')::date END)";
// A ship-to-only company's bill-to id (2026-12-09, on request: the Customer
// tab shows each bill-to with its ship-tos under it). HubSpot's e_bill_to_id
// when the warehouse still has it, else the bill-to on the ship-to's newest
// order in ph_orders (orders since 2025-01-01). NULL for bill-tos.
const BILL_TO = "(CASE WHEN coalesce(b.billto_shipto_flag, '') LIKE '%bill_to%' OR coalesce(b.e_customer_id::text, '') = '' THEN NULL " +
  "ELSE coalesce(b.hs_bill_to_id, (SELECT o.bill_to_id FROM ph_orders o WHERE o.ship_to_id = b.e_customer_id::text AND coalesce(o.bill_to_id, '') <> '' " +
  "ORDER BY o.order_date DESC LIMIT 1)) END)";
// What the two metrics and their reports count (2026-12-23, on request: "only
// count shiptos"): everything but bill-to-only companies. Companies that are
// both count once; ones with no flag (HubSpot only, not in Eclipse) count too.
const COUNTED = "NOT (coalesce(a.billto_shipto_flag, '') LIKE '%bill_to%' AND coalesce(a.billto_shipto_flag, '') NOT LIKE '%ship_to%')";
// Invoiced before 2025: ph_orders starts at 2025-01-01, e_sorders_v2 holds
// orders back to 2020 (2026-12-23, on request: "Yes, use 2020"). Same rules as
// v_ph_lines (ph-views.sql): Invoice, not deleted, not only excluded products.
const OLD_ORDER = "o.status = 'Invoice' AND o.order_date < DATE '2025-01-01' " +
  "AND NOT EXISTS (SELECT 1 FROM e_sorders_deleted d WHERE d.e_sorder_id = o.e_sorder_id) " +
  "AND EXISTS (SELECT 1 FROM e_sorder_lines l WHERE l.e_sorder_id = o.e_sorder_id AND (l.product_id IS NULL OR l.product_id NOT IN (" +
  "10508, 71443, 86798, 144109, 88318, 99744, 15500, 17752, 15675, 17736, 28643, 21899, 102140, 68436, 144728, 57000, 13406, 63062, 15680, 73096, " +
  "60512, 29472, 143798, 15676, 21732, 17657, 49809, 144537, 25397, 144536, 144535, 144534, 144533)))";
const OLDER = "EXISTS (SELECT 1 FROM e_sorders_v2 o WHERE o.ship_to_id = a.e_customer_id::text AND " + OLD_ORDER + ")";
// First invoiced order shipped to the company, when it is on or after since
// (SQL date), else NULL. Only those few are checked for older orders.
const firstSince = (since) => "(CASE WHEN coalesce(a.e_customer_id::text, '') = '' THEN NULL ELSE " +
  "(SELECT CASE WHEN m.f >= " + since + " THEN CASE WHEN " + OLDER + " THEN NULL ELSE m.f END END " +
  "FROM (SELECT min(o.order_date) AS f FROM ph_orders o WHERE o.ship_to_id = a.e_customer_id::text) m) END)";
// Now in Disqualified: not a qualified prospect, even with a qualified date.
const QUALIFIED = "(CASE WHEN a.stage_key = 'disqualified' THEN NULL ELSE a.qualified_on END)";
const accSql = "WITH acc AS (SELECT c.hs_id, c.e_customer_id, c.name, c.city, coalesce(NULLIF(c.state_2char, ''), c.state) AS state, " +
  'c.owner_id, c.billto_shipto_flag, c.hs_created_at, c.address, c.phone, c.props->>\'all_phones\' AS all_phones, c.props->>\'email\' AS company_email, c.props->>\'disqualified_reason\' AS disqualified_reason, ' +
  // The ship-to's bill-to (2026-12-09, for the Customer tab's grouped rows):
  // the e_bill_to_id column (or props key), which hs customers sync stopped
  // reading on 2026-12-09, so it empties as companies change; see BILL_TO.
  "NULLIF(btrim(coalesce(c.e_bill_to_id::text, c.props->>'e_bill_to_id', '')), '') AS hs_bill_to_id, " +
  'c.prospecting_stage, ' + QON + ' AS qualified_on, ' + stageKey + ' AS stage_key ' +
  "FROM hs_customers c CROSS JOIN LATERAL (SELECT lower(regexp_replace(coalesce(c.prospecting_stage, ''), '[^a-zA-Z]', '', 'g')) AS k) z " +
  'WHERE NOT c.archived AND c.prospecting_stage IS NOT NULL' + ownerSql + ")";
// The Summary tab (2026-12-23, on request: "Yes, speed it up"): how many
// companies each report has per owner and month since 2025-01-01. The same
// rules as the reports, but first orders are worked out for all companies at
// once instead of one by one.
if (v.report === 'summary') {
  const month = (col, q, f) => "SELECT owner_id, to_char(" + col + ", 'YYYY-MM') AS month, " + q + " AS q, " + f + " AS f FROM m " +
    "WHERE " + col + " >= DATE '2025-01-01' AND " + col + " < (" + TY + " + interval '1 year')::date";
  return {
    "sql": accSql + ",\n" +
      "fo AS MATERIALIZED (SELECT ship_to_id, min(order_date) AS f FROM ph_orders WHERE coalesce(ship_to_id, '') <> '' GROUP BY 1),\n" +
      // LIMIT 1: stops at each customer's first older order (1 s); as a plain
      // join it read every order line (5 s).
      "old AS MATERIALIZED (SELECT fo.ship_to_id FROM fo WHERE (SELECT 1 FROM e_sorders_v2 o WHERE o.ship_to_id = fo.ship_to_id AND " + OLD_ORDER + " LIMIT 1) IS NOT NULL),\n" +
      "m AS MATERIALIZED (SELECT coalesce(a.owner_id::text, '') AS owner_id, " + QUALIFIED + " AS qo, CASE WHEN old.ship_to_id IS NULL THEN fo.f END AS fp " +
      "FROM acc a LEFT JOIN fo ON fo.ship_to_id = a.e_customer_id::text LEFT JOIN old ON old.ship_to_id = fo.ship_to_id WHERE " + COUNTED + "),\n" +
      "c AS (SELECT owner_id, month, sum(q) AS qualified, sum(f) AS first_purchase FROM (" + month('qo', 1, 0) + " UNION ALL " + month('fp', 0, 1) + ") u GROUP BY 1, 2)\n" +
      "SELECT (SELECT coalesce(json_agg(c ORDER BY c.owner_id, c.month), '[]'::json) FROM c) AS rows, " + ET + "::date::text AS today;",
    "myOwnerId": myOwnerId
  };
}
// The monthly reports (2026-12-23): every counted company added in the year
// (without one, since 2026-01-01), by the same date as its metric box. Sales and the
// first order's amount are by ship-to; ph_orders / ph_revenue hold this year
// and last year only, so an older first order has no amount (null).
if (v.report) {
  const REPORT_LIMIT = 10000;
  const SINCE = "DATE '" + (v.year || '2026') + "-01-01'";
  const UNTIL = v.year ? " AND added_on < DATE '" + (Number(v.year) + 1) + "-01-01'" : '';
  const LY = "(" + TY + " - interval '1 year')::date";
  const reportSql = accSql + ",\n" +
    "added AS (SELECT a.*, " + (v.report === 'qualified' ? QUALIFIED : firstSince(SINCE)) + " AS added_on FROM acc a WHERE " + COUNTED + "),\n" +
    "hit AS (SELECT * FROM added WHERE added_on >= " + SINCE + UNTIL + "),\n" +
    "sel AS (SELECT b.*, coalesce(" + BILL_TO + ", CASE WHEN coalesce(b.billto_shipto_flag, '') LIKE '%bill_to%' THEN b.e_customer_id::text END) AS bill_to_id " +
    "FROM (SELECT * FROM hit ORDER BY added_on DESC, name LIMIT " + REPORT_LIMIT + ") b)\n" +
    "SELECT (SELECT coalesce(json_agg(x ORDER BY x.added_on DESC, x.name), '[]'::json) FROM (" +
    'SELECT b.hs_id, b.e_customer_id, b.name, b.city, b.state, b.owner_id, b.billto_shipto_flag, b.hs_created_at, b.prospecting_stage, b.added_on, b.bill_to_id, ' +
    '(SELECT h.name FROM hs_customers h WHERE h.e_customer_id = b.bill_to_id AND NOT h.archived LIMIT 1) AS bill_to_name, ' +
    'coalesce(r.ty_ytd, 0) AS sales_ty, coalesce(r.ly_full, 0) AS sales_ly, fo.order_id AS first_order_id, fo.order_date AS first_order_date, fo.amount AS first_order_amount ' +
    "FROM sel b LEFT JOIN ph_revenue r ON r.key_type = 'ship_to' AND r.e_customer_id = b.e_customer_id::text " +
    // The first order: every invoiced generation of it shipped to this company.
    "LEFT JOIN LATERAL (SELECT split_part(o.e_sorder_id, '.', 1) AS order_id, min(o.order_date) AS order_date, " +
    'CASE WHEN min(o.order_date) >= ' + LY + ' THEN round(sum(o.ty_ytd + o.ly_full), 2) END AS amount ' +
    "FROM ph_orders o WHERE o.ship_to_id = b.e_customer_id::text GROUP BY 1 ORDER BY 2, 1 LIMIT 1) fo ON true) x) AS rows,\n" +
    '  (SELECT count(*) FROM hit) AS total,\n' +
    '  ' + ET + "::date::text AS today,\n" +
    '  ' + REPORT_LIMIT + ' AS row_limit;';
  return {
    "sql": reportSql,
    "myOwnerId": myOwnerId
  };
}
const sql = accSql + ",\n" +
  "base AS (SELECT * FROM acc WHERE stage_key = '" + v.stage + "'),\n" +
  // The rows sent, at most LIMIT. Customer tab (2026-12-09): whole bill-to
  // groups (a bill-to and its ship-tos), newest bill-to first, so a ship-to
  // is never cut off from its bill-to; other tabs: the newest LIMIT rows.
  (v.stage === 'customer'
    ? "bt AS (SELECT b.*, " + BILL_TO + " AS bill_to_id FROM base b),\n" +
      "heads AS (SELECT DISTINCT ON (e_customer_id::text) e_customer_id::text AS id, hs_created_at, name FROM bt " +
      "WHERE bill_to_id IS NULL AND coalesce(e_customer_id::text, '') <> '' ORDER BY e_customer_id::text, hs_created_at DESC NULLS LAST),\n" +
      "gk AS (SELECT bt.*, coalesce(h.id, 'hs' || bt.hs_id::text) AS g, CASE WHEN h.id IS NULL THEN bt.hs_created_at ELSE h.hs_created_at END AS g_at, " +
      "coalesce(h.name, bt.name) AS g_name FROM bt LEFT JOIN heads h ON h.id = coalesce(bt.bill_to_id, bt.e_customer_id::text)),\n" +
      "rk AS (SELECT gk.*, dense_rank() OVER (ORDER BY g_at DESC NULLS LAST, g_name, g) AS gr FROM gk),\n" +
      "cum AS (SELECT gr, sum(n) OVER (ORDER BY gr) AS upto FROM (SELECT gr, count(*) AS n FROM rk GROUP BY gr) s),\n" +
      "sel AS (SELECT * FROM rk WHERE gr IN (SELECT gr FROM cum WHERE upto <= " + LIMIT + " OR gr = 1))\n"
    : "sel AS (SELECT b.*, " + BILL_TO + " AS bill_to_id FROM (SELECT * FROM base ORDER BY hs_created_at DESC NULLS LAST, name LIMIT " + LIMIT + ") b)\n") +
  'SELECT (SELECT coalesce(json_agg(x ORDER BY x.hs_created_at DESC NULLS LAST, x.name), \'[]\'::json) FROM (' +
  // Emails and phones are the company's own only (2026-12-09, on request: "it
  // should just be emails on the customer, not its contacts. same for
  // phones"); the linked contacts' are no longer read.
  // # contacts (2026-12-10, on request: a column on every tab, right of City):
  // contacts linked to the company in the warehouse copy (hs_contact_companies,
  // filled every 15 minutes by `hs contacts sync`), archived contacts left out,
  // as on Project Harvest's Top and All Customers. Counted for the sent rows only.
  'SELECT b.hs_id, b.e_customer_id, b.name, b.city, b.state, b.owner_id, b.billto_shipto_flag, b.hs_created_at, b.prospecting_stage, b.phone, b.all_phones, b.company_email, b.qualified_on, b.disqualified_reason, b.bill_to_id, ' +
  'coalesce(ct.n, 0) AS contacts_count ' +
  'FROM sel b LEFT JOIN (SELECT cc.company_id, count(*) AS n FROM hs_contact_companies cc JOIN hs_contacts k ON k.hs_id = cc.contact_id AND NOT k.archived ' +
  'WHERE cc.company_id IN (SELECT hs_id::text FROM sel) GROUP BY cc.company_id) ct ON ct.company_id = b.hs_id::text) x) AS rows,\n' +
  '  (SELECT count(*) FROM base) AS total,\n' +
  "  (SELECT coalesce(json_object_agg(stage_key, n), '{}'::json) FROM (SELECT stage_key, count(*) AS n FROM acc WHERE stage_key IS NOT NULL GROUP BY 1) s) AS counts,\n" +
  // Tiles (2026-12-09, on request: "Prospects created last month / this month,
  // Customers with first purchase last month / this month", then "also add this
  // year as a 3rd column"), months and year in
  // US/Eastern, with the owner filter, over every company with a prospecting stage.
  //  - qualified_*: by the company's "Date prospect became qualified"
  //    (date_prospect_became_qualified, 2026-12-09, on request: "use that date
  //    property for the prospects qualified metric"); replaced the earlier
  //    create date + address, email and phone rule (same day).
  //  - first_purchase_*: the company's earliest invoiced order in ph_orders
  //    (Project Harvest's orders: Eclipse invoices since 2025-01-01, deleted
  //    generations and the excluded products left out), by order date, by
  //    ship_to_id, with no invoiced order from 2020 to 2024 either (OLDER). Both count COUNTED companies only (2026-12-23).
  "  (SELECT json_build_object('qualified_last_month', count(*) FILTER (WHERE qo >= " + LM + "::date AND qo < " + TM + "::date), " +
  "'qualified_this_month', count(*) FILTER (WHERE qo >= " + TM + "::date), " +
  "'qualified_this_year', count(*) FILTER (WHERE qo >= " + TY + "::date), " +
  "'first_purchase_last_month', count(*) FILTER (WHERE f >= " + LM + "::date AND f < " + TM + "::date), " +
  "'first_purchase_this_month', count(*) FILTER (WHERE f >= " + TM + "::date), " +
  "'first_purchase_this_year', count(*) FILTER (WHERE f >= " + TY + "::date)) " +
  // A company now in Disqualified is left out of qualified_* even if it has a
  // qualified date (2026-12-09, on request: "do not count disqualified
  // prospects toward the prospects qualified metric").
  "FROM (SELECT " + QUALIFIED + " AS qo, " + firstSince("LEAST(" + TY + ", " + LM + ")::date") + " AS f FROM acc a WHERE " + COUNTED + ") m) AS metrics,\n" +
  "  (SELECT coalesce(json_agg(DISTINCT prospecting_stage), '[]'::json) FROM acc WHERE stage_key IS NULL) AS unknown_stages,\n" +
  '  ' + LIMIT + ' AS row_limit;';
return {
  "sql": sql,
  "myOwnerId": myOwnerId
};
"""

SHAPE = r"""// { success, stage, rows: [...] (each with contacts_count since 2026-12-10), total, counts, metrics, row_limit, owners, my_owner_id, warnings }
const r = $input.first().json || {};
if (r.error) return {
  "statusCode": 502,
  "body": { "error": 'Database query failed: ' + String(r.error.message || r.error).slice(0, 300) }
};
const v = $('Validate').first().json;
const b = $('Build').first().json;
const warnings = [];
const c = $('cache: owners').first().json || {};
const ownerList = (() => {
  let x = c.owners;
  if (typeof x === 'string') { try { x = JSON.parse(x); } catch (e) { x = null; } }
  return Array.isArray(x) ? x : [];
})();
if (c.error || !ownerList.length) warnings.push('Owner names could not be read.');
const ownerName = {};
const owners = [];
for (const o of ownerList) {
  ownerName[String(o.id)] = [o.firstName, o.lastName].filter(Boolean).join(' ') || '';
  if (!o.archived && ownerName[String(o.id)]) owners.push({ id: String(o.id), name: ownerName[String(o.id)] });
}
owners.sort((a, c2) => a.name.localeCompare(c2.name));
if (v.mine && !b.myOwnerId) warnings.push('No HubSpot owner was found for Eclipse user ' + v.eUserId + ', so My prospects is empty.');
const asJson = (x) => { if (typeof x !== 'string') return x; try { return JSON.parse(x); } catch (e) { return null; } };
const arr = (x) => { x = asJson(x); return Array.isArray(x) ? x : []; };
// The monthly reports (2026-12-23): { success, report, rows, total, today, row_limit, owners, my_owner_id, warnings }.
// today: US/Eastern, so the page's "this year" is the metric boxes'.
if (v.report === 'summary') {
  const list = arr(r.rows).map((x) => ({
    owner_id: x.owner_id || '', owner_name: x.owner_id ? (ownerName[String(x.owner_id)] || '') : '',
    month: x.month, qualified: Number(x.qualified) || 0, first_purchase: Number(x.first_purchase) || 0,
  }));
  return {
    "statusCode": 200,
    "body": { success: true, report: v.report, rows: list, today: r.today, owners, my_owner_id: b.myOwnerId, warnings }
  };
}
if (v.report) {
  const num = (x) => (x == null || x === '' || !isFinite(Number(x)) ? null : Number(x));
  const day = (x) => (x ? String(x).slice(0, 10) : null);
  const list = arr(r.rows).map((x) => ({
    hs_id: x.hs_id == null ? '' : String(x.hs_id),
    e_customer_id: x.e_customer_id == null ? '' : String(x.e_customer_id), name: x.name || '', city: x.city || '', state: x.state || '',
    owner_id: x.owner_id || '', owner_name: x.owner_id ? (ownerName[String(x.owner_id)] || '') : '',
    billto_shipto_flag: x.billto_shipto_flag || '', hs_created_at: x.hs_created_at || null, prospecting_stage: x.prospecting_stage || '',
    added_on: day(x.added_on), bill_to_id: x.bill_to_id == null ? '' : String(x.bill_to_id).trim(), bill_to_name: x.bill_to_name || '',
    sales_ty: num(x.sales_ty), sales_ly: num(x.sales_ly),
    first_order_id: x.first_order_id || '', first_order_date: day(x.first_order_date), first_order_amount: num(x.first_order_amount),
  }));
  const n = Number(r.total) || 0;
  if (n > list.length) warnings.push('Showing the newest ' + list.length.toLocaleString('en-US') + ' of ' + n.toLocaleString('en-US') + '.');
  return {
    "statusCode": 200,
    "body": { success: true, report: v.report, rows: list, total: n, today: r.today, row_limit: r.row_limit, owners, my_owner_id: b.myOwnerId, warnings }
  };
}
const rows = arr(r.rows).map((x) => {
  // The company's own emails first (HubSpot company "email", 2026-12-09, on
  // request: a company showed none here while its panel had one): joined with
  // ";" or line breaks, each "<address>" or "<address> (<label>)", as the
  // Customers panel reads them. Company only since 2026-12-09 (on request),
  // no linked contacts.
  const seenEm = {};
  const emails = [];
  const own = String(x.company_email || '').split(/[;\r\n]+/).map((e) => e.replace(/\([^)]*\)/g, ''));
  for (const em of own) {
    const t = String(em || '').trim().toLowerCase();
    if (!t || t.indexOf('@') < 1 || seenEm[t]) continue;
    seenEm[t] = true;
    emails.push(t);
  }
  // The company's phones only (2026-12-09, on request): its all_phones (one
  // "<number>" or "<number> (<label>)" per line, as the Customers panel shows
  // them, label dropped), then its main phone, each number once (by digits).
  const seen = {};
  const phones = [];
  const allPh = String(x.all_phones || '').split(/\r?\n|;/).map((l) => l.replace(/\s*\([^()]*\)\s*$/, ''));
  for (const ph of allPh.concat([x.phone])) {
    const t = String(ph || '').trim();
    const d = t.replace(/\D/g, '').replace(/^1(?=\d{10})/, '');
    if (!t || !d || seen[d]) continue;
    seen[d] = true;
    phones.push(t);
  }
  return {
    hs_id: x.hs_id == null ? '' : String(x.hs_id),
    e_customer_id: x.e_customer_id || '', name: x.name || '', city: x.city || '', state: x.state || '',
    owner_id: x.owner_id || '', owner_name: x.owner_id ? (ownerName[String(x.owner_id)] || '') : '',
    billto_shipto_flag: x.billto_shipto_flag || '', hs_created_at: x.hs_created_at || null,
    prospecting_stage: x.prospecting_stage || '', emails, phones,
    // Date prospect became qualified, as noon UTC so it shows the same day in
    // US time zones and sorts as text (2026-12-09).
    qualified_at: x.qualified_on ? String(x.qualified_on).slice(0, 10) + 'T12:00:00Z' : null,
    // HubSpot's disqualified_reason (2026-12-09, on request), shown on the Disqualified tab.
    disqualified_reason: x.disqualified_reason || '',
    // A ship-to's bill-to Eclipse id ('' for bill-tos), for the Customer tab's grouped rows (2026-12-09).
    bill_to_id: x.bill_to_id == null ? '' : String(x.bill_to_id).trim(),
    // Linked contacts (2026-12-10), for the # contacts column.
    contacts_count: Number(x.contacts_count) || 0,
  };
});
const total = Number(r.total) || 0;
if (total > rows.length) warnings.push('Showing the newest ' + rows.length.toLocaleString('en-US') + ' of ' + total.toLocaleString('en-US') + '.');
const unknown = arr(r.unknown_stages);
if (unknown.length) warnings.push('Some companies have a prospecting stage this page does not know: ' + unknown.slice(0, 5).join(', ') + '.');
return {
  "statusCode": 200,
  "body": {
    success: true, stage: v.stage, rows, total, counts: asJson(r.counts) || {}, metrics: asJson(r.metrics) || {},
    row_limit: r.row_limit, owners, my_owner_id: b.myOwnerId, warnings,
  }
};
"""

CACHE_OWNERS = """-- The rep's HubSpot owner and the owner list, from the cache filled every 15 minutes
-- by workflow `hs owners cache` (same query as e-order-placement: reports).
SELECT
  (SELECT coalesce(json_agg(json_build_object('id', id, 'userId', user_id, 'firstName', first_name,
     'lastName', last_name, 'archived', archived) ORDER BY id), '[]') FROM hs_owners) AS owners,
  (SELECT o.id FROM hs_users u JOIN hs_owners o ON o.user_id = u.hs_internal_user_id
   WHERE upper(btrim(u.e_user_id)) = upper(btrim($1)) LIMIT 1) AS my_owner_id,
  (SELECT max(refreshed_at) FROM hs_owners) AS owners_refreshed_at;"""

# Live workflow: bwYkkgaPficKtkTb (created 2026-12-09).
with open(os.path.join(FLOWS, "reports.json")) as f:
  src = json.load(f)

flow = {"name": "e-order-placement: prospecting", "nodes": [], "connections": {}, "settings": src.get("settings", {})}
for n in src["nodes"]:
  n = copy.deepcopy(n)
  n.pop("id", None)
  n.pop("webhookId", None)
  if n["name"] == "Webhook":
    n["parameters"]["path"] = "e-order-placement/prospecting"
  elif n["name"] == "Validate":
    n["parameters"]["jsCode"] = VALIDATE
  elif n["name"] == "Build":
    n["parameters"]["jsCode"] = BUILD
  elif n["name"] == "Shape":
    n["parameters"]["jsCode"] = SHAPE
  elif n["name"] == "Postgres: report":
    n["name"] = "Postgres: prospecting"
    n["onError"] = "continueRegularOutput"
    n["alwaysOutputData"] = True
  elif n["name"] == "cache: owners":
    # As in the live reports flow (the repo's reports.json is older): the rep's
    # id goes in as $1, errors and empty answers carry on. No owner emails.
    n["typeVersion"] = 2.6
    n["parameters"]["query"] = CACHE_OWNERS
    n["parameters"]["options"] = {"queryReplacement": "={{ $json.eUserId || '-' }}"}
    n["onError"] = "continueRegularOutput"
    n["alwaysOutputData"] = True
    n["executeOnce"] = True
  flow["nodes"].append(n)

conn = json.loads(json.dumps(src["connections"]).replace('"Postgres: report"', '"Postgres: prospecting"'))
flow["connections"] = conn

with open(os.path.join(FLOWS, "prospecting.json"), "w") as f:
  json.dump(flow, f, indent=2)
  f.write("\n")
print("wrote n8n-flows/prospecting.json,", len(flow["nodes"]), "nodes")
