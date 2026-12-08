import { workflow, node, trigger, ifElse, expr } from '@n8n/workflow-sdk';

// e-order-placement: contact create (2026-12-08, on request: "in the contact
// tab, there should be a button to create a contact"). Creates one HubSpot
// contact linked to one customer, owned by the customer's owner, then writes it
// to the warehouse copy (hs_contacts, hs_contact_companies) so the Contacts tab
// shows it before the next `hs contacts sync`.

const JWT = { jwtAuth: { id: '6sDOPAJdRYI8fpxX', name: 'Fairbank session (JWT)' } };
const PG = { postgres: { id: 'wiJjdZBJJ71KnbxL', name: 'fairbank warehouse' } };
const HS = { hubspotApi: { id: '4HKK5aFFmTGesa3H', name: 'fairbank' } };

const hook = trigger({ type: 'n8n-nodes-base.webhook', version: 2, config: { name: 'Webhook', position: [0, 0], credentials: JWT,
  parameters: { httpMethod: 'POST', path: 'e-order-placement/contact-create', responseMode: 'responseNode', authentication: 'jwtAuth', options: { allowedOrigins: '*' } } } });

const readToken = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Read token', position: [220, 0],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// Contact create (2026-12-08): POST { company_id, firstname, lastname, title, email, phone }.
// Admins (Eclipse user ids, upper case): keep in step with ADMIN_USERS in
// docs/order-placement/rail.js and the contact link flow.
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

const hasToken = ifElse({ version: 2, config: { name: 'Has token?', position: [440, 0], parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: [{ id: 'c3a1d0e0-0000-4000-8000-000000000001', leftValue: expr('{{ $json.ok }}'), rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} } } });

const verify = node({ type: 'n8n-nodes-base.jwt', version: 1, config: { name: 'Verify session', position: [660, -100], credentials: JWT,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { operation: 'verify', token: expr('{{ $json.token }}'), options: { algorithm: 'HS256' } } } });

