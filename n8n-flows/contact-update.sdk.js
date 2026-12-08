import { workflow, node, trigger, ifElse, expr } from '@n8n/workflow-sdk';

// e-order-placement: contact update (2026-12-08, on request: "also need a
// crayon to edit the contact"). Changes a HubSpot contact's first name, last
// name, job title, primary email or phone, then reads the contact back and
// rewrites its warehouse row (hs_contacts) the way `hs contacts sync` does, so
// the Contacts tab shows the change before the next sync.

const JWT = { jwtAuth: { id: '6sDOPAJdRYI8fpxX', name: 'Fairbank session (JWT)' } };
const PG = { postgres: { id: 'wiJjdZBJJ71KnbxL', name: 'fairbank warehouse' } };
const HS = { hubspotApi: { id: '4HKK5aFFmTGesa3H', name: 'fairbank' } };

const hook = trigger({ type: 'n8n-nodes-base.webhook', version: 2, config: { name: 'Webhook', position: [0, 0], credentials: JWT,
  parameters: { httpMethod: 'POST', path: 'e-order-placement/contact-update', responseMode: 'responseNode', authentication: 'jwtAuth', options: { allowedOrigins: '*' } } } });

const readToken = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Read token', position: [220, 0],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// Contact update (2026-12-08): POST { contact_id, fields: { firstname?, lastname?, title?, email?, phone? } }.
// Only the fields sent change; an empty string clears that property.
// Admins (Eclipse user ids, upper case): keep in step with ADMIN_USERS in
// docs/order-placement/rail.js and the contact link / create flows.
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

const hasToken = ifElse({ version: 2, config: { name: 'Has token?', position: [440, 0], parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: [{ id: 'd4b2e1f0-0000-4000-8000-000000000001', leftValue: expr('{{ $json.ok }}'), rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} } } });

const verify = node({ type: 'n8n-nodes-base.jwt', version: 1, config: { name: 'Verify session', position: [660, -100], credentials: JWT,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { operation: 'verify', token: expr('{{ $json.token }}'), options: { algorithm: 'HS256' } } } });

const check = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Check', position: [880, -100],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// The JWT node checked the signature and expiry with the session secret.
// ADMINS and EXEC (same list as the contact link and create flows) may edit
// any contact; everyone else only contacts they own (Postgres: allowed decides).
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
const contact = clean(b.contact_id, 30);
if (!/^\\d{1,20}$/.test(contact)) return deny(400, 'Bad contact_id');
const inF = (b.fields && typeof b.fields === 'object') ? b.fields : {};
const MAX = { firstname: 100, lastname: 100, title: 150, email: 200, phone: 40 };
const f = {};
for (const k of Object.keys(MAX)) {
  if (Object.prototype.hasOwnProperty.call(inF, k)) f[k] = clean(inF[k], MAX[k]);
}
if (f.email != null) f.email = f.email.toLowerCase();
if (!Object.keys(f).length) return deny(400, 'Nothing to change.');
if (f.email && !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(f.email)) return deny(400, 'That email does not look right.');
if (f.phone && f.phone.replace(/\\D/g, '').length < 7) return deny(400, 'That phone does not look right.');
if (!everyone && !me) return deny(403, 'Your session has no Eclipse user id.');
return { "ok": true, "contact": contact, "fields": f, "params": [contact, me, everyone ? '1' : '0', f.email || ''] };
` } } });

const okQ = ifElse({ version: 2, config: { name: 'OK?', position: [1100, -100], parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: [{ id: 'd4b2e1f0-0000-4000-8000-000000000002', leftValue: expr('{{ $json.ok }}'), rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} } } });

const allowed = node({ type: 'n8n-nodes-base.postgres', version: 2.6, config: { name: 'Postgres: allowed', position: [1320, -200], credentials: PG,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { operation: 'executeQuery', query: `-- e-order-placement/contact-update: may this user change this contact, what is
-- its current name, and is the new email already on another contact?
-- $1 contact id, $2 the token's Eclipse user id, $3 '1' = admin or exec, $4 new email ('' = none).
-- Owners rule (same as contact link): the owners of the contact's customers,
-- or the contact's own owner when it has no customers.
WITH p AS (SELECT $1::text AS contact, upper(btrim(coalesce($2::text, ''))) AS e_user_id, $3::text = '1' AS everyone, lower(btrim(coalesce($4::text, ''))) AS email),
me AS (
  SELECT o.id FROM hs_users u JOIN hs_owners o ON o.user_id = u.hs_internal_user_id, p
  WHERE upper(btrim(u.e_user_id)) = p.e_user_id LIMIT 1
),
k AS (SELECT k.hs_id, k.owner_id, k.firstname, k.lastname FROM hs_contacts k, p WHERE k.hs_id = p.contact AND NOT k.archived),
cust_owners AS (
  SELECT c.owner_id FROM hs_contact_companies cc, p, hs_customers c
  WHERE cc.contact_id = p.contact AND c.hs_id = cc.company_id AND NOT coalesce(c.archived, false)
),
dup AS (
  SELECT k2.hs_id, NULLIF(btrim(concat_ws(' ', k2.firstname, k2.lastname)), '') AS name
  FROM hs_contacts k2, p WHERE p.email <> '' AND NOT k2.archived AND k2.hs_id <> p.contact AND p.email = ANY (k2.emails) LIMIT 1
)
SELECT json_build_object(
  'contact_found', EXISTS (SELECT 1 FROM k),
  'firstname', (SELECT firstname FROM k),
  'lastname', (SELECT lastname FROM k),
  'allowed', (SELECT everyone FROM p) OR coalesce((SELECT id::text FROM me) = ANY (
    CASE WHEN EXISTS (SELECT 1 FROM cust_owners)
      THEN ARRAY(SELECT owner_id::text FROM cust_owners WHERE owner_id IS NOT NULL)
      ELSE ARRAY(SELECT owner_id::text FROM k WHERE owner_id IS NOT NULL) END), false),
  'existing', (SELECT json_build_object('id', hs_id, 'name', name) FROM dup)
) AS r;
`, options: { queryReplacement: expr('{{ $json.params }}') } } } });

const decide = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Decide', position: [1540, -200],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// Refusals, the duplicate email check, then the HubSpot properties to change.
const j = $input.first().json || {};
const c = $('Check').first().json;
const deny = (status, msg, extra) => ({ "ok": false, "statusCode": status, "body": Object.assign({ "error": msg }, extra || {}) });
const r = j.r;
if (!r) return deny(502, 'The warehouse did not answer: ' + String((j.error && (j.error.message || j.error)) || 'no answer').slice(0, 200));
if (!r.contact_found) return deny(404, 'That contact was not found.');
if (!r.allowed) return deny(403, 'You can only change your own contacts.');
if (r.existing && r.existing.id) return deny(409, 'Another contact already has this email' + (r.existing.name ? ' (' + r.existing.name + ')' : '') + '.',
  { "existing_id": String(r.existing.id), "existing_name": r.existing.name || '' });
const f = c.fields;
const first = f.firstname != null ? f.firstname : (r.firstname || '');
const last = f.lastname != null ? f.lastname : (r.lastname || '');
if (!first && !last) return deny(400, 'Keep a first or last name.');
// HubSpot refused the page's display format "+1 613-222-0328" with a 400
// (execution 454076, 2026-12-08). The phone goes as E.164 ("+16132220328",
// " ext9" kept), the shape customer-update.json's phoneE164() writes.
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
const MAP = { firstname: 'firstname', lastname: 'lastname', title: 'jobtitle', email: 'email', phone: 'phone' };
const props = {};
for (const k of Object.keys(f)) props[MAP[k]] = k === 'phone' && f[k] ? phoneE164(f[k]) : f[k];
return { "ok": true, "contact": c.contact, "props": props };
` } } });

