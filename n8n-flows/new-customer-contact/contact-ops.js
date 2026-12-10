// update_workflow operations for contact-create and contact-update, built from
// the same contact-lib.js as new-customer-contact (2026-12-10 (on request):
// "one source for contact creation, and webtool contact creates and edits
// reach Eclipse"). build.js expands each "// @lib ..." line and writes
//   ../contact-create-eclipse.ops.json  (BPW30TOUEWBgC4de)
//   ../contact-update-eclipse.ops.json  (MemHa2wVF86sV1W3)
//   ../contact-update-shared-phones.ops.json  (MemHa2wVF86sV1W3, 2026-12-10)
// The ops apply to the live versions of 2026-12-10 (contact-create
// 0a43b081-1936-4e96-b820-4214f319dd6f, contact-update
// 1225a182-30dc-4740-820b-4230ba1a648d).
//
// Both flows answer the page exactly as before (nothing new runs before
// Respond), then in the same execution, after "Respond (saved)":
//   contact-create: when the customer has an Eclipse id, create the Eclipse
//     contact on it and write e_contact_id / e_customer_ids to HubSpot.
//   contact-update: when the contact has an e_contact_id, send Eclipse the
//     fields the edit changed (read back from HubSpot).
// A failure after the answer creates a HubSpot task on the contact and ends
// the execution with an error (as HS Contact -> E does).

// The shared session check (lib/session.js) goes in as a <lib:session> block, so
// tools/lib-sync.js can check it in the live flow.
const { block } = require('../tools/lib-sync.js');
const HS = { hubspotApi: { id: '4HKK5aFFmTGesa3H', name: 'fairbank' } };
const EC = { eclipseApi: { id: 'PVIgwtzRL74PSVft', name: 'eclipse' } };

