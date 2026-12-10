import { workflow, node, trigger, sticky, expr } from '@n8n/workflow-sdk';

const dailyTrigger = trigger({
  type: 'n8n-nodes-base.scheduleTrigger',
  version: 1.3,
  config: {
    name: 'Daily 6 AM',
    parameters: { rule: { interval: [{ field: 'days', daysInterval: 1, triggerAtHour: 6, triggerAtMinute: 0 }] } },
    position: [0, 0]
  },
  output: [{}]
});

const windowNode = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Window',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// Bids created before START were left alone on purpose (user, 2026-12-08: only bids that reach 6 months from now on).
const START = '2026-06-08T00:00:00.000Z';
// Each bid is checked on every daily run for LOOKBACK_DAYS after it turns 6 months old, so a missed run catches up.
const LOOKBACK_DAYS = 7;
const cutoff = $now.minus({ months: 6 });
const low = cutoff.minus({ days: LOOKBACK_DAYS });
const startMs = Date.parse(START);
const lowMs = Math.max(low.toMillis(), startMs);
const cutoffMs = cutoff.toMillis();
const search = {
  filterGroups: [{ filters: [
    { propertyName: 'pipeline', operator: 'EQ', value: '887429784' },
    { propertyName: 'dealstage', operator: 'EQ', value: '1334929255' },
    { propertyName: 'createdate', operator: 'BETWEEN', value: String(lowMs), highValue: String(cutoffMs) },
    { propertyName: 'e_bill_to_id', operator: 'HAS_PROPERTY' }
  ] }]
};
return { 
  "low_ms": lowMs,
  "cutoff_ms": cutoffMs,
  "low": new Date(lowMs).toISOString(),
  "cutoff": new Date(cutoffMs).toISOString(),
  "search": JSON.stringify(search)
};`
    },
    position: [220, 0]
  },
  output: [{ low_ms: 1780876800000, cutoff_ms: 1780948800000, low: '2026-06-08T00:00:00.000Z', cutoff: '2026-06-08T20:00:00.000Z', search: '{}' }]
});

const findBids = node({
  type: 'CUSTOM.hubspotApi',
  version: 1,
  config: {
    name: 'HubSpot: old bids',
    parameters: {
      resource: 'objects',
      objectType: '0-3',
      operation: 'search',
      searchInputMode: 'json',
      filterJson: expr('{{ $json.search }}'),
      properties: ['dealname', 'createdate', 'dealstage', 'pipeline', 'e_bill_to_id', 'e_sorder_id', 'bill_to_name'],
      returnAll: true,
      returnAllMode: 'eachResult',
      maxPages: 20,
      searchOptions: {}
    },
    credentials: { hubspotApi: { id: 'sVf2mkwjVlflhBbV', name: 'Fairbank Webtool' } },
    retryOnFail: true,
    maxTries: 3,
    waitBetweenTries: 3000,
    position: [440, 0]
  },
  output: [{ id: '60939125605', properties: { dealname: 'B.W. IMPLEMENT COMPANY  - S2698261.0001', createdate: '2026-06-07T22:18:26.608Z', dealstage: '1334929255', pipeline: '887429784', e_bill_to_id: '59586', e_sorder_id: 'S2698261.0001', bill_to_name: 'B.W. IMPLEMENT COMPANY' } }]
});

const orderSearches = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Order searches',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// One search per bill-to: its newest Open / Invoiced / Delivered deal created after its oldest bid here.
// Cash and counter bill-tos are skipped: any walk-in sale would look like a later order.
const CASH = /\\bcash\\b|\\bcounter\\b/i;
const ORDER_STAGES = ['1334929256', '1334929259', '1334929260'];
const oldest = {};
for (const it of $input.all()) {
  const p = (it.json.properties || it.json);
  const billTo = String(p.e_bill_to_id || '').trim();
  if (!billTo) continue;
  if (CASH.test(p.dealname || '') || CASH.test(p.bill_to_name || '')) continue;
  const ms = Date.parse(p.createdate);
  if (!oldest[billTo] || ms < oldest[billTo]) oldest[billTo] = ms;
}
return Object.keys(oldest).map(billTo => ({ json: {
  "e_bill_to_id": billTo,
  "search": JSON.stringify({ filterGroups: [{ filters: [
    { propertyName: 'pipeline', operator: 'EQ', value: '887429784' },
    { propertyName: 'e_bill_to_id', operator: 'EQ', value: billTo },
    { propertyName: 'dealstage', operator: 'IN', values: ORDER_STAGES },
    { propertyName: 'createdate', operator: 'GT', value: String(oldest[billTo]) }
  ] }] }),
  "sorts": JSON.stringify({ sorts: [{ propertyName: 'createdate', direction: 'DESCENDING' }] })
} }));`
    },
    position: [660, 0]
  },
  output: [{ e_bill_to_id: '59586', search: '{}', sorts: '{}' }]
});