const okQ2 = ifElse({ version: 2, config: { name: 'Allowed?', position: [1760, -200], parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: [{ id: 'd4b2e1f0-0000-4000-8000-000000000003', leftValue: expr('{{ $json.ok }}'), rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} } } });

const hsUpdate = node({ type: 'CUSTOM.hubspotApi', version: 1, config: { name: 'HubSpot: update contact', position: [1980, -300], credentials: HS,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { resource: 'objects', objectType: '0-1', operation: 'update', objectId: expr('{{ $json.contact }}'),
    updateInputMode: 'json', updateJson: expr('{{ $json.props }}') } } });

const afterHs = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'HubSpot OK?', position: [2200, -300],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// The HubSpot node continues on error. A duplicate email the warehouse copy
// did not know about yet comes back as a conflict with "Existing ID: N".
const j = $input.first().json || {};
const d = $('Decide').first().json;
const errText = j.error ? String(j.error.message || j.error.description || JSON.stringify(j.error)) : '';
if (errText || !j.id) {
  const all = errText + ' ' + String(j.message || '');
  const ex = /Existing ID:\\s*(\\d+)/i.exec(all);
  if (ex) return { "ok": false, "statusCode": 409, "body": { "error": "Another contact already has this email.", "existing_id": ex[1], "existing_name": "" } };
  return { "ok": false, "statusCode": 502, "body": { "error": "HubSpot: " + (all.trim() || 'the contact was not changed').slice(0, 300) } };
}
return { "ok": true, "contact": d.contact };
` } } });

const okQ3 = ifElse({ version: 2, config: { name: 'Saved in HubSpot?', position: [2420, -300], parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: [{ id: 'd4b2e1f0-0000-4000-8000-000000000004', leftValue: expr('{{ $json.ok }}'), rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} } } });

const hsGet = node({ type: 'CUSTOM.hubspotApi', version: 1, config: { name: 'HubSpot: read contact', position: [2640, -400], credentials: HS,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { resource: 'objects', objectType: '0-1', operation: 'get', objectId: expr('{{ $json.contact }}'),
    properties: ["firstname", "lastname", "jobtitle", "email", "hs_additional_emails", "alternate_email", "phone", "mobilephone", "hubspot_owner_id"] } } });

const build = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Build row', position: [2860, -400],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// The warehouse row, built the way hs contacts sync builds it: emails = email,
// hs_additional_emails, alternate_email (lower case, no repeats); phones = phone,
// mobilephone (no repeats by digits); search = names, title, emails, phones, digits.
const j = $input.first().json || {};
const id = $('HubSpot OK?').first().json.contact;
const p = j.properties || {};
if (j.error || !j.id) return { "ok": false, "id": id, "why": String((j.error && (j.error.message || j.error)) || 'no answer from HubSpot').slice(0, 200),
  "params": ['0', '', '', '', '[]', '[]', '', ''] };
const t = (x) => String(x == null ? '' : x).trim();
const emails = [];
const addE = (x) => { const e = t(x).toLowerCase(); if (e && !emails.includes(e)) emails.push(e); };
addE(p.email);
t(p.hs_additional_emails).split(';').forEach(addE);
addE(p.alternate_email);
const phones = [];
const seen = new Set();
[p.phone, p.mobilephone].forEach((x) => { const v = t(x); const dg = v.replace(/\\D/g, ''); if (v && !seen.has(dg || v)) { seen.add(dg || v); phones.push(v); } });
const firstname = t(p.firstname), lastname = t(p.lastname), title = t(p.jobtitle);
const search = [firstname, lastname, title, ...emails, ...phones].filter(Boolean).join(' ').toLowerCase() +
  ' ' + phones.map((x) => x.replace(/\\D/g, '')).join(' ');
return { "ok": true, "id": id, "params": [id, firstname, lastname, title, JSON.stringify(emails), JSON.stringify(phones), t(p.hubspot_owner_id), search] };
` } } });

