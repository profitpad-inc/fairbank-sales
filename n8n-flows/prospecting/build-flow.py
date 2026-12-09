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
const p = $input.first().json.query || {};
const bad = (msg) => ({ "ok": false, "statusCode": 400, "body": { "error": msg } });
const STAGES = ['new', 'attempting', 'connected', 'nurture', 'qualified', 'customer', 'disqualified'];
const stage0 = String(p.stage || 'new').toLowerCase();
const stage = stage0 === 'prospect' ? 'qualified' : stage0;
if (!STAGES.includes(stage)) return bad('Bad stage');
const ownerId = String(p.owner_id || '').trim().toLowerCase();
if (ownerId && !/^(\d{1,15}|none)$/.test(ownerId)) return bad('Bad owner_id');
const eUserId = String(p.e_user_id || '').trim().toUpperCase();
if (eUserId && !/^[A-Z0-9._-]{1,30}$/.test(eUserId)) return bad('Bad e_user_id');
const mine = String(p.owner || 'mine').toLowerCase() !== 'all' && !ownerId;
if (mine && !eUserId) return bad('My prospects needs your Eclipse user id (e_user_id).');
return {
  "ok": true,
  "stage": stage,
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
const KEYS = [['new', 'new'], ['attempting', 'attempt'], ['connected', 'connect'], ['nurture', 'nurtur'],
  ['qualified', 'qualif'], ['customer', 'customer'], ['disqualified', 'disqualif']];
const stageKey = 'CASE ' + KEYS.map(([k, pre]) => "WHEN z.k LIKE '" + pre + "%' THEN '" + k + "'").join(' ') + ' END';
const ET = "(now() AT TIME ZONE 'America/New_York')";
const TM = "date_trunc('month', " + ET + ")";
const LM = "(" + TM + " - interval '1 month')";
const TY = "date_trunc('year', " + ET + ")";
const LIMIT = 2000;
const sql = "WITH acc AS (SELECT c.hs_id, c.e_customer_id, c.name, c.city, coalesce(NULLIF(c.state_2char, ''), c.state) AS state, " +
  'c.owner_id, c.billto_shipto_flag, c.hs_created_at, c.phone, c.props->>\'email\' AS company_email, c.prospecting_stage, ' + stageKey + ' AS stage_key ' +
  "FROM hs_customers c CROSS JOIN LATERAL (SELECT lower(regexp_replace(coalesce(c.prospecting_stage, ''), '[^a-zA-Z]', '', 'g')) AS k) z " +
  'WHERE NOT c.archived AND c.prospecting_stage IS NOT NULL' + ownerSql + "),\n" +
  "base AS (SELECT * FROM acc WHERE stage_key = '" + v.stage + "')\n" +
  'SELECT (SELECT coalesce(json_agg(x ORDER BY x.hs_created_at DESC NULLS LAST, x.name), \'[]\'::json) FROM (' +
  'SELECT b.hs_id, b.e_customer_id, b.name, b.city, b.state, b.owner_id, b.billto_shipto_flag, b.hs_created_at, b.prospecting_stage, b.phone, b.company_email, ' +
  // Emails and phones of the contacts linked to the company (hs_contact_companies,
  // archived contacts left out); Shape puts the company's own first and dedupes.
  "(SELECT coalesce(array_agg(DISTINCT lower(btrim(e))) FILTER (WHERE btrim(e) <> ''), '{}') FROM hs_contact_companies cc " +
  'JOIN hs_contacts k ON k.hs_id = cc.contact_id AND NOT k.archived CROSS JOIN LATERAL unnest(k.emails) e WHERE cc.company_id = b.hs_id) AS emails, ' +
  "(SELECT coalesce(array_agg(ph ORDER BY ph), '{}') FROM (SELECT DISTINCT btrim(ph) AS ph FROM hs_contact_companies cc " +
  "JOIN hs_contacts k ON k.hs_id = cc.contact_id AND NOT k.archived CROSS JOIN LATERAL unnest(k.phones) ph WHERE cc.company_id = b.hs_id AND btrim(ph) <> '') q) AS contact_phones " +
  'FROM (SELECT * FROM base ORDER BY hs_created_at DESC NULLS LAST, name LIMIT ' + LIMIT + ') b) x) AS rows,\n' +
  '  (SELECT count(*) FROM base) AS total,\n' +
  "  (SELECT coalesce(json_object_agg(stage_key, n), '{}'::json) FROM (SELECT stage_key, count(*) AS n FROM acc WHERE stage_key IS NOT NULL GROUP BY 1) s) AS counts,\n" +
  // Tiles (2026-12-09, on request: "Prospects created last month / this month,
  // Customers with first purchase last month / this month", then "also add this
  // year as a 3rd column"), months and year in
  // US/Eastern, with the owner filter, over every company with a prospecting stage.
  //  - prospects_*: by HubSpot create date.
  //  - first_purchase_*: the company's earliest invoiced order in ph_orders
  //    (Project Harvest's orders: Eclipse invoices since 2025-01-01, deleted
  //    generations and the excluded products left out), by order date; a bill-to
  //    by bill_to_id, otherwise by ship_to_id (Harvest's rule).
  "  (SELECT json_build_object('prospects_last_month', count(*) FILTER (WHERE d >= " + LM + " AND d < " + TM + "), " +
  "'prospects_this_month', count(*) FILTER (WHERE d >= " + TM + "), " +
  "'prospects_this_year', count(*) FILTER (WHERE d >= " + TY + "), " +
  "'first_purchase_last_month', count(*) FILTER (WHERE f >= " + LM + "::date AND f < " + TM + "::date), " +
  "'first_purchase_this_month', count(*) FILTER (WHERE f >= " + TM + "::date), " +
  "'first_purchase_this_year', count(*) FILTER (WHERE f >= " + TY + "::date)) " +
  "FROM (SELECT a.hs_created_at AT TIME ZONE 'America/New_York' AS d, " +
  "CASE WHEN coalesce(a.e_customer_id::text, '') = '' THEN NULL " +
  "WHEN coalesce(a.billto_shipto_flag, '') LIKE '%bill_to%' THEN (SELECT min(o.order_date) FROM ph_orders o WHERE o.bill_to_id = a.e_customer_id::text) " +
  "ELSE (SELECT min(o.order_date) FROM ph_orders o WHERE o.ship_to_id = a.e_customer_id::text) END AS f FROM acc a) m) AS metrics,\n" +
  "  (SELECT coalesce(json_agg(DISTINCT prospecting_stage), '[]'::json) FROM acc WHERE stage_key IS NULL) AS unknown_stages,\n" +
  '  ' + LIMIT + ' AS row_limit;';
return {
  "sql": sql,
  "myOwnerId": myOwnerId
};
"""

SHAPE = r"""// { success, stage, rows: [...], total, counts, metrics, row_limit, owners, my_owner_id, warnings }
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
const rows = arr(r.rows).map((x) => {
  // The company's own emails first (HubSpot company "email", 2026-12-09, on
  // request: a company showed none here while its panel had one): joined with
  // ";" or line breaks, each "<address>" or "<address> (<label>)", as the
  // Customers panel reads them. Then the contacts' emails, each once.
  const seenEm = {};
  const emails = [];
  const own = String(x.company_email || '').split(/[;\r\n]+/).map((e) => e.replace(/\([^)]*\)/g, ''));
  for (const em of own.concat(arr(x.emails))) {
    const t = String(em || '').trim().toLowerCase();
    if (!t || t.indexOf('@') < 1 || seenEm[t]) continue;
    seenEm[t] = true;
    emails.push(t);
  }
  // Company phone first, then the contacts' phones, each number once (by digits).
  const seen = {};
  const phones = [];
  for (const ph of [x.phone].concat(arr(x.contact_phones))) {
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
