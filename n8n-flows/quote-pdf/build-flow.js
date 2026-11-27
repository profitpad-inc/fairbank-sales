// Builds n8n-flows/quote-pdf.json (POST e-order-placement/quote-pdf) with
// template.js pasted into its `Build HTML` Code node. Run from anywhere:
//   node n8n-flows/quote-pdf/build-flow.js
// The repo JSON is generated: edit this file or template.js, then rebuild.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const OUT = path.join(__dirname, '..', 'quote-pdf.json');
const TEMPLATE = fs.readFileSync(path.join(__dirname, 'template.js'), 'utf8')
  .replace(/\nif \(typeof module !== 'undefined'\)[^\n]*\n?/, '\n');

const HS = { hubspotApi: { id: 'sVf2mkwjVlflhBbV', name: 'Fairbank Webtool' } };
const ECL = { eclipseApi: { id: 'PVIgwtzRL74PSVft', name: 'Eclipse account' } };
const JWT = { jwtAuth: { id: '6sDOPAJdRYI8fpxX', name: 'Fairbank session (JWT)' } };
// stable ids, so a rebuild does not churn the file
const uid = (name) => {
  const h = crypto.createHash('sha1').update('quote-pdf:' + name).digest('hex');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-5' + h.slice(13, 16) + '-8' + h.slice(17, 20) + '-' + h.slice(20, 32);
};

const nodes = [];
const add = (name, type, typeVersion, parameters, extra = {}) => {
  nodes.push(Object.assign({ parameters, id: uid(name), name, type, typeVersion, position: [0, 0] }, extra));
};
const code = (name, jsCode) => add(name, 'n8n-nodes-base.code', 2, { mode: 'runOnceForAllItems', jsCode });
const okIf = (name) => add(name, 'n8n-nodes-base.if', 2, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' },
    conditions: [{ leftValue: '={{ $json.ok }}', rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }],
    combinator: 'and',
  },
  options: {},
});

// ---- nodes -----------------------------------------------------------------

add('Webhook', 'n8n-nodes-base.webhook', 2, {
  httpMethod: 'POST', path: 'e-order-placement/quote-pdf', responseMode: 'responseNode',
  options: { allowedOrigins: '*' }, authentication: 'jwtAuth',
}, { webhookId: uid('webhook-id'), credentials: JWT });

code('Validate', `// POST { e_sorder_id: "S2735070.0001" }. The signed-in rep (session JWT)
// is the "Printed By" on a new PDF.
const item = $input.first().json;
const b = item.body || {};
const jwt = item.jwtPayload || {};
const m = String(b.e_sorder_id || '').trim().toUpperCase().match(/^S?(\\d+)\\.(\\d{1,4})$/);
if (!m) return [{ json: { ok: false, statusCode: 400, body: { success: false, error: 'Missing or invalid e_sorder_id (expected S1234567.0001).', step: 'validate' } } }];
return [{ json: {
  ok: true,
  oid: 'S' + m[1],
  genId: String(Number(m[2])),
  e_sorder_id: 'S' + m[1] + '.' + m[2].padStart(4, '0'),
  user_id: String(jwt.e_user_id || '').trim().toUpperCase(),
  user_email: String(jwt.email || '').trim().toLowerCase(),
} }];`);
okIf('Valid?');

add('Eclipse: get order', 'CUSTOM.eclipseApi', 1, {
  resource: 'salesOrder', operation: 'get', salesOrderId: '={{ $json.oid }}',
}, { credentials: ECL, onError: 'continueRegularOutput', retryOnFail: true, maxTries: 2, waitBetweenTries: 1000 });