const ifTrue = (id, left) => ({ conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' },
  conditions: [{ id, leftValue: left, rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} });

const respondSaved = (position) => ({ type: 'addNode', node: { name: 'Respond (saved)', type: 'n8n-nodes-base.respondToWebhook', typeVersion: 1.1, position,
  parameters: { respondWith: 'json', responseBody: '={{ JSON.stringify($json.body) }}', options: { responseCode: '={{ $json.statusCode || 200 }}' } } } });

// Error task + Stop and Error, shared by both flows.
const errorNodes = (x, y) => [
  { type: 'addNode', node: { name: 'HubSpot: error task', type: 'CUSTOM.hubspotApi', typeVersion: 1, position: [x, y], credentials: HS,
    parameters: { resource: 'objects', objectType: '0-27', operation: 'create', createInputMode: 'json',
      createJson: '={{ $json.task }}', createAssociationsJson: '={{ $json.assoc }}' } } },
  { type: 'setNodeSettings', nodeName: 'HubSpot: error task', settings: { onError: 'continueRegularOutput', alwaysOutputData: true, retryOnFail: true, maxTries: 3, waitBetweenTries: 1000 } },
  { type: 'addNode', node: { name: 'Stop and Error', type: 'n8n-nodes-base.stopAndError', typeVersion: 1, position: [x + 220, y],
    parameters: { errorMessage: "={{ $('Eclipse error').first().json.error_message }}" } } },
  { type: 'addConnection', source: 'Eclipse error', target: 'HubSpot: error task' },
  { type: 'addConnection', source: 'HubSpot: error task', target: 'Stop and Error' },
];

// ---------------------------------------------------------------- contact-create

const CREATE_CHECK = `// Contact create (2026-12-08): POST { company_id, firstname, lastname, title, email, phone, phones }.
// One session check (2026-12-10 (on request): speed audit #10, shared
// lib/session.js): the Webhook's JWT auth already checked the token, so Read
// token, Has token? and Verify session are gone and the claims are read here.
// login_email: the token's email, for Postgres: log activity (it read
// Verify session before).
// Admin or exec in the token's roles claim (the 'roles' row of
// fairbank_sales_settings, added by session refresh) may add a contact to any customer; everyone
// else only to customers they own (Postgres: allowed decides).
// Cleaning rules: n8n-flows/new-customer-contact/contact-lib.js (2026-12-10 (on request)).
${block('session')}
// @lib clean readPhones
const s = sessionCheck($input.first().json || {});
if (!s.ok) return s;
const deny = (status, msg) => ({ "ok": false, "statusCode": status, "body": { "error": msg } });
const me = s.me;
const everyone = s.roles.includes('admin') || s.roles.includes('exec');
const b = s.body;
const company = clean(b.company_id, 30);
const f = {
  firstname: clean(b.firstname, 100),
  lastname: clean(b.lastname, 100),
  title: clean(b.title, 150),
  email: clean(b.email, 200).toLowerCase(),
  phone: clean(b.phone, 40),
};
// Phones (2026-12-09, on request: labels in the contact forms): phones is
// [{ number, label }], primary first (max 10). An older page sends phone only.
f.phones = Array.isArray(b.phones) ? readPhones(b.phones) : (f.phone ? [{ number: f.phone, label: '' }] : []);
f.phone = f.phones.length ? f.phones[0].number : '';
if (!/^\\d{1,20}$/.test(company)) return deny(400, 'Bad company_id');
if (!f.firstname && !f.lastname) return deny(400, 'Enter a first or last name.');
if (!f.email && !f.phone) return deny(400, 'Enter an email or a phone.');
if (f.email && !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(f.email)) return deny(400, 'That email does not look right.');
if (f.phones.some((p) => p.number.replace(/\\D/g, '').length < 7)) return deny(400, 'That phone does not look right.');
if (!everyone && !me) return deny(403, 'Your session has no Eclipse user id.');
return { "ok": true, "company": company, "fields": f, "params": [company, me, everyone ? '1' : '0', f.email], "login_email": String(s.claims.email || '') };
`;

const CREATE_DECIDE = `// Refusals, the duplicate email check, then the HubSpot properties.
// Properties: n8n-flows/new-customer-contact/contact-lib.js contactProps()
// (2026-12-10 (on request): the same rules as new-customer-contact).
// @lib contactProps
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
const props = contactProps({ firstname: f.firstname, lastname: f.lastname, title: f.title, emails: f.email ? [f.email] : [], phones: f.phones });
const ownerId = /^\\d+$/.test(String(r.owner_id || '')) ? String(r.owner_id) : '';
if (ownerId) props.hubspot_owner_id = ownerId;
// The customer's Eclipse id (2026-12-10): Eclipse plan creates the Eclipse
// contact on it after the answer.
const eCustomerId = /^\\d+$/.test(String(r.e_customer_id || '').trim()) ? String(r.e_customer_id).trim() : '';
return { "ok": true, "company": c.company, "fields": f, "owner_id": ownerId, "e_customer_id": eCustomerId, "props": props,
  "assoc": [{ "to": { "id": c.company }, "types": [{ "associationCategory": "HUBSPOT_DEFINED", "associationTypeId": 279 }] }] };
`;

const CREATE_ALLOWED = `-- e-order-placement/contact-create: may this user add a contact to this customer,
-- who owns the customer, its Eclipse id (2026-12-10, for the Eclipse contact
-- created after the answer), and is the email already on a contact?
-- $1 company id, $2 the token's Eclipse user id, $3 '1' = admin or exec, $4 email ('' = none).
WITH p AS (SELECT $1::text AS company, upper(btrim(coalesce($2::text, ''))) AS e_user_id, $3::text = '1' AS everyone, lower(btrim(coalesce($4::text, ''))) AS email),
me AS (
  SELECT o.id FROM hs_users u JOIN hs_owners o ON o.user_id = u.hs_internal_user_id, p
  WHERE upper(btrim(u.e_user_id)) = p.e_user_id LIMIT 1
),
cu AS (SELECT c.hs_id, c.owner_id, c.e_customer_id FROM hs_customers c, p WHERE c.hs_id = p.company AND NOT coalesce(c.archived, false)),
dup AS (
  SELECT k.hs_id, NULLIF(btrim(concat_ws(' ', k.firstname, k.lastname)), '') AS name,
    EXISTS (SELECT 1 FROM hs_contact_companies x, p WHERE x.contact_id = k.hs_id AND x.company_id = p.company) AS linked
  FROM hs_contacts k, p WHERE p.email <> '' AND NOT k.archived AND p.email = ANY (k.emails) LIMIT 1
)
SELECT json_build_object(
  'company_found', EXISTS (SELECT 1 FROM cu),
  'owner_id', (SELECT owner_id FROM cu),
  'e_customer_id', (SELECT e_customer_id::text FROM cu),
  'allowed', (SELECT everyone FROM p) OR coalesce((SELECT id::text FROM me) = (SELECT owner_id::text FROM cu), false),
  'existing', (SELECT json_build_object('id', hs_id, 'name', name, 'linked', linked) FROM dup)
) AS r;
`;

const CREATE_ECLIPSE_PLAN = `// After the answer (2026-12-10 (on request): webtool contact creates reach
// Eclipse now that the HubSpot webhooks go off). The rep already has the
// answer; this runs in the same execution.
// Rule: a contact created in the webtool on a customer that has an Eclipse id
// is always created in Eclipse, on that customer, using its address, as
// new-customer-contact does. HubSpot's create_in_eclipse is not set or read:
// HS Contact -> E's create branch only reacts to a person setting that
// property in HubSpot, and setting it here would make HS Contact -> E (while
// the webhooks are still on) create a second Eclipse contact.
// Body: n8n-flows/new-customer-contact/contact-lib.js eclipseCreateBody().
// @lib eclipseCreateBody
const d = $('Decide').first().json;
const id = String($('HubSpot OK?').first().json.id || '');
const f = d.fields || {};
const eCustomerId = d.e_customer_id || '';
if (!eCustomerId || !id) return { "go": false, "id": id };
return { "go": true, "id": id, "owner_id": d.owner_id || '', "e_customer_id": eCustomerId,
  "body": eclipseCreateBody({ firstname: f.firstname, lastname: f.lastname, title: f.title, emails: f.email ? [f.email] : [], phones: f.phones || [], eCustomerId }) };
`;

const CREATE_ECLIPSE_ERROR = `// The Eclipse create or the e_contact_id write-back failed after the
// answer: a HubSpot task on the contact (like HS Contact -> E), then Stop and Error.
// @lib errText eclipseErrorTask
const pl = $('Eclipse plan').first().json;
const c = $('Eclipse: create contact').first().json || {};
if (c.error || !c.id) {
  return eclipseErrorTask({ contactId: pl.id, ownerId: pl.owner_id, what: 'create',
    action: 'creating this contact in Eclipse (on Eclipse customer ' + pl.e_customer_id + ')', error: errText(c) });
}
const h = $('HubSpot: set Eclipse ids').isExecuted ? ($('HubSpot: set Eclipse ids').first().json || {}) : {};
return eclipseErrorTask({ contactId: pl.id, ownerId: pl.owner_id, what: 'e_contact_id',
  action: 'saving the new Eclipse contact id ' + c.id + ' on this HubSpot contact (Eclipse has the contact; set [E] Contact ID to ' + c.id + ')', error: errText(h) });
`;

const contactCreate = {
  workflowId: 'BPW30TOUEWBgC4de',
  versionName: 'Eclipse contact after the answer, shared contact source',
  operations: [
    { type: 'setNodeParameter', nodeName: 'Postgres: allowed', path: '/query', value: CREATE_ALLOWED },
    { type: 'setNodeParameter', nodeName: 'Check', path: '/jsCode', value: CREATE_CHECK },
    { type: 'setNodeParameter', nodeName: 'Decide', path: '/jsCode', value: CREATE_DECIDE },
    respondSaved([3080, -400]),
    { type: 'removeConnection', source: 'Shape', target: 'Respond' },
    { type: 'removeConnection', source: 'Shape', target: 'Postgres: log activity' },
    { type: 'addConnection', source: 'Shape', target: 'Respond (saved)' },
    { type: 'addConnection', source: 'Respond (saved)', target: 'Postgres: log activity' },
    { type: 'setNodePosition', nodeName: 'Postgres: log activity', position: [3300, -400] },
    // Always passes an item on, so the Eclipse step runs even when the log insert fails.
    { type: 'setNodeSettings', nodeName: 'Postgres: log activity', settings: { alwaysOutputData: true } },
    { type: 'addNode', node: { name: 'Eclipse plan', type: 'n8n-nodes-base.code', typeVersion: 2, position: [3520, -400],
      parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: CREATE_ECLIPSE_PLAN } } },
    { type: 'addNode', node: { name: 'Eclipse customer?', type: 'n8n-nodes-base.if', typeVersion: 2, position: [3740, -400],
      parameters: ifTrue('c3a1d0e0-0000-4000-8000-000000000011', '={{ $json.go }}') } },
    { type: 'addNode', node: { name: 'Eclipse: create contact', type: 'CUSTOM.eclipseApi', typeVersion: 1, position: [3960, -500], credentials: EC,
      parameters: { resource: 'contact', operation: 'create', inputMode: 'json', customJson: '={{ JSON.stringify($json.body) }}' } } },
    { type: 'setNodeSettings', nodeName: 'Eclipse: create contact', settings: { onError: 'continueRegularOutput', alwaysOutputData: true } },
    { type: 'addNode', node: { name: 'Eclipse created?', type: 'n8n-nodes-base.if', typeVersion: 2, position: [4180, -500],
      parameters: ifTrue('c3a1d0e0-0000-4000-8000-000000000012', '={{ !$json.error && !!$json.id }}') } },
    { type: 'addNode', node: { name: 'HubSpot: set Eclipse ids', type: 'CUSTOM.hubspotApi', typeVersion: 1, position: [4400, -600], credentials: HS,
      notes: 'Written right away so E Contacts → HS (every 4 minutes, upsert by e_contact_id) finds this contact instead of making a second one.',
      parameters: { resource: 'objects', objectType: '0-1', operation: 'update', objectId: "={{ $('Eclipse plan').first().json.id }}", updateInputMode: 'json',
        updateJson: "={{ { e_contact_id: String($json.id), e_customer_ids: ($json.entities || []).map((e) => e.entityId).join(';') || $('Eclipse plan').first().json.e_customer_id } }}" } } },
    { type: 'setNodeSettings', nodeName: 'HubSpot: set Eclipse ids', settings: { onError: 'continueRegularOutput', alwaysOutputData: true, retryOnFail: true, maxTries: 3, waitBetweenTries: 1000 } },
    { type: 'addNode', node: { name: 'Ids saved?', type: 'n8n-nodes-base.if', typeVersion: 2, position: [4620, -600],
      parameters: ifTrue('c3a1d0e0-0000-4000-8000-000000000013', '={{ !$json.error && !!$json.id }}') } },
    { type: 'addNode', node: { name: 'Eclipse error', type: 'n8n-nodes-base.code', typeVersion: 2, position: [4840, -400],
      parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: CREATE_ECLIPSE_ERROR } } },
    { type: 'addConnection', source: 'Postgres: log activity', target: 'Eclipse plan' },
    { type: 'addConnection', source: 'Eclipse plan', target: 'Eclipse customer?' },
    { type: 'addConnection', source: 'Eclipse customer?', sourceIndex: 0, target: 'Eclipse: create contact' },
    { type: 'addConnection', source: 'Eclipse: create contact', target: 'Eclipse created?' },
    { type: 'addConnection', source: 'Eclipse created?', sourceIndex: 0, target: 'HubSpot: set Eclipse ids' },
    { type: 'addConnection', source: 'Eclipse created?', sourceIndex: 1, target: 'Eclipse error' },
    { type: 'addConnection', source: 'HubSpot: set Eclipse ids', target: 'Ids saved?' },
    { type: 'addConnection', source: 'Ids saved?', sourceIndex: 1, target: 'Eclipse error' },
    ...errorNodes(5060, -400),
  ],
};

