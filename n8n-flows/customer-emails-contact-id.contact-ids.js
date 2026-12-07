// Contacts on this customer (capped), and emails linked to it directly.
// With ?contact_id= (2026-12-07): that one contact only, no direct emails.

function assocTargets(items) {
  const out = [];
  let failed = false;
  for (const it of items) {
    const j = it.json || {};
    if (j.error) { failed = true; continue; }
    // HubSpot reports "no associations" as an error per id; that is just empty
    for (const er of (j.errors || [])) if (!/NO_ASSOCIATIONS/.test(String(er.subCategory || ''))) failed = true;
    const rows = Array.isArray(j.results) ? j.results : (j.to || j.from ? [j] : []);
    for (const r of rows) {
      for (const t of (r.to || [])) {
        const id = String(t.toObjectId != null ? t.toObjectId : (t.id != null ? t.id : '')).trim();
        if (id) out.push(id);
      }
    }
  }
  return { ids: [...new Set(out)], failed };
}

const v = $('Validate').first().json;
if (v.contactId) {
  return [{ json: {
    contactIds: [v.contactId], directEmailIds: [], capped: false, warnings: [],
    contactIdList: v.contactId, contactId: v.contactId,
  } }];
}
const MAX_CONTACTS = 500;
const c = assocTargets($('HubSpot: company contacts').all());
const e = assocTargets($('HubSpot: company emails').all());
const warnings = [];
if (c.failed) warnings.push('The contacts on this customer could not be read from HubSpot.');
if (e.failed) warnings.push('The emails linked to this customer could not be read from HubSpot.');
const capped = c.ids.length > MAX_CONTACTS;
if (capped) warnings.push('This customer has ' + c.ids.length + ' contacts; only the first ' + MAX_CONTACTS + ' were searched for emails.');
const contactIds = c.ids.slice(0, MAX_CONTACTS);
return [{ json: {
  contactIds, directEmailIds: e.ids, capped, warnings,
  // the HubSpot nodes below need a value; a made-up id answers "not found"
  contactIdList: contactIds.join(',') || '0',
} }];