const save = node({ type: 'n8n-nodes-base.postgres', version: 2.6, config: { name: 'Postgres: save', position: [3080, -400], credentials: PG,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { operation: 'executeQuery', query: `-- e-order-placement/contact-update: the changed contact in the warehouse copy.
-- $1 contact id ('0' = HubSpot read failed, writes nothing), $2 firstname, $3 lastname,
-- $4 title, $5 emails JSON, $6 phones JSON, $7 owner id, $8 search text.
-- The next hs contacts sync rewrites it from HubSpot.
WITH p AS (SELECT $1::text AS id, NULLIF($2::text, '') AS firstname, NULLIF($3::text, '') AS lastname,
  NULLIF($4::text, '') AS title,
  ARRAY(SELECT json_array_elements_text($5::json)) AS emails,
  ARRAY(SELECT json_array_elements_text($6::json)) AS phones,
  NULLIF($7::text, '') AS owner_id, coalesce($8::text, '') AS search),
u AS (
  UPDATE hs_contacts k SET firstname = p.firstname, lastname = p.lastname, title = p.title,
    emails = p.emails, phones = p.phones, owner_id = coalesce(p.owner_id, k.owner_id),
    search = p.search, hs_modified_at = now()
  FROM p WHERE k.hs_id = p.id
  RETURNING k.hs_id, k.firstname, k.lastname, k.title, k.emails, k.phones, k.email_count, k.owner_id
)
SELECT json_build_object(
  'success', true,
  'contact', (SELECT json_build_object('id', hs_id, 'firstname', firstname, 'lastname', lastname, 'title', title,
    'emails', to_json(emails), 'phones', to_json(phones), 'email_count', email_count, 'owner_id', owner_id) FROM u),
  'written', (SELECT count(*) FROM u)
) AS body;
`, options: { queryReplacement: expr('{{ $json.params }}') } } } });

const shape = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Shape', position: [3300, -400],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// HubSpot has the change; the warehouse write only speeds up what the tool shows.
const j = $input.first().json || {};
const b = $('Build row').first().json;
if (b.ok && j.body && j.body.written) return { "body": j.body };
const why = !b.ok ? b.why : String((j.error && (j.error.message || j.error)) || 'the warehouse row was not written').slice(0, 300);
return { "statusCode": 200, "body": { "success": true, "contact": { "id": b.id }, "warning": "Saved in HubSpot; the tool shows it after the next sync (" + why + ")." } };
` } } });

const respond = node({ type: 'n8n-nodes-base.respondToWebhook', version: 1.1, config: { name: 'Respond', position: [3520, 0],
  parameters: { respondWith: 'json', responseBody: expr('{{ JSON.stringify($json.body) }}'), options: { responseCode: expr('{{ $json.statusCode || 200 }}') } } } });

export default workflow('contact-update', 'e-order-placement: contact update')
  .add(hook).to(readToken).to(hasToken
    .onTrue(verify.to(check).to(okQ
      .onTrue(allowed.to(decide).to(okQ2
        .onTrue(hsUpdate.to(afterHs).to(okQ3
          .onTrue(hsGet.to(build).to(save).to(shape).to(respond))
          .onFalse(respond)))
        .onFalse(respond)))
      .onFalse(respond)))
    .onFalse(respond));