// ---------------------------------------------------------------- contact-update

const UPDATE_ECLIPSE_PLAN = `// After the answer (2026-12-10 (on request): webtool contact edits reach
// Eclipse now that the HubSpot webhooks go off; E Contacts -> HS copies
// Eclipse phones back into HubSpot, so an edit that never reached Eclipse
// would be undone). The rep already has the answer.
// Only a contact that is already in Eclipse (e_contact_id) is updated, and
// only with the parts this edit changed (HubSpot OK?'s sent property names),
// as HubSpot now holds them: firstName, lastName, title, emails (email plus
// hs_additional_emails), phones (all_phones with labels, else phone).
// Body: n8n-flows/new-customer-contact/contact-lib.js eclipseUpdateBody().
// @lib errText eclipseUpdateBody
const ok = $('HubSpot OK?').first().json;
const id = String(ok.contact || '');
const changed = Object.keys(ok.sent || {});
const r = $input.first().json || {};
if (r.error || !r.id) return { "go": false, "fail": true, "id": id, "owner_id": '', "error": 'The HubSpot contact could not be read after the edit, so Eclipse was not updated: ' + errText(r) };
const p = r.properties || {};
const eId = String(p.e_contact_id || '').trim();
if (!/^\\d+$/.test(eId)) return { "go": false, "fail": false, "id": id, "why": 'not in Eclipse (no e_contact_id)' };
const body = eclipseUpdateBody(p, changed);
if (!Object.keys(body).length) return { "go": false, "fail": false, "id": id, "why": 'nothing Eclipse holds changed' };
return { "go": true, "id": id, "e_contact_id": eId, "owner_id": p.hubspot_owner_id || '', "changed": changed, "body": body };
`;

