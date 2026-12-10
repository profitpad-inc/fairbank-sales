// Shared contact logic (2026-12-10 (on request): "one source for contact
// creation"). One copy of the rules every webtool contact flow uses:
// cleaning names, emails and phones, the HubSpot properties, and the Eclipse
// contact body for create and update.
//
// Used by build.js, which copies the functions a Code node names on a
// "// @lib name1 name2 ..." line into that node's jsCode (n8n Code nodes cannot
// import, and a sub-workflow would add an execution hop to every request).
// Generated from here:
//   - new-customer-contact (XayIsurOy8gQfOBf): Plan, Contact
//   - contact-create (BPW30TOUEWBgC4de): Check, Decide, Eclipse plan, Eclipse error
//   - contact-update (MemHa2wVF86sV1W3): Check, Decide, Phones (2026-12-10 (on
//     request)), Eclipse plan, Eclipse error
// Plain function declarations only; each one may call the others, so build.js
// also copies what a named function needs (see DEPS below).
//
// Phone formats (unchanged from the live flows):
//   HubSpot phone / mobilephone: E.164, "+16132220328", " ext9" kept
//     (HubSpot refused the display format, contact update execution 454076).
//   HubSpot all_phones: one per line, "<number> (<label>)", primary first,
//     numbers as ProfitPad CRM shows them, "+1 316-213-1089 ext9".
//   Eclipse phones: { number: "316-213-1089 x9", description: <label> }, the
//     shape HS Contact -> E (I9jWXLGFRcSuTA7W, eclipse_body) and
//     customer-update's Eclipse body send.

function clean(x, max) {
  return String(x == null ? '' : x).replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || 200);
}

function digitsId(v) {
  const t = clean(v, 30);
  return /^\d{1,20}$/.test(t) ? t : '';
}

function isEmail(e) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || ''));
}

// Emails: lower case, valid only, no repeats, at most 10.
function readEmails(arr) {
  const out = [];
  for (const x of (Array.isArray(arr) ? arr : [])) {
    const e = clean(x, 200).toLowerCase();
    if (isEmail(e) && !out.includes(e)) out.push(e);
  }
  return out.slice(0, 10);
}

// The phone helpers (cleanLabel, splitExt, phoneE164, phoneDisplay, phoneKey,
// eclipseNumber, parseAllPhones, allPhonesText) live in ../lib/phones.js since
// 2026-12-10 (on request): one copy for every flow. Their text is unchanged, so
// build.js still copies them the same way.
const { cleanLabel, splitExt, phoneE164, phoneDisplay, phoneKey, eclipseNumber, parseAllPhones, allPhonesText } = require('../lib/phones.js');

// [{ number, label }] from a form, primary first, max 10, no repeats by
// phoneKey. Takes label or description (the New customer form sends
// description).
function readPhones(arr) {
  const out = [];
  const seen = {};
  for (const p of (Array.isArray(arr) ? arr : []).slice(0, 10)) {
    const number = clean(p && p.number, 40);
    const k = phoneKey(number);
    if (!number || seen[k]) continue;
    seen[k] = 1;
    out.push({ number, label: cleanLabel(p && (p.label != null ? p.label : p.description)) });
  }
  return out;
}

// HubSpot properties for a new contact (blank fields are not sent):
// f = { firstname, lastname, title, emails[], phones[{ number, label }] }.
// A phone labelled Cell or Mobile also goes to mobilephone (the first one).
function contactProps(f) {
  const props = {};
  const emails = f.emails || [];
  const phones = f.phones || [];
  if (f.firstname) props.firstname = f.firstname;
  if (f.lastname) props.lastname = f.lastname;
  if (f.title) props.jobtitle = f.title;
  if (emails.length) props.email = emails[0];
  if (emails.length > 1) props.hs_additional_emails = emails.slice(1).join(';');
  if (phones.length) props.phone = phoneE164(phones[0].number);
  if (phones.length) props.all_phones = allPhonesText(phones);
  const cell = phones.find((p) => /^(cell|mobile)$/i.test(p.label || ''));
  if (cell) props.mobilephone = phoneE164(cell.number);
  return props;
}

// Eclipse phones from [{ number, label }]: Eclipse's number format, the label
// as the description, no repeats.
function eclipsePhones(list) {
  const seen = {};
  const out = [];
  for (const x of (list || [])) {
    const number = eclipseNumber(phoneDisplay(x.number));
    const k = phoneKey(number);
    if (!k || seen[k]) continue;
    seen[k] = 1;
    out.push(x.label ? { number, description: x.label } : { number });
  }
  return out;
}

function eclipseEmails(list) {
  const out = [];
  for (const x of (list || [])) {
    const e = String(x || '').trim().toLowerCase();
    if (e && !out.includes(e)) out.push(e);
  }
  return out.map((address) => ({ address }));
}

// A HubSpot contact's phones as HS Contact -> E reads them: all_phones, else phone.
function hubspotPhones(p) {
  const lines = parseAllPhones(p.all_phones);
  if (!lines.length && String(p.phone || '').trim()) lines.push({ number: String(p.phone).trim(), label: '' });
  return lines;
}

function hubspotEmails(p) {
  return [p.email].concat(String(p.hs_additional_emails || '').split(';')).map((e) => String(e || '').trim().toLowerCase()).filter(Boolean);
}

