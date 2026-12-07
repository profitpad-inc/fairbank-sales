import { workflow, node, trigger, ifElse, expr } from '@n8n/workflow-sdk';

const JWT = { jwtAuth: { id: '6sDOPAJdRYI8fpxX', name: 'Fairbank session (JWT)' } };
const PG = { postgres: { id: 'wiJjdZBJJ71KnbxL', name: 'fairbank warehouse' } };
const HS = { hubspotApi: { id: '4HKK5aFFmTGesa3H', name: 'fairbank' } };


const hook = trigger({ type: 'n8n-nodes-base.webhook', version: 2, config: { name: 'Webhook', position: [0, 0], credentials: JWT,
  parameters: { httpMethod: 'POST', path: 'e-order-placement/contact-link', responseMode: 'responseNode', authentication: 'jwtAuth', options: { allowedOrigins: '*' } } } });

const readToken = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Read token', position: [220, 0],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// Contact link (2026-12-07, on request: "i want an easy way for the reps to
// review their contacts and associate them to customers"): links or unlinks
// one HubSpot contact and one customer (company), in HubSpot and in the
// warehouse copy (hs_contact_companies), then answers the contact's customers.
// POST { contact_id, company_id, action: "link" | "unlink" }
// Admins (Eclipse user ids, upper case): keep in step with ADMIN_USERS in
// docs/order-placement/rail.js.
const ADMINS = ['BECCHR'];
const HUB_ID = '43793456';
const item = $input.first().json;
const h = item.headers || {};
const m = String(h.authorization || '').match(/^Bearer\\s+(\\S+)$/i);
if (!m) return { "ok": false, "statusCode": 401, "body": { "error": "No session token." } };
let b = item.body || {};
if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } }
return { "ok": true, "token": m[1], "ADMINS": ADMINS, "HUB_ID": HUB_ID, "req": b };
` } } });

const hasToken = ifElse({ version: 2, config: { name: 'Has token?', position: [440, 0], parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: [{ id: 'c2a1d0e0-0000-4000-8000-000000000001', leftValue: expr('{{ $json.ok }}'), rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} } } });

const verify = node({ type: 'n8n-nodes-base.jwt', version: 1, config: { name: 'Verify session', position: [660, -100], credentials: JWT,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { operation: 'verify', token: expr('{{ $json.token }}'), options: { algorithm: 'HS256' } } } });

const check = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Check', position: [880, -100],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// The JWT node checked the signature and expiry with the session secret.
// Who may change what: ADMINS and EXEC (login emails, same list as the
// contacts flow's Check and EXEC_EMAILS in docs/order-placement/rail.js) any
// contact; everyone else only contacts they own (Postgres: allowed decides,
// with the same owners rule as the Contacts list).
const EXEC = [
  'lonj@fairbankequipment.com', 'darrinc@fairbankequipment.com', 'hollim@fairbankequipment.com',
  'brians@fairbankequipment.com', 'blaineh@fairbankequipment.com', 'chris.becher@profitpad.com',
  'ali.ismail@profitpad.com', 'vitaly@profitpad.com', 'josh.koh@profitpad.com', 'mshappee@bigwsales.com',
  'natem@fairbankequipment.com',
  'toms@fairbankequipment.com', 'justinm@fairbankequipment.com', 'dane@fairbankequipment.com',
  'chrisb@fairbankequipment.com', 'brendeno@fairbankequipment.com', 'brads@fairbankequipment.com',
  'davev@fairbankequipment.com', 'erice@fairbankequipment.com', 'czbecher@gmail.com',
];
const cfg = $('Read token').first().json;
const r = $input.first().json || {};
const deny = (status, msg) => ({ "ok": false, "statusCode": status, "body": { "error": msg } });
if (r.error) return deny(401, 'Session is not valid. Sign in again.');
const c = r.payload || r;
if (String(c.hub_id || '') !== cfg.HUB_ID || c.iss !== 'fairbank-sales') return deny(401, 'Session is not valid. Sign in again.');
const me = String(c.e_user_id || '').trim().toUpperCase();
const myEmail = String(c.email || '').trim().toLowerCase();
const everyone = cfg.ADMINS.includes(me) || (!!myEmail && EXEC.includes(myEmail));
const b = cfg.req || {};
const contact = String(b.contact_id || '').trim();
const company = String(b.company_id || '').trim();
const action = String(b.action || '').trim().toLowerCase();
if (!/^\\d{1,20}$/.test(contact)) return deny(400, 'Bad contact_id');
if (!/^\\d{1,20}$/.test(company)) return deny(400, 'Bad company_id');
if (action !== 'link' && action !== 'unlink') return deny(400, 'action must be link or unlink');
if (!everyone && !me) return deny(403, 'Your session has no Eclipse user id.');
return { "ok": true, "action": action, "contact": contact, "company": company, "params": [contact, company, me, everyone ? '1' : '0'] };
` } } });