const UPDATE_ECLIPSE_ERROR = `// The HubSpot read or the Eclipse update failed after the answer: a HubSpot
// task on the contact (like HS Contact -> E), then Stop and Error.
// @lib errText eclipseErrorTask
const pl = $('Eclipse plan').first().json;
if (pl.fail) return eclipseErrorTask({ contactId: pl.id, ownerId: pl.owner_id, what: 'update', action: 'updating this contact in Eclipse', error: pl.error });
const u = $('Eclipse: update contact').first().json || {};
return eclipseErrorTask({ contactId: pl.id, ownerId: pl.owner_id, what: 'update',
  action: 'updating this contact in Eclipse (Eclipse contact ' + pl.e_contact_id + ': ' + pl.changed.join(', ') + ')', error: errText(u) });
`;

// contact-update's Check, Decide and Phones (2026-12-10 (on request)): they
// kept their own copies of the phone helpers (no x, ext and # rule for the
// multiplication signs, Check's repeats by digits only), so Phones wrote
// all_phones with an older splitExt than Eclipse plan. They now take them from
// contact-lib.js (lib/phones.js) through "// @lib" lines. Text otherwise as in
// draft da88b543-29da-452f-b11e-be294977a2e5.
const UPDATE_CHECK = `// Contact update (2026-12-08): POST { contact_id, fields: { firstname?, lastname?, title?, email?, phone?, phones? } }.
// Only the fields sent change; an empty string clears that property.
// One session check (2026-12-10, on request: speed audit #10): the Webhook
// node's JWT auth has already checked the token's signature and expiry with
// the session secret, so this only reads its claims from jwtPayload (the
// pattern new-prospect uses). Read token, Has token? and Verify session are gone.
// Admin or exec in the token's roles claim (the 'roles' row of
// fairbank_sales_settings, added by session refresh) may edit
// any contact; everyone else only contacts they own (Postgres: allowed decides).
// Phone helpers (2026-12-10 (on request)): one copy from n8n-flows/lib/phones.js
// via contact-lib.js, so Check, Decide, Phones and Eclipse plan share the same
// splitExt (x, ext, #, and the multiplication signs) and phoneKey.
// @lib clean readPhones
const HUB_ID = '43793456';
const item = $input.first().json || {};
const deny = (status, msg) => ({ "ok": false, "statusCode": status, "body": { "error": msg } });
const c = item.jwtPayload || {};
if (String(c.hub_id || '') !== HUB_ID || c.iss !== 'fairbank-sales') return deny(401, 'Session is not valid. Sign in again.');
const me = String(c.e_user_id || '').trim().toUpperCase();
const roles = Array.isArray(c.roles) ? c.roles : [];
const everyone = roles.includes('admin') || roles.includes('exec');
let b = item.body || {};
if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } }
const contact = clean(b.contact_id, 30);
if (!/^\\d{1,20}$/.test(contact)) return deny(400, 'Bad contact_id');
const inF = (b.fields && typeof b.fields === 'object') ? b.fields : {};
// Phones (2026-12-09, on request: labels in the contact forms): phones is
// [{ number, label }], primary first (max 10, labels cleaned as all_phones
// needs: no ( ) ; or line breaks, 40 characters). An older page sends phone only.
// readPhones drops repeats by phoneKey (2026-12-10 (on request)): the same
// number written with or without +1 is one phone, a different extension is not.
const MAX = { firstname: 100, lastname: 100, title: 150, email: 200, phone: 40 };
const f = {};
for (const k of Object.keys(MAX)) {
  if (Object.prototype.hasOwnProperty.call(inF, k)) f[k] = clean(inF[k], MAX[k]);
}
if (f.email != null) f.email = f.email.toLowerCase();
// The whole phone list replaces all_phones; phone follows its first number.
if (Array.isArray(inF.phones)) { f.phones = readPhones(inF.phones); f.phone = f.phones.length ? f.phones[0].number : ''; }
if (!Object.keys(f).length) return deny(400, 'Nothing to change.');
if (f.email && !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(f.email)) return deny(400, 'That email does not look right.');
if (f.phone && f.phone.replace(/\\D/g, '').length < 7) return deny(400, 'That phone does not look right.');
if (f.phones && f.phones.some((p) => p.number.replace(/\\D/g, '').length < 7)) return deny(400, 'That phone does not look right.');
if (!everyone && !me) return deny(403, 'Your session has no Eclipse user id.');
return { "ok": true, "contact": contact, "fields": f, "params": [contact, me, everyone ? '1' : '0', f.email || ''] };
`;