code('Pick generation', `// The generation's header and lines (lines with a quantity, as
// order-lookup counts them), plus the ids the next lookups need.
const v = $('Validate').first().json;
const env = $input.first().json || {};
const fail = (statusCode, error, step) => [{ json: { ok: false, statusCode, body: { success: false, error, step } } }];
// n8n's continue-on-fail error is an object: HubSpot's message is in
// description, its missing scopes in the cause text.
const errText = (e) => {
  if (!e) return '';
  if (typeof e !== 'object') return String(e);
  const scopes = String((e.cause && e.cause.message) || '').match(/requiredGranularScopes[^\\[]*\\[([^\\]]*)\\]/);
  return String(e.description || e.message || JSON.stringify(e)) + (scopes ? ' Missing HubSpot scopes: ' + scopes[1].replace(/[\\\\\\\\"]/g, '') + '.' : '');
};
if (env.error) return fail(502, 'Eclipse order lookup failed: ' + errText(env.error).substring(0, 400), 'getSalesOrder');
const so = (Array.isArray(env.results) ? env.results[0] : env) || {};
const gen = (Array.isArray(so.generations) ? so.generations : []).find((g) => String(g.generationId) === v.genId);
if (!gen) return fail(404, 'Eclipse has no order ' + v.e_sorder_id + '.', 'getSalesOrder');
const s = (x) => (x == null ? '' : String(x)).trim();
const money = (x) => (x && x.value != null && isFinite(Number(x.value)) ? Number(x.value) : null);

const lines = [];
for (const line of (Array.isArray(so.lines) ? so.lines : [])) {
  const lg = (Array.isArray(line.generations) ? line.generations : []).find((g) => String(g.generationId) === v.genId);
  if (!lg) continue;
  const qty = (Number(lg.stockQty) || 0) + (Number(lg.nonstockQty) || 0);
  if (qty <= 0) continue;
  // productDescription is the catalog number and the description on their
  // own lines; the Eclipse form prints them joined on the main row and then
  // each on its own line under it.
  const desc = String(line.productDescription || line.productDecription || '').split(/\\r?\\n/).map((x) => x.trim()).filter(Boolean);
  const price = money(lg.price);
  lines.push({
    line_id: line.lineId,
    qty,
    uom: s(line.displayUom || line.smallestUom || 'ea').toLowerCase().slice(0, 2) || 'ea',
    title: desc.join(' ') || ('Product ' + s(line.productId)),
    descLines: desc,
    unitPrice: price,
    ext: price == null ? null : Math.round(qty * price * 100) / 100,
  });
}
lines.sort((a, b) => Number(a.line_id) - Number(b.line_id));

return [{ json: {
  ok: true,
  status: s(gen.status),
  billToId: s(gen.billToId),
  shipToId: s(gen.shipToId),
  shipToName: s(gen.shipToName),
  shipAddress: [s(gen.shippingAddressLine1), s(gen.shippingAddressLine2)].filter(Boolean),
  shipCity: s(gen.shippingCity), shipState: s(gen.shippingState), shipPostal: s(gen.postalCode),
  branchId: s(gen.shipBranch),
  writer: s(gen.writer).toUpperCase(),
  salesperson: s(gen.outsideSalesperson),
  po: s(gen.poNumber),
  release: s(gen.releaseNumber),
  shipVia: s(gen.shipVia),
  terms: s(gen.overrideTerms || gen.termsCode),
  shipDate: s(gen.shipDate),
  expireDate: s(gen.priceExpireDate),
  salesTotal: money(gen.salesTotal),
  shipping: (money(gen.freightOutBillable) || 0) + (money(gen.handlingOutBillable) || 0) + (money(gen.handlingInBillable) || 0) + (money(gen.freightInBillable) || 0),
  lines,
  customerIds: [...new Set([s(gen.billToId), s(gen.shipToId)].filter(Boolean))].join(','),
} }];`);
okIf('Order ok?');

add('Eclipse: get customers', 'CUSTOM.eclipseApi', 1, {
  resource: 'customer', operation: 'getMany', returnAll: true, returnAllMode: 'allInOne', pageSize: 10,
  fieldsFilterMode: 'selected', fieldsToInclude: 'name,addressLine1,addressLine2,city,state,postalCode',
  additionalOptions: { id: '={{ $json.customerIds }}' },
}, { credentials: ECL, onError: 'continueRegularOutput', alwaysOutputData: true });