const check = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Check', position: [880, -100],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// The JWT node checked the signature and expiry with the session secret.
// ADMINS and EXEC (same list as the contact link flow and EXEC_EMAILS in
// docs/order-placement/rail.js) may add a contact to any customer; everyone
// else only to customers they own (Postgres: allowed decides).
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
const clean = (x, max) => String(x == null ? '' : x).replace(/[\\u0000-\\u001f]/g, ' ').replace(/\\s+/g, ' ').trim().slice(0, max);
const company = clean(b.company_id, 30);
const f = {
  firstname: clean(b.firstname, 100),
  lastname: clean(b.lastname, 100),
  title: clean(b.title, 150),
  email: clean(b.email, 200).toLowerCase(),
  phone: clean(b.phone, 40),
};
if (!/^\\d{1,20}$/.test(company)) return deny(400, 'Bad company_id');
if (!f.firstname && !f.lastname) return deny(400, 'Enter a first or last name.');
if (!f.email && !f.phone) return deny(400, 'Enter an email or a phone.');
if (f.email && !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(f.email)) return deny(400, 'That email does not look right.');
if (f.phone && f.phone.replace(/\\D/g, '').length < 7) return deny(400, 'That phone does not look right.');
if (!everyone && !me) return deny(403, 'Your session has no Eclipse user id.');
return { "ok": true, "company": company, "fields": f, "params": [company, me, everyone ? '1' : '0', f.email] };
` } } });

const okQ = ifElse({ version: 2, config: { name: 'OK?', position: [1100, -100], parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: [{ id: 'c3a1d0e0-0000-4000-8000-000000000002', leftValue: expr('{{ $json.ok }}'), rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} } } });

const allowed = node({ type: 'n8n-nodes-base.postgres', version: 2.6, config: { name: 'Postgres: allowed', position: [1320, -200], credentials: PG,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { operation: 'executeQuery', query: `-- e-order-placement/contact-create: may this user add a contact to this customer,
-- who owns the customer, and is the email already on a contact?
-- $1 company id, $2 the token's Eclipse user id, $3 '1' = admin or exec, $4 email ('' = none).
WITH p AS (SELECT $1::text AS company, upper(btrim(coalesce($2::text, ''))) AS e_user_id, $3::text = '1' AS everyone, lower(btrim(coalesce($4::text, ''))) AS email),
me AS (
  SELECT o.id FROM hs_users u JOIN hs_owners o ON o.user_id = u.hs_internal_user_id, p
  WHERE upper(btrim(u.e_user_id)) = p.e_user_id LIMIT 1
),
cu AS (SELECT c.hs_id, c.owner_id FROM hs_customers c, p WHERE c.hs_id = p.company AND NOT coalesce(c.archived, false)),
dup AS (
  SELECT k.hs_id, NULLIF(btrim(concat_ws(' ', k.firstname, k.lastname)), '') AS name,
    EXISTS (SELECT 1 FROM hs_contact_companies x, p WHERE x.contact_id = k.hs_id AND x.company_id = p.company) AS linked
  FROM hs_contacts k, p WHERE p.email <> '' AND NOT k.archived AND p.email = ANY (k.emails) LIMIT 1
)
SELECT json_build_object(
  'company_found', EXISTS (SELECT 1 FROM cu),
  'owner_id', (SELECT owner_id FROM cu),
  'allowed', (SELECT everyone FROM p) OR coalesce((SELECT id::text FROM me) = (SELECT owner_id::text FROM cu), false),
  'existing', (SELECT json_build_object('id', hs_id, 'name', name, 'linked', linked) FROM dup)
) AS r;
`, options: { queryReplacement: expr('{{ $json.params }}') } } } });

const decide = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Decide', position: [1540, -200],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// Refusals, the duplicate email check, then the HubSpot properties.
const j = $input.first().json || {};
const c = $('Check').first().json;
const deny = (status, msg, extra) => ({ "ok": false, "statusCode": status, "body": Object.assign({ "error": msg }, extra || {}) });
const r = j.r;
if (!r) return deny(502, 'The warehouse did not answer: ' + String((j.error && (j.error.message || j.error)) || 'no answer').slice(0, 200));
if (!r.company_found) return deny(404, 'That customer was not found.');
if (!r.allowed) return deny(403, 'You can only add contacts to your own customers.');
if (r.existing && r.existing.id) return deny(409, 'A contact with this email already exists' + (r.existing.name ? ' (' + r.existing.name + ')' : '') + '.',
  { "existing_id": String(r.existing.id), "existing_name": r.existing.name || '', "linked": !!r.existing.linked });
const f = c.fields;
// HubSpot refused the display format "+1 613-222-0328" on a contact update
// with a 400 (contact update flow, execution 454076, 2026-12-08). The phone
// goes as E.164 ("+16132220328", " ext9" kept), the shape
// customer-update.json's phoneE164() writes.
const splitExt = (raw) => {
  const t = String(raw || '').trim();
  const m = t.match(/^(.*?)\\s*(?:ext\\.?|extension|x|#)\\s*(\\d{1,10})\\s*$/i);
  return m ? { main: m[1].trim(), ext: m[2] } : { main: t, ext: '' };
};
const phoneE164 = (raw) => {
  const { main, ext } = splitExt(raw);
  const d = main.replace(/\\D/g, '');
  const n = d.length === 10 && !main.startsWith('+') ? '+1' + d : d.length === 11 && d[0] === '1' ? '+' + d : main.startsWith('+') ? '+' + d : main;
  return n + (ext ? ' ext' + ext : '');
};
const props = {};
if (f.firstname) props.firstname = f.firstname;
if (f.lastname) props.lastname = f.lastname;
if (f.title) props.jobtitle = f.title;
if (f.email) props.email = f.email;
if (f.phone) props.phone = phoneE164(f.phone);
const ownerId = /^\\d+$/.test(String(r.owner_id || '')) ? String(r.owner_id) : '';
if (ownerId) props.hubspot_owner_id = ownerId;
return { "ok": true, "company": c.company, "fields": f, "owner_id": ownerId, "props": props,
  "assoc": [{ "to": { "id": c.company }, "types": [{ "associationCategory": "HUBSPOT_DEFINED", "associationTypeId": 279 }] }] };
` } } });