const okQ = ifElse({ version: 2, config: { name: 'OK?', position: [1100, -100], parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: [{ id: 'c2a1d0e0-0000-4000-8000-000000000002', leftValue: expr('{{ $json.ok }}'), rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} } } });

const allowed = node({ type: 'n8n-nodes-base.postgres', version: 2.6, config: { name: 'Postgres: allowed', position: [1320, -200], credentials: PG,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { operation: 'executeQuery', query: `-- e-order-placement/contact-link: may this user change this contact?
-- $1 contact id, $2 company id, $3 the token's Eclipse user id, $4 '1' = admin or exec.
-- A contact's owners: the owners of its customers when it has any customers,
-- else its own HubSpot owner (same rule as e-order-placement/contacts).
WITH p AS (SELECT $1::text AS contact, $2::text AS company, upper(btrim(coalesce($3::text, ''))) AS e_user_id, $4::text = '1' AS everyone),
me AS (
  SELECT o.id FROM hs_users u JOIN hs_owners o ON o.user_id = u.hs_internal_user_id, p
  WHERE upper(btrim(u.e_user_id)) = p.e_user_id LIMIT 1
),
k AS (SELECT k.hs_id, k.owner_id FROM hs_contacts k, p WHERE k.hs_id = p.contact AND NOT k.archived),
cust_owners AS (
  SELECT c.owner_id FROM hs_contact_companies cc, p, hs_customers c
  WHERE cc.contact_id = p.contact AND c.hs_id = cc.company_id AND NOT coalesce(c.archived, false)
)
SELECT json_build_object(
  'contact_found', EXISTS (SELECT 1 FROM k),
  'company_found', EXISTS (SELECT 1 FROM hs_customers c, p WHERE c.hs_id = p.company AND NOT coalesce(c.archived, false)),
  'linked', EXISTS (SELECT 1 FROM hs_contact_companies x, p WHERE x.contact_id = p.contact AND x.company_id = p.company),
  'allowed', (SELECT everyone FROM p) OR coalesce((SELECT id FROM me) = ANY (
    CASE WHEN EXISTS (SELECT 1 FROM cust_owners)
      THEN ARRAY(SELECT owner_id FROM cust_owners WHERE owner_id IS NOT NULL)
      ELSE ARRAY(SELECT owner_id FROM k WHERE owner_id IS NOT NULL) END), false)
) AS r;
`, options: { queryReplacement: expr('{{ $json.params }}') } } } });