add('Eclipse: get branch', 'CUSTOM.eclipseApi', 1, {
  resource: 'branch', operation: 'getMany', returnAll: false, pageSize: 1,
  additionalOptions: { id: "={{ $('Pick generation').first().json.branchId }}" },
}, { credentials: ECL, onError: 'continueRegularOutput', alwaysOutputData: true, executeOnce: true });

add('Eclipse: branch entity', 'CUSTOM.eclipseApi', 1, {
  resource: 'customer', operation: 'getMany', returnAll: false, pageSize: 1,
  fieldsFilterMode: 'selected', fieldsToInclude: 'name,addressLine1,addressLine2,city,state,postalCode,phones',
  // String(): Eclipse returns branchEntityId as a number and the node
  // splits the id as text ("additionalOptions.id.split is not a function").
  additionalOptions: { id: "={{ String((($json.results || [])[0] || {}).branchEntityId || '0') }}" },
}, { credentials: ECL, onError: 'continueRegularOutput', alwaysOutputData: true, executeOnce: true });

add('HubSpot: writer', 'CUSTOM.hubspotApi', 1, {
  resource: 'owners', objectType: 'users', operation: 'search', searchInputMode: 'json',
  filterJson: "={{ JSON.stringify({ filterGroups: [{ filters: [{ propertyName: 'e_user_id', operator: 'EQ', value: $('Pick generation').first().json.writer || '-' }] }] }) }}",
  returnAll: false, limit: 1,
  searchOptions: { errorWhenNotFound: false, properties: ['e_user_id', 'hs_given_name', 'hs_family_name'] },
}, { credentials: HS, onError: 'continueRegularOutput', alwaysOutputData: true, executeOnce: true });

add('HubSpot: get deal', 'CUSTOM.hubspotApi', 1, {
  resource: 'objects', objectType: '0-3', operation: 'get',
  objectId: "={{ $('Validate').first().json.e_sorder_id }}",
  properties: ['e_sorder_id', 'dealname', 'quote_sent_log', 'quote_attachment'],
  additionalOptions: { idProperty: 'e_sorder_id', errorWhenNotFound: false },
}, { credentials: HS, onError: 'continueRegularOutput', alwaysOutputData: true, executeOnce: true });

