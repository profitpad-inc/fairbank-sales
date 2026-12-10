import { workflow, node, trigger, ifElse, switchCase, expr } from '@n8n/workflow-sdk';

// e-order-placement: new customer contact (2026-12-09, on request: "when creating
// a New customer (this applies to the new prospect page as well), the contact
// section should have firstname, lastname, title, emails, phones ... as long as
// one of those contact fields is populated, you'll create a new contact in
// HubSpot and in eclipse, and they should be associated in both", plus "a lookup
// for existing contacts").
//
// Sub-workflow, one run per contact, called by new-customer (yDXVfQuRrVBdUjmB)
// and new-prospect (3rOUAOXEZ4Ci81tG) through "Run contacts" (Execute Workflow,
// once per item). Input item:
//   { contact: { hs_id } | { firstname, lastname, title, emails[], phones[{number, description}] },
//     company_hs_id, e_customer_id ('' = prospect: HubSpot only), owner_id,
//     e_user_id, login_e_user_id, login_email }
// Output: one item { hs_id, e_contact_id, name, created, linked, warning }.
//
//   picked (hs_id)  → read it; nothing written to it but e_contact_id.
//   has an email    → upsert by email (the rep's values overwrite; blank
//                     fields are not sent; owner only when it is new).
//   no email        → create.
// Then: associate to the company (type 279), warehouse rows, activity log, and
// for a customer: link its Eclipse contact to the customer (entities), or
// create one and write e_contact_id / e_customer_ids back to HubSpot.
// Eclipse contact shape (id, entities[].entityId = e_customer_id) as the live
// "HS Contact → E" (I9jWXLGFRcSuTA7W) and "E Contacts → HS" (zzGNy7S3BG6oYV8K)
// flows read it.

const PG = { postgres: { id: 'wiJjdZBJJ71KnbxL', name: 'fairbank warehouse' } };
const HS = { hubspotApi: { id: 'sVf2mkwjVlflhBbV', name: 'Fairbank Webtool' } };
const EC = { eclipseApi: { id: 'PVIgwtzRL74PSVft', name: 'eclipse' } };
const PROPS = ['firstname', 'lastname', 'jobtitle', 'email', 'hs_additional_emails', 'phone', 'mobilephone', 'all_phones', 'e_contact_id', 'e_customer_ids', 'hubspot_owner_id'];