const decide = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Decide', position: [1540, -200],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `const j = $input.first().json || {};
const c = $('Check').first().json;
const deny = (status, msg) => ({ "ok": false, "statusCode": status, "body": { "error": msg } });
const r = j.r;
if (!r) return deny(502, 'The warehouse did not answer: ' + String((j.error && (j.error.message || j.error)) || 'no answer').slice(0, 200));
if (!r.contact_found) return deny(404, 'That contact was not found.');
if (!r.company_found) return deny(404, 'That customer was not found.');
if (!r.allowed) return deny(403, 'You can only change your own contacts.');
return { "ok": true, "action": c.action, "contact": c.contact, "company": c.company, "params": [c.action, c.contact, c.company] };
` } } });

const okQ2 = ifElse({ version: 2, config: { name: 'Allowed?', position: [1760, -200], parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: [{ id: 'c2a1d0e0-0000-4000-8000-000000000003', leftValue: expr('{{ $json.ok }}'), rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} } } });

const isLink = ifElse({ version: 2, config: { name: 'Link?', position: [1980, -300], parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: [{ id: 'c2a1d0e0-0000-4000-8000-000000000004', leftValue: expr("{{ $json.action === 'link' }}"), rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} } } });

// Unlabeled contact -> company (HUBSPOT_DEFINED 279), as the deal ship-to flow
// does, so the contact's primary company is never set or replaced.
const hsLink = node({ type: 'CUSTOM.hubspotApi', version: 1, config: { name: 'HubSpot: link', position: [2200, -400], credentials: HS,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { resource: 'associations', operation: 'assocBatchCreateLabeled', fromObjectType: '0-1', toObjectType: '0-2',
    assocBatchCreateLabeledBody: expr("{{ { inputs: [{ from: { id: $json.contact }, to: { id: $json.company }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 279 }] }] } }}") } } });

// Removes every association between the two records (all labels).
const hsUnlink = node({ type: 'CUSTOM.hubspotApi', version: 1, config: { name: 'HubSpot: unlink', position: [2200, -200], credentials: HS,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { resource: 'associations', operation: 'assocBatchDelete', fromObjectType: '0-1', toObjectType: '0-2',
    assocBatchDeleteBody: expr('{{ { inputs: [{ from: { id: $json.contact }, to: [{ id: $json.company }] }] } }}') } } });

const afterHs = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'HubSpot OK?', position: [2420, -300],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// Both HubSpot nodes continue on error; an error item stops the warehouse write.
const j = $input.first().json || {};
const d = $('Decide').first().json;
const errs = Array.isArray(j.errors) ? j.errors : [];
if (j.error || errs.length || String(j.status || '').toUpperCase() === 'ERROR') {
  const msg = String((j.error && (j.error.message || j.error)) || (errs[0] && errs[0].message) || j.message || 'HubSpot refused the change').slice(0, 300);
  return { "ok": false, "statusCode": 502, "body": { "error": "HubSpot: " + msg } };
}
return { "ok": true, "params": d.params };
` } } });

const okQ3 = ifElse({ version: 2, config: { name: 'Saved in HubSpot?', position: [2640, -300], parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: [{ id: 'c2a1d0e0-0000-4000-8000-000000000005', leftValue: expr('{{ $json.ok }}'), rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} } } });

