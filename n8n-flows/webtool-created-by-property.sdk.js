import { workflow, node, trigger, expr } from '@n8n/workflow-sdk';

// One-off (2026-12-08, on request: the Users page Dashboard tab needs to tell
// webtool-made records from Eclipse-synced ones, which HubSpot stores the same
// way, source "n8n"). Creates the text property webtool_created_by
// ("Created in Webtool by") on deals, contacts and companies. Its value is the
// Eclipse user id of the rep who made the record in the sales site; blank
// means the record was not made in the webtool. Safe to re-run: HubSpot
// answers 409 for a property that already exists.

const HSW = { hubspotApi: { id: 'sVf2mkwjVlflhBbV', name: 'Fairbank Webtool' } };

const run = trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'Run', position: [0, 0] } });

const defs = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Property per object', position: [220, 0],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `const base = {
  name: 'webtool_created_by',
  label: 'Created in Webtool by',
  type: 'string',
  fieldType: 'text',
  description: 'Eclipse user id of the rep who created this record in the Fairbank sales webtool (sales.fairbankequipment.com). Blank: not created in the webtool. Set by n8n; do not edit.',
  formField: false,
};
return [
  { json: { objectType: 'deals', body: Object.assign({ groupName: 'dealinformation' }, base) } },
  { json: { objectType: 'contacts', body: Object.assign({ groupName: 'contactinformation' }, base) } },
  { json: { objectType: 'companies', body: Object.assign({ groupName: 'companyinformation' }, base) } },
];
` } } });

const create = node({ type: 'n8n-nodes-base.httpRequest', version: 4.2, config: { name: 'HubSpot: create property', position: [440, 0], credentials: HSW,
  onError: 'continueRegularOutput',
  parameters: { method: 'POST', url: expr('https://api.hubapi.com/crm/v3/properties/{{ $json.objectType }}'),
    authentication: 'predefinedCredentialType', nodeCredentialType: 'hubspotApi',
    sendBody: true, specifyBody: 'json', jsonBody: expr('{{ JSON.stringify($json.body) }}'),
    options: { response: { response: { fullResponse: true, neverError: true } } } } } });

export default workflow('webtool-created-by-property', 'webtool created by: HubSpot property (one-off)')
  .add(run).to(defs).to(create);