code('Build HTML', `// ---- template.js (pasted by n8n-flows/quote-pdf/build-flow.js) ----
${TEMPLATE}
// ---- end of template.js ----

// The quote page (template above, from n8n-flows/quote-pdf/template.js),
// its content hash and the HubSpot file name. The same order data always
// gives the same file name, so an unchanged order reuses its PDF and a
// changed one gets a new file.
const crypto = require('crypto');
// n8n's continue-on-fail error is an object: HubSpot's message is in
// description, its missing scopes in the cause text.
const errText = (e) => {
  if (!e) return '';
  if (typeof e !== 'object') return String(e);
  const scopes = String((e.cause && e.cause.message) || '').match(/requiredGranularScopes[^\\[]*\\[([^\\]]*)\\]/);
  return String(e.description || e.message || JSON.stringify(e)) + (scopes ? ' Missing HubSpot scopes: ' + scopes[1].replace(/[\\\\\\\\"]/g, '') + '.' : '');
};
const v = $('Validate').first().json;
const g = $('Pick generation').first().json;
const fail = (statusCode, error, step) => [{ json: { ok: false, statusCode, body: { success: false, error, step } } }];
const s = (x) => (x == null ? '' : String(x)).trim();

const deal = $('HubSpot: get deal').first().json || {};
if (deal.error) return fail(502, 'HubSpot deal lookup failed: ' + errText(deal.error).substring(0, 400), 'getDeal');
if (deal.objectFound === false || !deal.id) return fail(404, 'No HubSpot deal for ' + v.e_sorder_id + ' yet, so there is nothing to attach the quote to.', 'getDeal');
if (!g.lines.length) return fail(409, 'Order ' + v.e_sorder_id + ' has no lines with a quantity.', 'lines');

// Customers (bill-to = QUOTE TO; ship-to = SHIP TO, unless the order has
// its own shipping address).
const custs = {};
for (const it of $('Eclipse: get customers').all()) {
  for (const c of (Array.isArray(it.json.results) ? it.json.results : [])) custs[s(c.id)] = c;
}
const cityLine = (city, state, zip) => [s(city), [s(state), s(zip)].filter(Boolean).join(' ')].filter(Boolean).join(', ');
const party = (id) => {
  const c = custs[id] || {};
  return { name: s(c.name) || ('Customer ' + id), lines: [s(c.addressLine1), s(c.addressLine2), cityLine(c.city, c.state, c.postalCode)].filter(Boolean) };
};
const quoteTo = party(g.billToId);
const shipCust = party(g.shipToId);
const shipTo = g.shipAddress.length
  ? { name: g.shipToName || shipCust.name, lines: g.shipAddress.concat([cityLine(g.shipCity, g.shipState, g.shipPostal)]).filter(Boolean) }
  : { name: g.shipToName || shipCust.name, lines: shipCust.lines };

// Branch header (checked live 2026-11-27): the branch record (Branch Get
// Many) has only shortDescription / longDescription and branchEntityId; the
// name, address and phones live on that entity (a customer record, e.g.
// 33052 "FAIRBANK EQUIPMENT - WICHITA BRANCH", phones [{number, description:
// PHONE|FAX}]). Printed as "FAIRBANK - WICHITA BRANCH", as on the Eclipse form.
const brRec = ((($('Eclipse: get branch').first().json || {}).results) || [])[0] || {};
const ent = ((($('Eclipse: branch entity').first().json || {}).results) || [])[0] || {};
const phoneOf = (kind) => ((Array.isArray(ent.phones) ? ent.phones : []).find((p) => s(p.description).toUpperCase() === kind) || {}).number;
const branchName = s(ent.name).replace(/^FAIRBANK EQUIPMENT\\s*-\\s*/i, 'FAIRBANK - ') ||
  (s(brRec.shortDescription) ? 'FAIRBANK - ' + s(brRec.shortDescription).toUpperCase() + ' BRANCH' : 'FAIRBANK - BRANCH ' + g.branchId);
const branch = {
  name: branchName,
  lines: [s(ent.addressLine1), s(ent.addressLine2), cityLine(ent.city, ent.state, ent.postalCode),
    phoneOf('PHONE') ? 'Phone ' + s(phoneOf('PHONE')) : '', phoneOf('FAX') ? 'Fax ' + s(phoneOf('FAX')) : ''].filter(Boolean),
};

// Writer's name from HubSpot users (e_user_id), else the Eclipse login.
const wu = $('HubSpot: writer').first().json || {};
const wrow = (Array.isArray(wu.results) ? wu.results[0] : wu) || {};
const wp = wrow.properties || wrow;
const writerName = [s(wp.hs_given_name), s(wp.hs_family_name)].filter(Boolean).join(' ') || g.writer;

// Logo: Fairbank's HubSpot-hosted image, inlined (the renderer has no network).
let logoDataUrl = '';
try {
  const buf = await this.helpers.httpRequest({ url: 'https://43793456.fs1.hubspotusercontent-na1.net/hubfs/43793456/fairbank_group_logo.png', encoding: 'arraybuffer', timeout: 10000 });
  logoDataUrl = 'data:image/png;base64,' + Buffer.from(buf).toString('base64');
} catch (e) { /* drawn without the logo; the hash records that */ }

const subtotal = g.salesTotal != null ? g.salesTotal : Math.round(g.lines.reduce((t, l) => t + (l.ext || 0), 0) * 100) / 100;
const shipping = Math.round((g.shipping || 0) * 100) / 100;
const quote = {
  quoteNumber: v.e_sorder_id,
  expirationDate: g.expireDate,
  branch, quoteTo, shipTo,
  customerNumber: g.shipToId,
  customerPo: g.po,
  jobName: g.release,
  salesperson: g.salesperson,
  writer: writerName,
  shipVia: g.shipVia,
  terms: g.terms,
  // The Eclipse quote form leaves Ship Date blank on bids.
  shipDate: g.status === 'Bid' ? '' : g.shipDate,
  freightAllowed: 'No',
  lines: g.lines.map((l) => ({ qty: l.qty, uom: l.uom, title: l.title, descLines: l.descLines, unitPrice: l.unitPrice, ext: l.ext })),
  subtotal, shipping, amountDue: Math.round((subtotal + shipping) * 100) / 100,
};
// Everything printed except who printed it and when.
const hash = crypto.createHash('sha256').update(JSON.stringify(quote) + '|logo:' + !!logoDataUrl).digest('hex').slice(0, 10);
quote.printedBy = v.user_id || g.writer;
quote.printedAt = new Date().toISOString();
quote.logoDataUrl = logoDataUrl;
quote.barcodeDataUrl = code128DataUrl(v.e_sorder_id);

const baseName = 'Quote ' + v.e_sorder_id + ' ' + hash;
return [{ json: {
  ok: true,
  dealId: String(deal.id),
  sentLog: s((deal.properties || {}).quote_sent_log),
  // The deal's quote_attachment (a HubSpot file property: file ids, ';'
  // between several); the first id is the current quote PDF.
  currentFileId: s((deal.properties || {}).quote_attachment).split(/[;,\\s]+/).filter((x) => /^\\d+$/.test(x))[0] || '',
  html: buildQuoteHtml(quote),
  hash,
  baseName,
  fileName: baseName + '.pdf',
  folderPath: '/Quotes/' + v.oid,
  amount: quote.amountDue,
  expires: g.expireDate,
} }];`);
okIf('Built?');