const UPDATE_DECIDE = `// Refusals, the duplicate email check, then the HubSpot properties to change.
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
// Phone helpers (2026-12-10 (on request)): one copy from n8n-flows/lib/phones.js
// via contact-lib.js, so Check, Decide, Phones and Eclipse plan share the same
// splitExt (x, ext, #, and the multiplication signs) and phoneKey.
// @lib phoneE164
const MAP = { firstname: 'firstname', lastname: 'lastname', title: 'jobtitle', email: 'email', phone: 'phone' };
const props = {};
for (const k of Object.keys(f)) if (MAP[k]) props[MAP[k]] = k === 'phone' && f[k] ? phoneE164(f[k]) : f[k];
return { "ok": true, "contact": c.contact, "props": props };
`;

const UPDATE_PHONES = `// Phones (2026-12-09, on request: contacts got the customers' all_phones).
// The panel edits the first phone only, so the change goes into all_phones
// as its first line (that line's label kept), the other lines stay, and
// phone is the first number again (E.164). A cleared phone drops the first
// line, so the next one becomes phone. A first line labelled Cell also sets
// mobilephone. A contact with no all_phones yet starts from phone and
// mobilephone (Cell). If HubSpot could not be read, only phone changes, as
// before.
const d = $('Decide').first().json;
if (!Object.prototype.hasOwnProperty.call(d.props, 'phone')) return d;
const r = $input.first().json || {};
const cf = $('Check').first().json.fields;
const typed = String(cf.phone || '').trim();
const readOk = !(r.error || !r.id);
const p = readOk ? (r.properties || {}) : {};
// Phone helpers (2026-12-10 (on request)): one copy from n8n-flows/lib/phones.js
// via contact-lib.js, so Check, Decide, Phones and Eclipse plan share the same
// splitExt (x, ext, #, and the multiplication signs) and phoneKey.
// @lib phoneE164 phoneDisplay phoneKey cleanLabel parseAllPhones
// all_phones (2026-12-09, on request: contacts got the customers' property):
// one per line, "<number> (<label>)", primary first, numbers as ProfitPad CRM
// shows them ("+1 316-213-1089 ext9"), as customer-update's phoneDisplay().
// The form sent the whole list (2026-12-09, labels in the contact forms):
// it replaces all_phones; a Cell line sets mobilephone, and a mobilephone
// that is no longer listed is cleared.
if (Array.isArray(cf.phones)) {
  const props = Object.assign({}, d.props);
  const list = cf.phones.map((x) => ({ number: phoneDisplay(x.number), label: x.label || '' }));
  props.all_phones = list.map((x) => x.number + (x.label ? ' (' + x.label + ')' : '')).join('\\n');
  props.phone = list.length ? phoneE164(list[0].number) : '';
  const cell = list.find((x) => /^(cell|mobile)$/i.test(x.label));
  if (cell) props.mobilephone = phoneE164(cell.number);
  else if (readOk && String(p.mobilephone || '').trim() && !list.some((x) => phoneKey(x.number) === phoneKey(p.mobilephone))) props.mobilephone = '';
  return { "ok": true, "contact": d.contact, "props": props };
}
if (!readOk) return d;
let lines = parseAllPhones(p.all_phones);
if (!lines.length) {
  if (String(p.phone || '').trim()) lines.push({ number: phoneDisplay(p.phone), label: '' });
  if (String(p.mobilephone || '').trim() && phoneKey(p.mobilephone) !== (lines[0] && phoneKey(lines[0].number))) lines.push({ number: phoneDisplay(p.mobilephone), label: 'Cell' });
}
const props = Object.assign({}, d.props);
if (typed) {
  const n = phoneDisplay(typed);
  const first = { number: n, label: lines.length ? lines[0].label : '' };
  lines = [first].concat(lines.slice(1).filter((x) => phoneKey(x.number) !== phoneKey(n)));
  if (/^(cell|mobile)$/i.test(first.label)) props.mobilephone = phoneE164(n);
} else {
  lines = lines.slice(1);
}
props.all_phones = lines.map((x) => x.number + (x.label ? ' (' + x.label + ')' : '')).join('\\n');
props.phone = lines.length ? phoneE164(lines[0].number) : '';
return { "ok": true, "contact": d.contact, "props": props };
`;