const okQ2 = ifElse({ version: 2, config: { name: 'Allowed?', position: [1760, -200], parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: [{ id: 'c3a1d0e0-0000-4000-8000-000000000003', leftValue: expr('{{ $json.ok }}'), rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} } } });

const hsCreate = node({ type: 'CUSTOM.hubspotApi', version: 1, config: { name: 'HubSpot: create contact', position: [1980, -300], credentials: HS,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { resource: 'objects', objectType: '0-1', operation: 'create', createInputMode: 'json',
    createJson: expr('{{ $json.props }}'), createAssociationsJson: expr('{{ $json.assoc }}') } } });

const afterHs = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'HubSpot OK?', position: [2200, -300],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// The HubSpot node continues on error. A duplicate email that the warehouse
// copy did not know about yet comes back as a 409 conflict with "Existing ID: N".
const j = $input.first().json || {};
const d = $('Decide').first().json;
const errText = j.error ? String(j.error.message || j.error.description || JSON.stringify(j.error)) : '';
if (errText || !j.id) {
  const all = errText + ' ' + String(j.message || '');
  const ex = /Existing ID:\\s*(\\d+)/i.exec(all);
  if (ex) return { "ok": false, "statusCode": 409, "body": { "error": "A contact with this email already exists.", "existing_id": ex[1], "existing_name": "", "linked": false } };
  return { "ok": false, "statusCode": 502, "body": { "error": "HubSpot: " + (all.trim() || 'the contact was not created').slice(0, 300) } };
}
const f = d.fields;
const phones = f.phone ? [f.phone] : [];
const search = [f.firstname, f.lastname, f.title, f.email, f.phone].filter(Boolean).join(' ').toLowerCase() +
  ' ' + phones.map((x) => x.replace(/\\D/g, '')).join(' ');
return { "ok": true, "id": String(j.id),
  "params": [String(j.id), f.firstname, f.lastname, f.title, f.email, f.phone, d.owner_id, d.company, search] };
` } } });

const okQ3 = ifElse({ version: 2, config: { name: 'Saved in HubSpot?', position: [2420, -300], parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: [{ id: 'c3a1d0e0-0000-4000-8000-000000000004', leftValue: expr('{{ $json.ok }}'), rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} } } });

const save = node({ type: 'n8n-nodes-base.postgres', version: 2.6, config: { name: 'Postgres: save', position: [2640, -400], credentials: PG,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { operation: 'executeQuery', query: `-- e-order-placement/contact-create: the new contact in the warehouse copy, so the
-- tool shows it before the next hs contacts sync (which rewrites it from HubSpot).
-- $1 contact id, $2 firstname, $3 lastname, $4 title, $5 email, $6 phone,
-- $7 owner id, $8 company id, $9 search text.
WITH p AS (SELECT $1::text AS id, NULLIF(btrim($2::text), '') AS firstname, NULLIF(btrim($3::text), '') AS lastname,
  NULLIF(btrim($4::text), '') AS title, NULLIF(btrim($5::text), '') AS email, NULLIF(btrim($6::text), '') AS phone,
  NULLIF(btrim($7::text), '') AS owner_id, $8::text AS company, coalesce($9::text, '') AS search),