add('HubSpot: current file', 'n8n-nodes-base.httpRequest', 4.2, {
  method: 'GET', url: "=https://api.hubapi.com/files/v3/files/{{ $json.currentFileId || '0' }}",
  authentication: 'predefinedCredentialType', nodeCredentialType: 'hubspotApi',
  options: {},
}, { credentials: HS, onError: 'continueRegularOutput', alwaysOutputData: true });

code('Existing file?', `// The deal's quote_attachment already holds this exact PDF (same order
// data, so the same name): reuse it. Anything else (no file, a file for
// older order data, an archived or unreadable one) makes a new PDF.
const b = $('Build HTML').first().json;
const f = $input.first().json || {};
const hit = !!b.currentFileId && !f.error && !f.archived && f.name === b.baseName && f.url ? f : null;
return [{ json: { ok: !hit, existing: hit } }];`);
okIf('New file?');

add('Render PDF', 'n8n-nodes-base.httpRequest', 4.2, {
  method: 'POST', url: 'http://quote-renderer:3000/pdf',
  sendBody: true, contentType: 'raw', rawContentType: 'text/html; charset=utf-8',
  body: "={{ $('Build HTML').first().json.html }}",
  options: { timeout: 60000, response: { response: { responseFormat: 'file', outputPropertyName: 'data' } } },
}, { onError: 'continueRegularOutput', retryOnFail: true, maxTries: 2, waitBetweenTries: 2000 });