const findOrders = node({
  type: 'CUSTOM.hubspotApi',
  version: 1,
  config: {
    name: 'HubSpot: newest later order',
    parameters: {
      resource: 'objects',
      objectType: '0-3',
      operation: 'search',
      searchInputMode: 'json',
      filterJson: expr('{{ $json.search }}'),
      properties: ['dealname', 'createdate', 'dealstage', 'e_bill_to_id', 'e_sorder_id'],
      returnAll: false,
      limit: 1,
      searchOptions: { millisecondsBetweenItems: 250, sortsJson: expr('{{ $json.sorts }}') }
    },
    credentials: { hubspotApi: { id: 'sVf2mkwjVlflhBbV', name: 'Fairbank Webtool' } },
    retryOnFail: true,
    maxTries: 3,
    waitBetweenTries: 3000,
    position: [880, 0]
  },
  output: [{ id: '61000000000', properties: { dealname: 'B.W. IMPLEMENT COMPANY  - S2710000.0001', createdate: '2026-07-01T15:00:00.000Z', dealstage: '1334929259', e_bill_to_id: '59586', e_sorder_id: 'S2710000.0001' } }]
});

const buildUpdates = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Bids to close',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// Newest later order per bill-to, then every bid whose bill-to has an order created after the bid.
// With limit 1 the search node returns HubSpot's raw answer ({ total, results, paging }), one item per bill-to.
const latest = {};
for (const it of $input.all()) {
  const rows = Array.isArray(it.json.results) ? it.json.results : [it.json];
  for (const r of rows) {
    const p = r.properties || r;
    const billTo = String(p.e_bill_to_id || '').trim();
    if (!billTo || !p.createdate) continue;
    const ms = Date.parse(p.createdate);
    if (!latest[billTo] || ms > latest[billTo].ms) latest[billTo] = { ms, order: p.e_sorder_id || p.dealname || r.id };
  }
}
const closing = [];
for (const it of $('HubSpot: old bids').all()) {
  const p = it.json.properties || it.json;
  const billTo = String(p.e_bill_to_id || '').trim();
  const hit = latest[billTo];
  if (!hit || !(hit.ms > Date.parse(p.createdate))) continue;
  closing.push({
    id: String(it.json.id || p.hs_object_id),
    e_sorder_id: p.e_sorder_id || '',
    dealname: p.dealname || '',
    e_bill_to_id: billTo,
    later_order: hit.order,
    properties: {
      dealstage: '1334929261',
      lost_reason: 'Duplicate',
      closed_lost_reason: 'Automatic: still a bid 6 months after it was created, and bill-to ' + billTo + ' has a later order (' + hit.order + ').'
    }
  });
}
const out = [];
for (let i = 0; i < closing.length; i += 100) {
  const chunk = closing.slice(i, i + 100);
  out.push({ json: {
    "count": chunk.length,
    "deals": chunk.map(c => ({ id: c.id, e_sorder_id: c.e_sorder_id, dealname: c.dealname, e_bill_to_id: c.e_bill_to_id, later_order: c.later_order })),
    "body": { inputs: chunk.map(c => ({ id: c.id, properties: c.properties })) }
  } });
}
return out;`
    },
    position: [1100, 0]
  },
  output: [{ count: 1, deals: [{ id: '60939125605', e_sorder_id: 'S2698261.0001', dealname: 'B.W. IMPLEMENT COMPANY  - S2698261.0001', e_bill_to_id: '59586', later_order: 'S2710000.0001' }], body: { inputs: [] } }]
});

const closeBids = node({
  type: 'CUSTOM.hubspotApi',
  version: 1,
  config: {
    name: 'HubSpot: close as Lost (Duplicate)',
    parameters: {
      resource: 'objects',
      objectType: '0-3',
      operation: 'batchUpdate',
      batchUpdateBody: expr('{{ $json.body }}')
    },
    credentials: { hubspotApi: { id: 'sVf2mkwjVlflhBbV', name: 'Fairbank Webtool' } },
    retryOnFail: true,
    maxTries: 3,
    waitBetweenTries: 3000,
    position: [1320, 0]
  },
  output: [{ status: 'COMPLETE' }]
});

const cancelEvents = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Cancel events',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// One HubSpot-style deal.propertyChange event per deal the batch update changed, for HS Deal → E.
// Its "Stage is Lost/Cancel" branch sets the Eclipse order to Cancel, then re-syncs the deal.
const ids = [];
for (const it of $input.all()) {
  for (const r of (it.json.results || [])) {
    if (r && r.id) ids.push(String(r.id));
  }
}
return ids.map(id => ({ json: {
  "eventId": 'stale-bids-' + $execution.id + '-' + id,
  "objectId": id,
  "propertyName": 'dealstage',
  "propertyValue": '1334929261',
  "changeSource": 'n8n: stale bids: lost as duplicate',
  "sourceId": '09DMxBwGy8i91mIf',
  "subscriptionType": 'deal.propertyChange'
} }));`
    },
    position: [1552, 0]
  },
  output: [{ eventId: 'stale-bids-1-60939125605', objectId: '60939125605', propertyName: 'dealstage', propertyValue: '1334929261', changeSource: 'n8n: stale bids: lost as duplicate', sourceId: '09DMxBwGy8i91mIf', subscriptionType: 'deal.propertyChange' }]
});