const contactUpdate = {
  workflowId: 'MemHa2wVF86sV1W3',
  versionName: 'Eclipse contact update after the answer',
  operations: [
    respondSaved([3520, -400]),
    { type: 'removeConnection', source: 'Shape', target: 'Respond' },
    { type: 'addConnection', source: 'Shape', target: 'Respond (saved)' },
    { type: 'addNode', node: { name: 'HubSpot: read for Eclipse', type: 'CUSTOM.hubspotApi', typeVersion: 1, position: [3740, -400], credentials: HS,
      parameters: { resource: 'objects', objectType: '0-1', operation: 'get', objectId: "={{ $('HubSpot OK?').first().json.contact }}",
        properties: ['firstname', 'lastname', 'jobtitle', 'email', 'hs_additional_emails', 'phone', 'mobilephone', 'all_phones', 'e_contact_id', 'hubspot_owner_id'] } } },
    { type: 'setNodeSettings', nodeName: 'HubSpot: read for Eclipse', settings: { onError: 'continueRegularOutput', alwaysOutputData: true, retryOnFail: true, maxTries: 3, waitBetweenTries: 1000 } },
    { type: 'addNode', node: { name: 'Eclipse plan', type: 'n8n-nodes-base.code', typeVersion: 2, position: [3960, -400],
      parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: UPDATE_ECLIPSE_PLAN } } },
    { type: 'addNode', node: { name: 'Update Eclipse?', type: 'n8n-nodes-base.if', typeVersion: 2, position: [4180, -400],
      parameters: ifTrue('d4b2e1f0-0000-4000-8000-000000000011', '={{ $json.go }}') } },
    { type: 'addNode', node: { name: 'Eclipse: update contact', type: 'CUSTOM.eclipseApi', typeVersion: 1, position: [4400, -500], credentials: EC,
      parameters: { resource: 'contact', operation: 'update', contactId: '={{ $json.e_contact_id }}', inputMode: 'json', updateCustomJson: '={{ JSON.stringify($json.body) }}' } } },
    { type: 'setNodeSettings', nodeName: 'Eclipse: update contact', settings: { onError: 'continueRegularOutput', alwaysOutputData: true } },
    { type: 'addNode', node: { name: 'Eclipse updated?', type: 'n8n-nodes-base.if', typeVersion: 2, position: [4620, -500],
      parameters: ifTrue('d4b2e1f0-0000-4000-8000-000000000012', '={{ !$json.error }}') } },
    { type: 'addNode', node: { name: 'Read failed?', type: 'n8n-nodes-base.if', typeVersion: 2, position: [4400, -300],
      parameters: ifTrue('d4b2e1f0-0000-4000-8000-000000000013', '={{ $json.fail }}') } },
    { type: 'addNode', node: { name: 'Eclipse error', type: 'n8n-nodes-base.code', typeVersion: 2, position: [4840, -400],
      parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: UPDATE_ECLIPSE_ERROR } } },
    { type: 'addConnection', source: 'Respond (saved)', target: 'HubSpot: read for Eclipse' },
    { type: 'addConnection', source: 'HubSpot: read for Eclipse', target: 'Eclipse plan' },
    { type: 'addConnection', source: 'Eclipse plan', target: 'Update Eclipse?' },
    { type: 'addConnection', source: 'Update Eclipse?', sourceIndex: 0, target: 'Eclipse: update contact' },
    { type: 'addConnection', source: 'Update Eclipse?', sourceIndex: 1, target: 'Read failed?' },
    { type: 'addConnection', source: 'Eclipse: update contact', target: 'Eclipse updated?' },
    { type: 'addConnection', source: 'Eclipse updated?', sourceIndex: 1, target: 'Eclipse error' },
    { type: 'addConnection', source: 'Read failed?', sourceIndex: 0, target: 'Eclipse error' },
    ...errorNodes(5060, -400),
  ],
};

