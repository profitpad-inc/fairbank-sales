// The JWT node checked the signature and expiry with the session secret.
// Who sees what (2026-12-07, on request: "build it for every rep, own only.
// for the admins (lon, darrin, etc.), they should be able to see everyone"):
//   ADMINS (Eclipse ids) and EXEC (login emails, same list as the
//   executive flow's Validate and EXEC_EMAILS in docs/order-placement/rail.js):
//   every contact, any owner filter. An admin may also ask as another rep
//   (e_user_id=, the page's "acting as").
//   Everyone else: only their own contacts (owner=mine as the token's rep),
//   whatever the request says.
//   ?hs_company_id= (a customer panel's Contacts tab) and ?customer_q= (the
//   customer picker) are open to anyone signed in.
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
const admin = cfg.ADMINS.includes(me);
const everyone = admin || (!!myEmail && EXEC.includes(myEmail));
const p = cfg.query || {};

// The customer picker.
if (p.customer_q != null && String(p.customer_q).trim() !== '') {
  const cq = String(p.customer_q).toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 100);
  return { "ok": true, "mode": "customers", "params": [cq] };
}

const company = String(p.hs_company_id || '').trim();
if (company && !/^\d{1,20}$/.test(company)) return deny(400, 'Bad hs_company_id');
const q = String(p.q || '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 100);
let owner = String(p.owner || '').toLowerCase() === 'mine' ? 'mine' : 'all';
let ownerId = String(p.owner_id || '').trim().toLowerCase();
if (ownerId && !/^(\d{1,15}|none)$/.test(ownerId)) return deny(400, 'Bad owner_id');
let eUserId = String(p.e_user_id || '').trim().toUpperCase();
if (eUserId && !/^[A-Z0-9._-]{1,30}$/.test(eUserId)) return deny(400, 'Bad e_user_id');
if (!company && !everyone) {
  // a rep: their own contacts only
  if (!me) return deny(403, 'Your session has no Eclipse user id, so your contacts cannot be found.');
  owner = 'mine'; ownerId = ''; eUserId = me;
} else if (!company && !admin && eUserId && eUserId !== me) {
  // only admins ask as another rep
  eUserId = me;
}
if (!company && owner === 'mine' && !ownerId && !eUserId) return deny(400, 'My contacts needs your Eclipse user id (e_user_id).');
const MATCH = ['all', 'matched', 'unmatched'];
const match = MATCH.includes(String(p.match)) ? String(p.match) : 'all';
const SORTS = ['firstname', 'lastname', 'title', 'customers', 'email_count'];
const sort = SORTS.includes(String(p.sort)) ? String(p.sort) : 'email_count';
const dirIn = String(p.dir || '').toLowerCase();
const dir = dirIn === 'asc' || dirIn === 'desc' ? dirIn : (sort === 'email_count' ? 'desc' : 'asc');
const off = Math.min(Math.max(parseInt(p.offset, 10) || 0, 0), 100000);
const lim = company ? 500 : Math.min(Math.max(parseInt(p.limit, 10) || 100, 1), 500);
return { "ok": true, "mode": "list", "params": [q, owner, ownerId, eUserId, match, sort, dir, String(off), String(lim), company] };