const cancelInEclipse = node({
  type: 'n8n-nodes-base.executeWorkflow',
  version: 1.3,
  config: {
    name: 'HS Deal → E: cancel in Eclipse',
    parameters: {
      mode: 'each',
      source: 'database',
      workflowId: { __rl: true, value: 'lT8zzFaOFdR9Vyri', mode: 'list', cachedResultName: 'HS Deal → E' },
      options: { waitForSubWorkflow: true }
    },
    onError: 'continueRegularOutput',
    position: [1776, 0]
  },
  output: [{}]
});

const changeLogComments = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Change log comments',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// One Eclipse change log comment per closed bid: the same lost reason and note the deal got in HubSpot,
// in the cancel-order format ("Cancel reason: <lost_reason>. <details>"). Only deals the batch update returned.
const closed = new Set();
for (const it of $('HubSpot: close as Lost (Duplicate)').all()) {
  for (const r of (it.json.results || [])) {
    if (r && r.id) closed.add(String(r.id));
  }
}
const out = [];
for (const it of $('Bids to close').all()) {
  const byId = {};
  for (const d of (it.json.deals || [])) byId[String(d.id)] = d;
  const inputs = (it.json.body && it.json.body.inputs) || [];
  for (const inp of inputs) {
    const d = byId[String(inp.id)];
    if (!closed.has(String(inp.id)) || !d || !d.e_sorder_id) continue;
    out.push({ json: {
      "dealId": String(inp.id),
      "orderId": d.e_sorder_id,
      "comment": 'Cancel reason: ' + inp.properties.lost_reason + '. ' + inp.properties.closed_lost_reason
    } });
  }
}
return out;`
    },
    position: [2000, 0]
  },
  output: [{ dealId: '60947520365', orderId: 'S2698552.0001', comment: 'Cancel reason: Duplicate. Automatic: still a bid 6 months after it was created, and bill-to 59820 has a later order (S2745836.0001).' }]
});

const addChangeLogComment = node({
  type: 'CUSTOM.eclipseApi',
  version: 1,
  config: {
    name: 'Eclipse: add change log comment',
    parameters: {
      resource: 'salesOrder',
      operation: 'addOrderChangeLogComment',
      changeLogCommentOrderId: '={{ $json.orderId }}',
      changeLogComment: '={{ $json.comment }}'
    },
    credentials: { eclipseApi: { id: 'PVIgwtzRL74PSVft', name: 'Eclipse account' } },
    onError: 'continueRegularOutput',
    position: [2224, 0]
  },
  output: [{}]
});

const note = sticky(
  '## Stale bids → Lost (Duplicate)\n' +
  'Daily. A deal in Eclipse - New / Bid whose create date is 6 months ago (checked for 7 days after that) is moved to **Lost** with Lost Reason **Duplicate** when its bill-to (e_bill_to_id) has an Open, Invoiced or Delivered deal created after the bid.\n\n' +
  'Then calls HS Deal → E once per closed deal (dealstage = Lost event), which cancels the order in Eclipse and re-syncs the deal.\n\n' +
  'Bids created before 2026-06-08 are skipped on purpose (START in Window). Cash / counter bill-tos are skipped (Order searches).\n\n' +
  'Repo: n8n-flows/stale-bids-duplicate.sdk.js',
  [windowNode, findBids, orderSearches],
  { color: 4 }
);

export default workflow('stale-bids-duplicate', 'stale bids: lost as duplicate')
  .add(dailyTrigger)
  .to(windowNode)
  .to(findBids)
  .to(orderSearches)
  .to(findOrders)
  .to(buildUpdates)
  .to(closeBids)
  .to(cancelEvents)
  .to(cancelInEclipse)
  .to(changeLogComments)
  .to(addChangeLogComment)
  .add(note);