k AS (
  INSERT INTO hs_contacts (hs_id, firstname, lastname, title, emails, phones, owner_id, email_count, hs_modified_at, search, archived, last_seen_at)
  SELECT id, firstname, lastname, title,
    CASE WHEN email IS NULL THEN '{}'::text[] ELSE ARRAY[email] END,
    CASE WHEN phone IS NULL THEN '{}'::text[] ELSE ARRAY[phone] END,
    owner_id, 0, now(), search, false, now()
  FROM p
  ON CONFLICT (hs_id) DO NOTHING RETURNING 1
),
cc AS (
  INSERT INTO hs_contact_companies (contact_id, company_id) SELECT id, company FROM p
  ON CONFLICT DO NOTHING RETURNING 1
)
SELECT json_build_object(
  'success', true,
  'contact', (SELECT json_build_object('id', id, 'firstname', firstname, 'lastname', lastname, 'title', title,
    'emails', CASE WHEN email IS NULL THEN '[]'::json ELSE json_build_array(email) END,
    'phones', CASE WHEN phone IS NULL THEN '[]'::json ELSE json_build_array(phone) END,
    'email_count', 0, 'owner_id', owner_id) FROM p),
  'company_id', (SELECT company FROM p),
  'written', (SELECT count(*) FROM k) + (SELECT count(*) FROM cc)
) AS body;
`, options: { queryReplacement: expr('{{ $json.params }}') } } } });

const shape = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Shape', position: [2860, -400],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// HubSpot has the contact; the warehouse write only speeds up what the tool shows.
const j = $input.first().json || {};
if (j.body) return { "body": j.body };
const id = $('HubSpot OK?').first().json.id;
const msg = String((j.error && (j.error.message || j.error)) || 'no answer from the warehouse').slice(0, 300);
return { "statusCode": 200, "body": { "success": true, "contact": { "id": id }, "warning": "Saved in HubSpot; the tool shows it after the next sync (" + msg + ")." } };
` } } });

const logActivity = node({ type: 'n8n-nodes-base.postgres', version: 2.6, config: { name: 'Postgres: log activity', position: [3080, 240], credentials: PG,
  onError: 'continueRegularOutput', notes: 'One fairbank_sales_activity row (contact_created). Continues on error.',
  parameters: { operation: 'executeQuery', query: `-- Rep activity log (fairbank_sales_activity, 2026-12-08). One row per id in $5
-- (comma list); an empty $5 writes nothing. Continues on error: the action
-- itself already happened.
-- $1 activity, $2 rep e_user_id, $3 login e_user_id, $4 login email,
-- $5 ref ids, $6 e_customer_id, $7 HubSpot object id, $8 detail JSON.
INSERT INTO fairbank_sales_activity (activity, e_user_id, login_e_user_id, login_email, ref_id, e_customer_id, hs_object_id, detail)
SELECT $1::text, NULLIF(upper(btrim($2::text)), ''), NULLIF(upper(btrim($3::text)), ''), NULLIF(lower(btrim($4::text)), ''),
  btrim(r), NULLIF(btrim($6::text), ''), NULLIF(btrim($7::text), ''), COALESCE(NULLIF(btrim($8::text), ''), '{}')::jsonb
FROM unnest(string_to_array(NULLIF(btrim($5::text), ''), ',')) AS r
WHERE btrim(r) <> ''
RETURNING activity_id;
`, options: { queryReplacement: expr("{{ ['contact_created', $('Check').first().json.params[1], $('Check').first().json.params[1], (($('Verify session').first().json.payload || $('Verify session').first().json || {}).email || ''), String($('HubSpot OK?').first().json.id || ''), '', String($('HubSpot OK?').first().json.id || ''), JSON.stringify({ company_id: $('Check').first().json.company })] }}") } } } });

const respond = node({ type: 'n8n-nodes-base.respondToWebhook', version: 1.1, config: { name: 'Respond', position: [3080, 0],
  parameters: { respondWith: 'json', responseBody: expr('{{ JSON.stringify($json.body) }}'), options: { responseCode: expr('{{ $json.statusCode || 200 }}') } } } });

export default workflow('contact-create', 'e-order-placement: contact create')
  .add(hook).to(readToken).to(hasToken
    .onTrue(verify.to(check).to(okQ
      .onTrue(allowed.to(decide).to(okQ2
        .onTrue(hsCreate.to(afterHs).to(okQ3
          .onTrue(save.to(shape).to([respond, logActivity]))
          .onFalse(respond)))
        .onFalse(respond)))
      .onFalse(respond)))
    .onFalse(respond));