const save = node({ type: 'n8n-nodes-base.postgres', version: 2.6, config: { name: 'Postgres: save', position: [2860, -400], credentials: PG,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { operation: 'executeQuery', query: `-- e-order-placement/contact-link: the same change in the warehouse copy, so the
-- tool shows it before the next hs contacts sync (which rewrites these
-- links from HubSpot every 15 minutes anyway). Answers the contact's customers.
-- $1 link | unlink, $2 contact id, $3 company id.
WITH p AS (SELECT $1::text AS action, $2::text AS contact, $3::text AS company),
ins AS (
  INSERT INTO hs_contact_companies (contact_id, company_id)
  SELECT contact, company FROM p WHERE action = 'link'
  ON CONFLICT DO NOTHING RETURNING 1
),
del AS (
  DELETE FROM hs_contact_companies x USING p
  WHERE p.action = 'unlink' AND x.contact_id = p.contact AND x.company_id = p.company RETURNING 1
),
now_linked AS (
  SELECT cc.company_id FROM hs_contact_companies cc, p
  WHERE cc.contact_id = p.contact AND NOT (p.action = 'unlink' AND cc.company_id = p.company)
  UNION
  SELECT company FROM p WHERE action = 'link'
),
-- (2026-12-07, live version "Answer: customers with address, owner, orders")
-- address, owner_name and orders, as e-order-placement/contacts does.
cu AS MATERIALIZED (
  SELECT c.hs_id, c.e_customer_id, c.name, c.billto_shipto_flag, c.owner_id,
    concat_ws(', ', NULLIF(btrim(c.address), ''), NULLIF(btrim(c.address2), ''), NULLIF(btrim(c.city), ''),
      NULLIF(btrim(concat_ws(' ', NULLIF(btrim(c.state_2char), ''), NULLIF(btrim(c.zip), ''))), '')) AS address
  FROM now_linked n JOIN hs_customers c ON c.hs_id = n.company_id AND NOT coalesce(c.archived, false)
),
oc AS (
  SELECT x.e_customer_id, count(DISTINCT x.o) AS n FROM (
    SELECT s.bill_to_id::text AS e_customer_id, split_part(s.e_sorder_id, '.', 1) AS o FROM e_sorders_v2 s
    WHERE s.bill_to_id::text IN (SELECT e_customer_id FROM cu) AND coalesce(s.status, '') <> 'Bid'
    UNION ALL
    SELECT s.ship_to_id::text, split_part(s.e_sorder_id, '.', 1) FROM e_sorders_v2 s
    WHERE s.ship_to_id::text IN (SELECT e_customer_id FROM cu) AND coalesce(s.status, '') <> 'Bid'
  ) x GROUP BY x.e_customer_id
)
SELECT json_build_object(
  'success', true,
  'action', (SELECT action FROM p),
  'contact_id', (SELECT contact FROM p),
  'company_id', (SELECT company FROM p),
  'written', (SELECT count(*) FROM ins) + (SELECT count(*) FROM del),
  'customers', coalesce((
    SELECT json_agg(json_build_object('hs_id', u.hs_id, 'e_customer_id', u.e_customer_id, 'name', u.name,
      'flag', u.billto_shipto_flag, 'address', u.address,
      'owner_name', (SELECT NULLIF(btrim(concat_ws(' ', o.first_name, o.last_name)), '') FROM hs_owners o WHERE o.id = u.owner_id),
      'orders', coalesce(oc.n, 0)) ORDER BY lower(u.name), u.hs_id)
    FROM cu u LEFT JOIN oc ON oc.e_customer_id = u.e_customer_id), '[]'::json)
) AS body;
`, options: { queryReplacement: expr('{{ $json.params }}') } } } });

const shape = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Shape', position: [3080, -400],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// HubSpot has the change; the warehouse write only speeds up what the tool shows.
const j = $input.first().json || {};
if (j.body) return { "body": j.body };
const msg = String((j.error && (j.error.message || j.error)) || 'no answer from the warehouse').slice(0, 300);
return { "statusCode": 200, "body": { "success": true, "warning": "Saved in HubSpot; the tool shows it after the next sync (" + msg + ")." } };
` } } });

const respond = node({ type: 'n8n-nodes-base.respondToWebhook', version: 1.1, config: { name: 'Respond', position: [3300, 0],
  parameters: { respondWith: 'json', responseBody: expr('{{ JSON.stringify($json.body) }}'), options: { responseCode: expr('{{ $json.statusCode || 200 }}') } } } });

export default workflow('contact-link', 'e-order-placement: contact link')
  .add(hook).to(readToken).to(hasToken
    .onTrue(verify.to(check).to(okQ
      .onTrue(allowed.to(decide).to(okQ2
        .onTrue(isLink
          .onTrue(hsLink.to(afterHs.to(okQ3.onTrue(save.to(shape).to(respond)).onFalse(respond))))
          .onFalse(hsUnlink.to(afterHs)))
        .onFalse(respond)))
      .onFalse(respond)))
    .onFalse(respond));
