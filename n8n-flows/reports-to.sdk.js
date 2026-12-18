// Repo copy of n8n workflow uflvX2desj4RFNF7 "Who reports to (Claude lookup)".
// Read only, not published: Claude runs it through the Fairbank n8n MCP
// connector (execute_workflow, manual mode, webhook input { query: { q } }).
// See handoff/flows-crm.md, "who reports to (Claude lookup)".
import { workflow, node, trigger } from '@n8n/workflow-sdk';

const webhook = trigger({
  type: 'n8n-nodes-base.webhook',
  version: 2,
  config: {
    name: 'Webhook',
    parameters: {
      httpMethod: 'GET',
      path: 'claude/reports-to',
      responseMode: 'responseNode',
      options: {}
    }
  }
});

const users = node({
  type: 'CUSTOM.hubspotApi',
  version: 1,
  config: {
    name: 'HubSpot: users',
    parameters: {
      resource: 'owners',
      objectType: 'users',
      operation: 'list',
      returnAll: true,
      returnAllMode: 'allInOne',
      maxPages: 20,
      listOptions: { properties: ['hs_email', 'hs_given_name', 'hs_family_name', 'hs_searchable_calculated_name', 'e_user_id', 'e_user_default_branch', 'branch_region', 'hs_deactivated'] }
    },
    credentials: { hubspotApi: { id: 'sVf2mkwjVlflhBbV', name: 'Fairbank Webtool' } },
    onError: 'continueRegularOutput',
    alwaysOutputData: true,
    executeOnce: true
  }
});

const match = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Match and route',
    parameters: {
      mode: 'runOnceForAllItems',
      jsCode: `// Who does a person report to? Read only. Same routing as the Price Class
// change Approval flow (1FZghcPnBEohe9HN, set_approver / branch_region):
// Plains (AG or LP) -> Brian, West (AG or LP) -> Blaine, then Darrin.
const BRIAN = { name: 'Brian Snyder', email: 'brians@fairbankequipment.com' };
const BLAINE = { name: 'Blaine Hutson', email: 'blaineh@fairbankequipment.com' };
const DARRIN = { name: 'Darrin Cox', email: 'darrinc@fairbankequipment.com' };
const ROUTE = { 'AG Plains': BRIAN, 'LP Plains': BRIAN, 'AG West': BLAINE, 'LP West': BLAINE };
const s = (x) => (x == null ? '' : String(x)).trim();

const q = s(($('Webhook').first().json.query || {}).q);
if (!q) return [{ json: { statusCode: 400, body: { success: false, error: 'Pass ?q= with a name, email or Eclipse user id.' } } }];

const items = $input.all();
const bad = items.find((i) => i.json && i.json.error);
if (bad) return [{ json: { statusCode: 502, body: { success: false, error: 'HubSpot users could not be read: ' + s(bad.json.error.message || bad.json.error).slice(0, 300) } } }];
const records = items.flatMap((i) => Array.isArray(i.json.results) ? i.json.results : (i.json && i.json.id ? [i.json] : []));

const people = records.map((r) => {
  const p = r.properties || {};
  const name = s(p.hs_searchable_calculated_name) || [s(p.hs_given_name), s(p.hs_family_name)].filter(Boolean).join(' ');
  return { hs_user_id: s(r.id), name, email: s(p.hs_email).toLowerCase(), e_user_id: s(p.e_user_id).toUpperCase(), e_user_default_branch: s(p.e_user_default_branch), branch_region: s(p.branch_region), deactivated: s(p.hs_deactivated) === 'true' };
}).filter((u) => !/\\.hubspot\\.com$/.test(u.email.split('@')[1] || ''));

const needle = q.toLowerCase();
const words = needle.split(/\\s+/).filter(Boolean);
let found = people.filter((u) => u.email === needle || u.e_user_id.toLowerCase() === needle || u.name.toLowerCase() === needle);
if (!found.length) found = people.filter((u) => {
  const hay = (u.name + ' ' + u.email + ' ' + u.e_user_id).toLowerCase();
  return words.every((w) => hay.includes(w));
});

const matches = found.slice(0, 20).map((u) => {
  const first = ROUTE[u.branch_region] || null;
  return {
    ...u,
    reports_to: first ? first.name : '',
    reports_to_email: first ? first.email : '',
    final_approver: first ? DARRIN.name : '',
    chain: first ? [first.name, DARRIN.name] : [],
    note: first ? '' : (u.branch_region ? 'Unknown branch region "' + u.branch_region + '"; no approver.' : 'No branch region set; no approver until one is set.')
  };
});

return [{ json: { statusCode: 200, body: { success: true, q, count: found.length, matches, checked_at: new Date().toISOString() } } }];`
    }
  }
});

const respond = node({
  type: 'n8n-nodes-base.respondToWebhook',
  version: 1.1,
  config: {
    name: 'Respond',
    parameters: {
      respondWith: 'json',
      responseBody: '={{ JSON.stringify($json.body) }}',
      options: { responseCode: '={{ $json.statusCode || 200 }}' }
    }
  }
});

export default workflow('reports-to', 'Who reports to (Claude lookup)', { availableInMCP: true, executionOrder: 'v1' })
  .add(webhook)
  .to(users)
  .to(match)
  .to(respond);