const cond = (id, left) => ({ conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: [{ id, leftValue: expr(left), rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} });
const modeRule = (key, id) => ({ outputKey: key, renameOutput: true, conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' }, conditions: [{ id, leftValue: expr('{{ $json.mode }}'), rightValue: key, operator: { type: 'string', operation: 'equals' } }], combinator: 'and' } });

const start = trigger({ type: 'n8n-nodes-base.executeWorkflowTrigger', version: 1.1, config: { name: 'Start', position: [0, 0], parameters: { inputSource: 'passthrough' } } });

const plan = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Plan', position: [220, 0],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// One contact from the New customer / New prospect form.
const j = $input.first().json || {};
const c = j.contact || {};
const s = (v, max) => String(v == null ? '' : v).replace(/[\\u0000-\\u001f]/g, ' ').replace(/\\s+/g, ' ').trim().slice(0, max || 200);
const digits = (v) => /^\\d{1,20}$/.test(s(v, 30)) ? s(v, 30) : '';
const company = digits(j.company_hs_id);
const eCustomerId = digits(j.e_customer_id);
const ownerId = digits(j.owner_id);
const picked = digits(c.hs_id);
const emails = [...new Set((Array.isArray(c.emails) ? c.emails : []).map((e) => s(e, 200).toLowerCase())
  .filter((e) => /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(e)))].slice(0, 10);
const phones = (Array.isArray(c.phones) ? c.phones : []).map((p) => ({ number: s(p && p.number, 64), description: s(p && p.description, 40) }))
  .filter((p) => p.number.replace(/\\D/g, '').length >= 7).slice(0, 10);
const f = { firstname: s(c.firstname, 100), lastname: s(c.lastname, 100), title: s(c.title, 150), emails, phones };
const base = { company, eCustomerId, ownerId, e_user_id: s(j.e_user_id, 20).toUpperCase(),
  login_e_user_id: s(j.login_e_user_id, 20).toUpperCase(), login_email: s(j.login_email, 200).toLowerCase() };
if (picked) return { ...base, mode: 'picked', picked, f, props: {}, name: '' };
if (!f.firstname && !f.lastname && !f.title && !emails.length && !phones.length) return { ...base, mode: 'skip' };

// HubSpot wants E.164 phones ("+16132220328", " ext9" kept; contact update
// flow, execution 454076, refused the display format).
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
// all_phones (2026-12-09, on request: contacts got the customers' property):
// one per line, "<number> (<label>)", primary first, numbers as ProfitPad CRM
// shows them ("+1 316-213-1089 ext9"); same as customer-update's
// phoneDisplay(). phone stays the first number (E.164).
const phoneDisplay = (raw) => {
  const { main, ext } = splitExt(raw);
  const d = main.replace(/\\D/g, '');
  let out;
  if (d.length === 10 && !main.startsWith('+')) out = '+1 ' + d.slice(0, 3) + '-' + d.slice(3, 6) + '-' + d.slice(6);
  else if (d.length === 11 && d[0] === '1' && (!main.startsWith('+') || !/[\\s-]/.test(main))) out = '+1 ' + d.slice(1, 4) + '-' + d.slice(4, 7) + '-' + d.slice(7);
  else if (main.startsWith('+')) out = main.replace(/\\s+/g, ' ');
  else out = main;
  return out + (ext ? ' ext' + ext : '');
};
const phoneLabel = (raw) => String(raw || '').replace(/[()\\r\\n;]/g, ' ').replace(/\\s+/g, ' ').trim().slice(0, 40);
const props = {};
if (f.firstname) props.firstname = f.firstname;
if (f.lastname) props.lastname = f.lastname;
if (f.title) props.jobtitle = f.title;
if (emails.length) props.email = emails[0];
if (emails.length > 1) props.hs_additional_emails = emails.slice(1).join(';');
if (phones.length) props.phone = phoneE164(phones[0].number);
if (phones.length) props.all_phones = phones.map((x) => phoneDisplay(x.number) + (phoneLabel(x.description) ? ' (' + phoneLabel(x.description) + ')' : '')).join('\\n');
// A phone labelled Cell also goes to mobilephone (the first one).
const cell = phones.find((p) => /^(cell|mobile)$/i.test(p.description));
if (cell) props.mobilephone = phoneE164(cell.number);

// Eclipse needs a name: with none, the part of the email before the @, else
// the first phone (2026-12-09, on request).
const fallback = emails.length ? emails[0].split('@')[0] : phones.length ? phones[0].number : 'Contact';
const eFirst = f.firstname || (f.lastname ? '' : fallback);
const name = [f.firstname, f.lastname].filter(Boolean).join(' ') || emails[0] || (phones[0] && phones[0].number) || '';
const search = [f.firstname, f.lastname, f.title].concat(emails, phones.map((p) => p.number)).filter(Boolean).join(' ').toLowerCase() +
  ' ' + phones.map((p) => p.number.replace(/\\D/g, '')).join(' ');
return { ...base, mode: emails.length ? 'email' : 'plain', f, props, eFirst, eLast: f.lastname, name, search };
` } } });

const kind = switchCase({ version: 3.2, config: { name: 'Kind?', position: [440, 0],
  parameters: { rules: { values: [modeRule('picked', 'k-picked'), modeRule('email', 'k-email'), modeRule('plain', 'k-plain')] }, options: {} } } });

const readPicked = node({ type: 'CUSTOM.hubspotApi', version: 1, config: { name: 'HubSpot: read contact', position: [660, -200], credentials: HS,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { resource: 'objects', objectType: '0-1', operation: 'get', objectId: expr('{{ $json.picked }}'), properties: PROPS,
    additionalOptions: { errorWhenNotFound: false } } } });

const findEmail = node({ type: 'CUSTOM.hubspotApi', version: 1, config: { name: 'HubSpot: find by email', position: [660, 0], credentials: HS,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { resource: 'objects', objectType: '0-1', operation: 'get', objectId: expr('{{ $json.props.email }}'), properties: PROPS,
    additionalOptions: { idProperty: 'email', errorWhenNotFound: false } } } });

const upsertBody = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Upsert body', position: [880, 0],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// The rep's values overwrite the existing contact's (2026-12-09, on request);
// blank form fields are not sent. Its other additional emails are kept. Owner
// only for a new contact.
const p = $('Plan').first().json;
const r = $input.first().json || {};
const found = !r.error && r.objectFound !== false && !!r.id;
const props = Object.assign({}, p.props);
if (found) {
  const had = String((r.properties || {}).hs_additional_emails || '').split(';').map((e) => e.trim().toLowerCase()).filter(Boolean);
  const add = [...new Set(had.concat(String(props.hs_additional_emails || '').split(';').filter(Boolean)))].filter((e) => e !== props.email);
  if (add.length) props.hs_additional_emails = add.join(';');
} else if (p.ownerId) props.hubspot_owner_id = p.ownerId;
return { email: props.email, props, found, existing: found ? (r.properties || {}) : {} };
` } } });