// The Eclipse contact to create, linked to one customer and using its
// address (useEntityAddress). c = { firstname, lastname, title, emails[],
// phones[{ number, label }], eCustomerId }. Eclipse needs a name: with none,
// the part of the email before the @, else the first phone.
function eclipseCreateBody(c) {
  const emails = c.emails || [];
  const phones = c.phones || [];
  const first = String(c.firstname || '').trim();
  const last = String(c.lastname || '').trim();
  const fallback = emails.length ? emails[0].split('@')[0] : phones.length ? phones[0].number : 'Contact';
  const body = { firstName: first || (last ? '' : fallback), lastName: last, useEntityAddress: true,
    entities: c.eCustomerId ? [{ entityId: Number(c.eCustomerId) }] : [] };
  if (c.title) body.title = String(c.title).trim();
  const em = eclipseEmails(emails);
  if (em.length) body.emails = em;
  const ph = eclipsePhones(phones);
  if (ph.length) body.phones = ph;
  return body;
}

// The Eclipse contact update for one webtool edit: only the parts the edit
// changed, read from the HubSpot contact after the edit (p = its properties),
// in the field names HS Contact -> E's update body uses. changed = the
// HubSpot property names the edit wrote. Entities, address, salutation and
// website are never sent, so the contact's customer links stay as they are.
function eclipseUpdateBody(p, changed) {
  const has = (k) => (changed || []).includes(k);
  const s = (v) => String(v == null ? '' : v).trim();
  const body = {};
  if (has('firstname')) body.firstName = s(p.firstname);
  if (has('lastname')) body.lastName = s(p.lastname);
  if (has('jobtitle')) body.title = s(p.jobtitle);
  if (has('email') || has('hs_additional_emails')) body.emails = eclipseEmails(hubspotEmails(p));
  if (has('phone') || has('all_phones') || has('mobilephone')) {
    let list = hubspotPhones(p);
    // 2026-12-10 (on request): an edit that wrote phone but not all_phones
    // (the current phones read failed) leaves all_phones' old first line in
    // place, so phone goes first (its all_phones label kept when the same
    // number is listed) and its other copies are dropped by phoneKey.
    const ph = s(p.phone);
    if (has('phone') && !has('all_phones') && ph) {
      const k = phoneKey(ph);
      const same = list.find((x) => phoneKey(x.number) === k);
      list = [{ number: ph, label: same ? same.label : '' }].concat(list.filter((x) => phoneKey(x.number) !== k));
    }
    body.phones = eclipsePhones(list);
  }
  return body;
}

// A node's error as text (continueRegularOutput puts it in json.error, as a
// string or an object; Eclipse also answers { message: { errors: [...] } }).
function errText(r) {
  if (!r) return 'no answer';
  const e = r.error;
  const em = r.message && r.message.errors && r.message.errors[0] && r.message.errors[0].message;
  let t = em || (e && (e.message || e.description || e)) || r.message || '';
  if (t && typeof t === 'object') t = JSON.stringify(t);
  return String(t || 'no answer').replace(/\r?\n/g, ' ').slice(0, 600);
}

// A HubSpot task on the contact so a failed Eclipse step after the answer is
// visible, the way HS Contact -> E's task_error does it (subject
// "Eclipse Error - Contact.<what>", WAITING, HIGH, TODO, associated with type
// 204). o = { contactId, ownerId, what, action, error }.
function eclipseErrorTask(o) {
  const esc = (x) => String(x == null ? '' : x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const now = new Date();
  const task = {
    hs_timestamp: now.toISOString(),
    hs_task_reminders: String(now.getTime()),
    hs_task_status: 'WAITING',
    hs_task_priority: 'HIGH',
    hs_task_type: 'TODO',
    hs_task_subject: 'Eclipse Error - Contact.' + o.what,
    hs_task_body: 'There was an error ' + esc(o.action) + ' after a ProfitPad CRM save. The change is saved in HubSpot. Please see the error below and fix it by hand.' +
      '<br><b>Saved at:</b> ' + now.toISOString() + '<br><br><b>Full error message:</b><br>' + esc(o.error),
  };
  if (/^\d+$/.test(String(o.ownerId || ''))) task.hubspot_owner_id = String(o.ownerId);
  const assoc = [{ to: { id: String(o.contactId) }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 204 }] }];
  return { task, assoc, error_message: 'Eclipse ' + o.what + ' failed for HubSpot contact ' + o.contactId + ': ' + String(o.error || '').slice(0, 400) };
}

// What each function calls, so build.js copies them too.
const DEPS = {
  digitsId: ['clean'],
  readEmails: ['clean', 'isEmail'],
  phoneE164: ['splitExt'],
  phoneDisplay: ['splitExt'],
  phoneKey: ['splitExt'],
  readPhones: ['clean', 'cleanLabel', 'phoneKey'],
  parseAllPhones: ['cleanLabel'],
  allPhonesText: ['phoneDisplay'],
  contactProps: ['phoneE164', 'allPhonesText'],
  eclipsePhones: ['eclipseNumber', 'phoneDisplay', 'phoneKey'],
  hubspotPhones: ['parseAllPhones'],
  eclipseCreateBody: ['eclipseEmails', 'eclipsePhones'],
  eclipseUpdateBody: ['eclipseEmails', 'hubspotEmails', 'eclipsePhones', 'hubspotPhones', 'phoneKey'],
};

module.exports = { clean, digitsId, isEmail, readEmails, cleanLabel, splitExt, phoneE164, phoneDisplay, phoneKey, eclipseNumber,
  readPhones, parseAllPhones, allPhonesText, contactProps, eclipsePhones, eclipseEmails, hubspotPhones, hubspotEmails,
  eclipseCreateBody, eclipseUpdateBody, errText, eclipseErrorTask, DEPS };