// contact-create's duplicate token check removed (2026-12-10 (on request):
// speed audit #10). Apply together with contact-create-eclipse.ops.json,
// whose Check now reads the claims itself.
const contactCreateSession = {
  workflowId: 'BPW30TOUEWBgC4de',
  versionName: 'One session check (jwtPayload, shared lib/session.js)',
  operations: [
    { type: 'removeNode', nodeName: 'Read token' },
    { type: 'removeNode', nodeName: 'Has token?' },
    { type: 'removeNode', nodeName: 'Verify session' },
    { type: 'addConnection', source: 'Webhook', target: 'Check' },
    { type: 'setNodeParameter', nodeName: 'Check', path: '/jsCode', value: CREATE_CHECK },
    { type: 'setNodePosition', nodeName: 'Check', position: [220, 0] },
    { type: 'setNodeParameter', nodeName: 'Postgres: log activity', path: '/options/queryReplacement',
      value: "={{ ['contact_created', $('Check').first().json.params[1], $('Check').first().json.params[1], ($('Check').first().json.login_email || ''), String($('HubSpot OK?').first().json.id || ''), '', String($('HubSpot OK?').first().json.id || ''), JSON.stringify({ company_id: $('Check').first().json.company })] }}" },
  ],
};

// contact-update's shared phone helpers (2026-12-10 (on request)). Apply on top
// of contact-update-eclipse.ops.json (Eclipse plan is in both; this one also
// carries eclipseUpdateBody's phone-first rule).
const contactUpdateSharedPhones = {
  workflowId: 'MemHa2wVF86sV1W3',
  versionName: 'Check, Decide, Phones use the shared phone helpers',
  operations: [
    { type: 'setNodeParameter', nodeName: 'Check', path: '/jsCode', value: UPDATE_CHECK },
    { type: 'setNodeParameter', nodeName: 'Decide', path: '/jsCode', value: UPDATE_DECIDE },
    { type: 'setNodeParameter', nodeName: 'Phones', path: '/jsCode', value: UPDATE_PHONES },
    { type: 'setNodeParameter', nodeName: 'Eclipse plan', path: '/jsCode', value: UPDATE_ECLIPSE_PLAN },
  ],
};

module.exports = { contactCreate, contactUpdate, contactCreateSession, contactUpdateSharedPhones };