const upsert = node({ type: 'CUSTOM.hubspotApi', version: 1, config: { name: 'HubSpot: upsert contact', position: [1100, 0], credentials: HS,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { resource: 'objects', objectType: '0-1', operation: 'upsert', objectId: expr('{{ $json.email }}'), upsertIdProperty: 'email',
    upsertInputMode: 'json', upsertJson: expr('{{ $json.props }}') } } });

const createPlain = node({ type: 'CUSTOM.hubspotApi', version: 1, config: { name: 'HubSpot: create contact', position: [660, 200], credentials: HS,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { resource: 'objects', objectType: '0-1', operation: 'create', createInputMode: 'json',
    createJson: expr('{{ Object.assign({}, $json.props, $json.ownerId ? { hubspot_owner_id: $json.ownerId } : {}) }}') } } });

const contact = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Contact', position: [1320, 0],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// Whichever HubSpot branch ran: the contact id, its Eclipse id, new or not.
const p = $('Plan').first().json;
const ex = (n) => ($(n).isExecuted ? ($(n).first().json || {}) : null);
const msg = (r) => String((r && r.error && (r.error.message || r.error.description || r.error)) || (r && r.message) || 'no answer').slice(0, 300);
let id = '', existing = {}, created = false, err = '';
if (p.mode === 'picked') {
  const r = ex('HubSpot: read contact') || {};
  if (r.error || r.objectFound === false || !r.id) err = 'HubSpot contact ' + p.picked + ' could not be read: ' + msg(r);
  else { id = String(r.id); existing = r.properties || {}; }
} else if (p.mode === 'email') {
  const b = ex('Upsert body') || {};
  const r = ex('HubSpot: upsert contact') || {};
  if (r.error || !r.id) err = 'HubSpot did not save contact ' + p.name + ': ' + msg(r);
  else { id = String(r.id); existing = b.existing || {}; created = !b.found; }
} else {
  const r = ex('HubSpot: create contact') || {};
  if (r.error || !r.id) err = 'HubSpot did not create contact ' + p.name + ': ' + msg(r);
  else { id = String(r.id); created = true; }
}
const name = p.mode === 'picked' ? ([existing.firstname, existing.lastname].filter(Boolean).join(' ') || existing.email || id) : p.name;
const eId = /^\\d+$/.test(String(existing.e_contact_id || '').trim()) ? String(existing.e_contact_id).trim() : '';
const emails = p.mode === 'picked' ? [] : p.f.emails;
const phones = p.mode === 'picked' ? [] : p.f.phones.map((x) => x.number);
// all_phones lines back to { number, description } ("<number> (<label>)").
const parseAll = (t) => String(t || '').split(/\\r?\\n|;/).map((l) => l.trim()).filter(Boolean)
  .map((l) => { const m = l.match(/^(.*?)\\s*\\(([^()]*)\\)\\s*$/); return m ? { number: m[1].trim(), description: m[2].trim() } : { number: l, description: '' }; });
// The Eclipse contact to create when it has none: the form's values, else
// (a picked or existing contact) what HubSpot holds.
const eEmails = p.mode === 'picked'
  ? [existing.email].concat(String(existing.hs_additional_emails || '').split(';')).map((e) => String(e || '').trim().toLowerCase()).filter(Boolean)
  : emails;