add('HubSpot: upload file', 'n8n-nodes-base.httpRequest', 4.2, {
  method: 'POST', url: 'https://api.hubapi.com/files/v3/files',
  authentication: 'predefinedCredentialType', nodeCredentialType: 'hubspotApi',
  sendBody: true, contentType: 'multipart-form-data',
  bodyParameters: { parameters: [
    { parameterType: 'formBinaryData', name: 'file', inputDataFieldName: 'data' },
    { name: 'fileName', value: "={{ $('Build HTML').first().json.fileName }}" },
    { name: 'folderPath', value: "={{ $('Build HTML').first().json.folderPath }}" },
    { name: 'options', value: '={{ JSON.stringify({ access: "PUBLIC_NOT_INDEXABLE", overwrite: false, duplicateValidationStrategy: "NONE", duplicateValidationScope: "EXACT_FOLDER" }) }}' },
  ] },
  options: { timeout: 60000 },
}, { credentials: HS, onError: 'continueRegularOutput' });

code('Uploaded?', `// Stop with the renderer's or HubSpot's error; otherwise the deal update.
const b = $('Build HTML').first().json;
const v = $('Validate').first().json;
const render = $('Render PDF').first();
const fail = (statusCode, error, step) => [{ json: { ok: false, statusCode, body: { success: false, error, step } } }];
// n8n's continue-on-fail error is an object: HubSpot's message is in
// description, its missing scopes in the cause text.
const errText = (e) => {
  if (!e) return '';
  if (typeof e !== 'object') return String(e);
  const scopes = String((e.cause && e.cause.message) || '').match(/requiredGranularScopes[^\\[]*\\[([^\\]]*)\\]/);
  return String(e.description || e.message || JSON.stringify(e)) + (scopes ? ' Missing HubSpot scopes: ' + scopes[1].replace(/[\\\\\\\\"]/g, '') + '.' : '');
};
if (render.json && render.json.error) return fail(502, 'The quote PDF could not be drawn: ' + errText(render.json.error).substring(0, 400), 'render');
const up = $input.first().json || {};
if (up.error || !up.id || !up.url) return fail(502, 'HubSpot did not take the quote PDF: ' + (up.error ? errText(up.error) : 'no file id in the answer').substring(0, 400), 'upload');
// The new PDF replaces whatever quote_attachment held (older PDFs stay in
// HubSpot Files under /Quotes/<order>).
return [{ json: {
  ok: true,
  file: up,
  update: { inputs: [{ id: b.dealId, properties: { quote_attachment: String(up.id) } }] },
} }];`);
okIf('Upload ok?');

add('HubSpot: set quote_attachment', 'CUSTOM.hubspotApi', 1, {
  resource: 'objects', objectType: '0-3', operation: 'batchUpdate',
  batchUpdateBody: '={{ $json.update }}',
}, { credentials: HS, onError: 'continueRegularOutput', retryOnFail: true, maxTries: 3, waitBetweenTries: 2000 });

code('Shape', `// { success, created, e_sorder_id, hs_deal_id, quote: { file_id, name, link,
// amount, expires, created }, attached, attach_error, sent_log }
const parseLog = (s) => String(s || '').split(/\\r?\\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
  const f = l.split('|');
  if (f.length < 5 || !f[0]) return null;
  const sub = f.length > 5 && f[5] !== '' && isFinite(Number(f[5])) ? Number(f[5]) : null;
  return { at: f[0], from: f[1] || '', requested_by: f[2] || '', link: f[3] || null, to: String(f[4] || '').split(',').filter(Boolean), subtotal: sub };
}).filter(Boolean).reverse();
// n8n's continue-on-fail error is an object: HubSpot's message is in
// description, its missing scopes in the cause text.
const errText = (e) => {
  if (!e) return '';
  if (typeof e !== 'object') return String(e);
  const scopes = String((e.cause && e.cause.message) || '').match(/requiredGranularScopes[^\\[]*\\[([^\\]]*)\\]/);
  return String(e.description || e.message || JSON.stringify(e)) + (scopes ? ' Missing HubSpot scopes: ' + scopes[1].replace(/[\\\\\\\\"]/g, '') + '.' : '');
};
const v = $('Validate').first().json;
const b = $('Build HTML').first().json;
const ex = $('Existing file?').first().json;
const created = !ex.existing;
const f = created ? $('Uploaded?').first().json.file : ex.existing;
let attached = !created, attachError = '';
if (created) {
  const n = $input.first().json || {};
  attached = !n.error;
  if (!attached) attachError = errText(n.error).substring(0, 400);
}
return [{ json: { statusCode: 200, body: {
  success: true,
  created,
  e_sorder_id: v.e_sorder_id,
  hs_deal_id: b.dealId,
  quote: {
    file_id: String(f.id),
    name: (f.name || b.baseName) + '.pdf',
    number: v.e_sorder_id,
    link: f.url,
    amount: b.amount,
    expires: b.expires || null,
    created: f.createdAt || null,
  },
  attached,
  attach_error: attachError || undefined,
  sent_log: parseLog(b.sentLog),
} } }];`);