// Phones with their labels as the Eclipse phone description; a picked
// contact's from all_phones, else its phone and mobilephone.
const ePhones = p.mode !== 'picked' ? p.f.phones.map((x) => ({ number: x.number, description: x.description || '' }))
  : existing.all_phones ? parseAll(existing.all_phones)
  : [existing.phone, existing.mobilephone].map((x) => String(x || '').trim()).filter(Boolean).map((number) => ({ number, description: '' }));
const fallback = eEmails.length ? eEmails[0].split('@')[0] : ePhones.length ? ePhones[0].number : 'Contact';
const first = (p.f.firstname || existing.firstname || '').trim();
const last = (p.f.lastname || existing.lastname || '').trim();
const eBody = { firstName: first || (last ? '' : fallback), lastName: last, useEntityAddress: true,
  entities: p.eCustomerId ? [{ entityId: Number(p.eCustomerId) }] : [] };
const title = p.f.title || existing.jobtitle || '';
if (title) eBody.title = title;
if (eEmails.length) eBody.emails = [...new Set(eEmails)].map((address) => ({ address }));
const seenPh = {};
const ePh = ePhones.filter((x) => { const k = x.number.replace(/\\D/g, ''); if (!k || seenPh[k]) return false; seenPh[k] = 1; return true; })
  .map((x) => (x.description ? { number: x.number, description: x.description } : { number: x.number }));
if (ePh.length) eBody.phones = ePh;
return { ok: !!id, id, eId, created, err, name, eBody,
  assoc: { inputs: [{ from: { id }, to: { id: p.company || '0' }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 279 }] }] },
  params: [id, p.mode === 'picked' ? '' : p.f.firstname, p.mode === 'picked' ? '' : p.f.lastname, p.mode === 'picked' ? '' : p.f.title,
    JSON.stringify(emails), JSON.stringify(phones), created ? p.ownerId : '', p.company, p.search || '', p.mode, p.mode === 'picked' ? '' : (p.props.all_phones || '')] };
` } } });

const saved = ifElse({ version: 2, config: { name: 'Saved?', position: [1540, 0], parameters: cond('s-ok', '{{ $json.ok }}') } });

const associate = node({ type: 'CUSTOM.hubspotApi', version: 1, config: { name: 'HubSpot: associate', position: [1760, -100], credentials: HS,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { resource: 'associations', operation: 'assocBatchCreateLabeled', fromObjectType: '0-1', toObjectType: '0-2',
    assocBatchCreateLabeledBody: expr("{{ $('Contact').first().json.assoc }}") } } });

const save = node({ type: 'n8n-nodes-base.postgres', version: 2.6, config: { name: 'Postgres: save contact', position: [1980, -100], credentials: PG,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { operation: 'executeQuery', query: `-- new customer contact: the contact and its company link in the warehouse copy,
-- so the tool shows them before the next hs contacts sync (which rewrites them
-- from HubSpot). A picked contact only gets the company link.
-- $1 contact id, $2 firstname, $3 lastname, $4 title, $5 emails JSON, $6 phones JSON,
-- $7 owner id (new contacts), $8 company id, $9 search text, $10 mode, $11 all_phones (2026-12-09).
WITH p AS (SELECT $1::text AS id, NULLIF(btrim($2::text), '') AS firstname, NULLIF(btrim($3::text), '') AS lastname,
  NULLIF(btrim($4::text), '') AS title,
  ARRAY(SELECT json_array_elements_text(coalesce(NULLIF($5::text, ''), '[]')::json)) AS emails,
  ARRAY(SELECT json_array_elements_text(coalesce(NULLIF($6::text, ''), '[]')::json)) AS phones,
  NULLIF(btrim($7::text), '') AS owner_id, NULLIF(btrim($8::text), '') AS company, coalesce($9::text, '') AS search, $10::text AS mode, NULLIF(btrim(coalesce($11::text, '')), '') AS all_phones),
k AS (
  INSERT INTO hs_contacts (hs_id, firstname, lastname, title, emails, phones, all_phones, owner_id, email_count, hs_modified_at, search, archived, last_seen_at)
  SELECT id, firstname, lastname, title, emails, phones, all_phones, owner_id, 0, now(), search, false, now() FROM p WHERE mode <> 'picked'
  ON CONFLICT (hs_id) DO UPDATE SET
    firstname = coalesce(EXCLUDED.firstname, hs_contacts.firstname),
    lastname = coalesce(EXCLUDED.lastname, hs_contacts.lastname),
    title = coalesce(EXCLUDED.title, hs_contacts.title),
    emails = ARRAY(SELECT DISTINCT unnest(hs_contacts.emails || EXCLUDED.emails)),
    phones = ARRAY(SELECT DISTINCT unnest(hs_contacts.phones || EXCLUDED.phones)),
    all_phones = coalesce(EXCLUDED.all_phones, hs_contacts.all_phones),
    search = btrim(hs_contacts.search || ' ' || EXCLUDED.search),
    hs_modified_at = now(), last_seen_at = now()
  RETURNING 1
),
cc AS (
  INSERT INTO hs_contact_companies (contact_id, company_id) SELECT id, company FROM p WHERE company IS NOT NULL
  ON CONFLICT DO NOTHING RETURNING 1
)
SELECT (SELECT count(*) FROM k) + (SELECT count(*) FROM cc) AS written;
`, options: { queryReplacement: expr("{{ $('Contact').first().json.params }}") } } } });

const logActivity = node({ type: 'n8n-nodes-base.postgres', version: 2.6, config: { name: 'Postgres: log activity', position: [2200, -100], credentials: PG,
  onError: 'continueRegularOutput', alwaysOutputData: true, notes: 'One fairbank_sales_activity row (contact_created) for a new HubSpot contact; none for an existing one. Continues on error.',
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
`, options: { queryReplacement: expr("{{ ['contact_created', $('Plan').first().json.e_user_id, $('Plan').first().json.login_e_user_id, $('Plan').first().json.login_email, $('Contact').first().json.created ? $('Contact').first().json.id : '', $('Plan').first().json.eCustomerId, $('Contact').first().json.id, JSON.stringify({ company_id: $('Plan').first().json.company, from: $('Plan').first().json.eCustomerId ? 'new-customer' : 'new-prospect' })] }}") } } } });

const isCustomer = ifElse({ version: 2, config: { name: 'Eclipse customer?', position: [2420, -100], parameters: cond('s-ec', "{{ !!$('Plan').first().json.eCustomerId }}") } });

const hasEId = ifElse({ version: 2, config: { name: 'Has Eclipse contact?', position: [2640, -200], parameters: cond('s-eid', "{{ !!$('Contact').first().json.eId }}") } });

const eGet = node({ type: 'CUSTOM.eclipseApi', version: 1, config: { name: 'Eclipse: get contact', position: [2860, -300], credentials: EC,
  onError: 'continueRegularOutput', alwaysOutputData: true, retryOnFail: true, maxTries: 3, waitBetweenTries: 500,
  parameters: { resource: 'contact', operation: 'get', contactId: expr("{{ $('Contact').first().json.eId }}") } } });