add('Respond', 'n8n-nodes-base.respondToWebhook', 1.1, {
  respondWith: 'json', responseBody: '={{ JSON.stringify($json.body) }}',
  options: { responseCode: '={{ $json.statusCode || 200 }}' },
});

// ---- wiring ----------------------------------------------------------------

const C = {};
const link = (from, to, out = 0) => {
  C[from] = C[from] || { main: [] };
  while (C[from].main.length <= out) C[from].main.push([]);
  C[from].main[out].push({ node: to, type: 'main', index: 0 });
};
link('Webhook', 'Validate');
link('Validate', 'Valid?');
link('Valid?', 'Eclipse: get order', 0); link('Valid?', 'Respond', 1);
link('Eclipse: get order', 'Pick generation');
link('Pick generation', 'Order ok?');
link('Order ok?', 'Eclipse: get customers', 0); link('Order ok?', 'Respond', 1);
link('Eclipse: get customers', 'Eclipse: get branch');
link('Eclipse: get branch', 'Eclipse: branch entity');
link('Eclipse: branch entity', 'HubSpot: writer');
link('HubSpot: writer', 'HubSpot: get deal');
link('HubSpot: get deal', 'Build HTML');
link('Build HTML', 'Built?');
link('Built?', 'HubSpot: current file', 0); link('Built?', 'Respond', 1);
link('HubSpot: current file', 'Existing file?');
link('Existing file?', 'New file?');
link('New file?', 'Render PDF', 0); link('New file?', 'Shape', 1);
link('Render PDF', 'HubSpot: upload file');
link('HubSpot: upload file', 'Uploaded?');
link('Uploaded?', 'Upload ok?');
link('Upload ok?', 'HubSpot: set quote_attachment', 0); link('Upload ok?', 'Respond', 1);
link('HubSpot: set quote_attachment', 'Shape');
link('Shape', 'Respond');

// left to right, IF false branches dropped a row
const order = ['Webhook', 'Validate', 'Valid?', 'Eclipse: get order', 'Pick generation', 'Order ok?', 'Eclipse: get customers',
  'Eclipse: get branch', 'Eclipse: branch entity', 'HubSpot: writer', 'HubSpot: get deal', 'Build HTML', 'Built?', 'HubSpot: current file', 'Existing file?',
  'New file?', 'Render PDF', 'HubSpot: upload file', 'Uploaded?', 'Upload ok?', 'HubSpot: set quote_attachment', 'Shape'];
order.forEach((name, i) => { nodes.find((n) => n.name === name).position = [i * 220, 0]; });
nodes.find((n) => n.name === 'Respond').position = [order.length * 220, 240];

const wf = {
  name: 'e-order-placement: quote pdf',
  nodes,
  connections: C,
  settings: { executionOrder: 'v1', executionTimeout: 120 },
  meta: { templateCredsSetupCompleted: true },
  active: false,
};
fs.writeFileSync(OUT, JSON.stringify(wf, null, 2) + '\n');
console.log('wrote ' + OUT + ' (' + nodes.length + ' nodes)');