const eLinkPlan = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Plan Eclipse link', position: [3080, -300],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// The existing Eclipse contact keeps its customers and gets the new one
// (2026-12-09, on request: "If that existing HubSpot contact already has an
// [E] Contact ID ... link it"). Not updated when it could not be read, so its
// other customers are never dropped.
const env = $input.first().json || {};
const k = (Array.isArray(env.results) ? env.results[0] : env) || {};
const cust = $('Plan').first().json.eCustomerId;
if (env.error || !k.id) return { update: false, warning: 'Eclipse contact ' + $('Contact').first().json.eId + ' could not be read, so it was not linked to the customer.' };
const ids = (k.entities || []).map((e) => String(e && e.entityId)).filter((x) => /^\\d+$/.test(x));
if (ids.includes(cust)) return { update: false };
return { update: true, body: { entities: ids.concat([cust]).map((x) => ({ entityId: Number(x) })) } };
` } } });

const needsLink = ifElse({ version: 2, config: { name: 'Needs link?', position: [3300, -300], parameters: cond('s-nl', '{{ $json.update }}') } });

const eLink = node({ type: 'CUSTOM.eclipseApi', version: 1, config: { name: 'Eclipse: link contact', position: [3520, -400], credentials: EC,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { resource: 'contact', operation: 'update', contactId: expr("{{ $('Contact').first().json.eId }}"), inputMode: 'json',
    updateCustomJson: expr('{{ $json.body }}') } } });

const eCreate = node({ type: 'CUSTOM.eclipseApi', version: 1, config: { name: 'Eclipse: create contact', position: [2860, -100], credentials: EC,
  onError: 'continueRegularOutput', alwaysOutputData: true,
  parameters: { resource: 'contact', operation: 'create', inputMode: 'json',
    customJson: expr("{{ $('Contact').first().json.eBody }}") } } });

const eCreated = ifElse({ version: 2, config: { name: 'Eclipse created?', position: [3080, -100], parameters: cond('s-ecr', '{{ !$json.error && !!$json.id }}') } });

const hsSetE = node({ type: 'CUSTOM.hubspotApi', version: 1, config: { name: 'HubSpot: set Eclipse ids', position: [3300, -200], credentials: HS,
  onError: 'continueRegularOutput', alwaysOutputData: true, retryOnFail: true, maxTries: 3, waitBetweenTries: 1000,
  notes: 'Written right away so E Contacts → HS (every 4 minutes, upsert by e_contact_id) finds this contact instead of making a second one.',
  parameters: { resource: 'objects', objectType: '0-1', operation: 'update', objectId: expr("{{ $('Contact').first().json.id }}"), updateInputMode: 'json',
    updateJson: expr("{{ { e_contact_id: String($json.id), e_customer_ids: ($json.entities || []).map((e) => e.entityId).join(';') || $('Plan').first().json.eCustomerId } }}") } } });

const result = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Result', position: [3740, 0],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// { hs_id, e_contact_id, name, created, linked, warning } for the caller.
const p = $('Plan').first().json;
const k = $('Contact').first().json;
const ex = (n) => ($(n).isExecuted ? ($(n).first().json || {}) : null);
const msg = (r) => String((r && r.error && (r.error.message || r.error.description || r.error)) || (r && r.message) || '').slice(0, 300);
const warn = [];
let eId = k.eId || '';
const who = k.name ? 'Contact ' + k.name : 'A contact';
if (!k.ok) warn.push(k.err);
else {
  const a = ex('HubSpot: associate');
  if (!p.company) warn.push(who + ' was not linked to the company in HubSpot (no company id).');
  else if (a && a.error) warn.push(who + ' was not linked to the company in HubSpot: ' + msg(a));
  if (p.eCustomerId) {
    if (k.eId) {
      const l = ex('Plan Eclipse link');
      if (l && l.warning) warn.push(l.warning);
      const u = ex('Eclipse: link contact');
      if (u && u.error) warn.push(who + ' could not be linked to the customer in Eclipse: ' + msg(u));
    } else {
      const c = ex('Eclipse: create contact') || {};
      if (c.error || !c.id) warn.push(who + ' was not created in Eclipse: ' + (msg(c) || 'no contact id'));
      else {
        eId = String(c.id);
        const h = ex('HubSpot: set Eclipse ids');
        if (h && h.error) warn.push(who + ': the Eclipse contact id could not be saved in HubSpot: ' + msg(h));
      }
    }
  }
}
return { hs_id: k.id || '', e_contact_id: eId, name: k.name || '', created: !!k.created, linked: p.mode === 'picked', warning: warn.join(' ') };
` } } });

export default workflow('new-customer-contact', 'e-order-placement: new customer contact')
  .add(start).to(plan).to(kind
    .onCase(0, readPicked.to(contact))
    .onCase(1, findEmail.to(upsertBody).to(upsert).to(contact))
    .onCase(2, createPlain.to(contact)))
  .add(contact).to(saved
    .onTrue(associate.to(save).to(logActivity).to(isCustomer
      .onTrue(hasEId
        .onTrue(eGet.to(eLinkPlan).to(needsLink
          .onTrue(eLink.to(result))
          .onFalse(result)))
        .onFalse(eCreate.to(eCreated
          .onTrue(hsSetE.to(result))
          .onFalse(result))))
      .onFalse(result)))
    .onFalse(result));
