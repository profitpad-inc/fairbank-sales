import { workflow, node, trigger, expr } from '@n8n/workflow-sdk';

// nps survey sync (2026-12-17, on request: an NPS survey report for Holli
// McCormick, "are customers who order actually getting surveyed, and is the
// weekly survey count right?"). Read-only on HubSpot.
// Hourly: the members of the two AskNicely survey segments (HubSpot contact
// lists 792 "Ask Nicely Survey - eComm NPS" and 802 "Ask Nicely Survey -
// branches NPS"), with the time each joined (membershipTimestamp), then each
// member's recent order fields and the two survey properties
// asknicely_recent_survey_date / asknicely_recent_survey_order (added
// 2026-12-17, backfilled from the AskNicely export; HubSpot keeps the latest
// send only). Rows go to nps_segment_members, one per list entry; a contact
// that leaves keeps its row (left_at), and a re-entry is a new row.
// Read by GET e-order-placement/nps-report (nps-report.sdk.js).

const PG = { postgres: { id: 'wiJjdZBJJ71KnbxL', name: 'fairbank warehouse' } };
const HS = { hubspotApi: { id: 'sVf2mkwjVlflhBbV', name: 'Fairbank Webtool' } };

const runSetup = trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'Run setup and load', position: [0, 0] } });
const hourly = trigger({ type: 'n8n-nodes-base.scheduleTrigger', version: 1.2, config: { name: 'Every hour', position: [0, 220], parameters: { rule: { interval: [{ field: 'hours', hoursInterval: 1 }] } } } });

const setup = node({ type: 'n8n-nodes-base.postgres', version: 2.6, config: { name: 'setup nps_segment_members', position: [220, 0], credentials: PG,
  parameters: { operation: 'executeQuery', query: `-- nps_segment_members: one row per entry of a HubSpot contact into an AskNicely
-- survey segment (lists 792 eComm, 802 branches). Safe to re-run: CREATE IF NOT
-- EXISTS and CREATE OR REPLACE only, nothing is dropped.
CREATE TABLE IF NOT EXISTS nps_segment_members (
  list_id TEXT NOT NULL,
  segment TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  added_at TIMESTAMPTZ NOT NULL,
  firstname TEXT,
  lastname TEXT,
  email TEXT,
  order_id TEXT,
  writer TEXT,
  ship_date DATE,
  survey_sent_at TIMESTAMPTZ,
  survey_order TEXT,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  left_at TIMESTAMPTZ,
  last_run TEXT,
  PRIMARY KEY (list_id, contact_id, added_at)
);
CREATE INDEX IF NOT EXISTS nps_segment_members_added_idx ON nps_segment_members (added_at);
CREATE INDEX IF NOT EXISTS nps_segment_members_survey_idx ON nps_segment_members (survey_sent_at);
CREATE INDEX IF NOT EXISTS nps_segment_members_contact_idx ON nps_segment_members (contact_id);

-- One page of members, shaped by the flow's "to pages" Code node:
-- [{ list_id, segment, id, added, firstname, lastname, email, order_id, writer,
--    ship_date, survey_sent, survey_order }]. Order and survey fields are
-- updated only on current entries; a row that has left keeps what it had.
CREATE OR REPLACE FUNCTION nps_segment_members_upsert(rows JSONB, run TEXT)
RETURNS INTEGER LANGUAGE plpgsql AS $fn$
DECLARE n INTEGER := 0;
BEGIN
  INSERT INTO nps_segment_members (list_id, segment, contact_id, added_at, firstname, lastname, email,
    order_id, writer, ship_date, survey_sent_at, survey_order, last_seen_at, left_at, last_run)
  SELECT r->>'list_id', r->>'segment', r->>'id', (r->>'added')::timestamptz,
    NULLIF(btrim(r->>'firstname'), ''),
    NULLIF(btrim(r->>'lastname'), ''),
    NULLIF(lower(btrim(r->>'email')), ''),
    NULLIF(btrim(r->>'order_id'), ''),
    NULLIF(upper(btrim(r->>'writer')), ''),
    CASE WHEN coalesce(r->>'ship_date', '') ~ '^\\d{4}-\\d{2}-\\d{2}' THEN left(r->>'ship_date', 10)::date END,
    CASE WHEN coalesce(r->>'survey_sent', '') ~ '^\\d{4}-\\d{2}-\\d{2}T' THEN (r->>'survey_sent')::timestamptz END,
    NULLIF(btrim(r->>'survey_order'), ''),
    now(), NULL, run
  FROM jsonb_array_elements(rows) r
  WHERE coalesce(r->>'id', '') ~ '^\\d+$' AND coalesce(r->>'added', '') ~ '^\\d{4}-\\d{2}-\\d{2}T'
  ON CONFLICT (list_id, contact_id, added_at) DO UPDATE SET
    segment = EXCLUDED.segment, firstname = EXCLUDED.firstname, lastname = EXCLUDED.lastname,
    email = EXCLUDED.email, order_id = EXCLUDED.order_id, writer = EXCLUDED.writer,
    ship_date = EXCLUDED.ship_date, survey_sent_at = EXCLUDED.survey_sent_at,
    survey_order = EXCLUDED.survey_order, last_seen_at = EXCLUDED.last_seen_at,
    left_at = NULL, last_run = EXCLUDED.last_run;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$fn$;

SELECT now() AS setup_at, (SELECT count(*) FROM nps_segment_members) AS rows;
`, options: {} } } });

// The two segments. 792 and 802 are fixed list ids (checked 2026-12-17:
// 1,576 and 5,812 members, both DYNAMIC contact lists).
const list792 = node({ type: 'n8n-nodes-base.httpRequest', version: 4.2, config: { name: 'HubSpot: list 792 eComm', position: [460, 120],
  executeOnce: true, retryOnFail: true, maxTries: 3, waitBetweenTries: 5000, credentials: HS,
  parameters: {
    method: 'GET',
    url: 'https://api.hubapi.com/crm/v3/lists/792/memberships/join-order',
    authentication: 'predefinedCredentialType',
    nodeCredentialType: 'hubspotApi',
    sendQuery: true,
    specifyQuery: 'keypair',
    queryParameters: { parameters: [{ name: 'limit', value: '250' }] },
    options: {
      pagination: { pagination: {
        paginationMode: 'updateAParameterInEachRequest',
        parameters: { parameters: [{ type: 'qs', name: 'after', value: expr('{{ $response.body.paging && $response.body.paging.next ? $response.body.paging.next.after : "" }}') }] },
        paginationCompleteWhen: 'other',
        completeExpression: expr('{{ !($response.body.paging && $response.body.paging.next && $response.body.paging.next.after) }}'),
        limitPagesFetched: true,
        maxRequests: 200,
        requestInterval: 150,
      } },
      timeout: 60000,
    },
  } } });

const list802 = node({ type: 'n8n-nodes-base.httpRequest', version: 4.2, config: { name: 'HubSpot: list 802 branches', position: [700, 120],
  executeOnce: true, retryOnFail: true, maxTries: 3, waitBetweenTries: 5000, credentials: HS,
  parameters: {
    method: 'GET',
    url: 'https://api.hubapi.com/crm/v3/lists/802/memberships/join-order',
    authentication: 'predefinedCredentialType',
    nodeCredentialType: 'hubspotApi',
    sendQuery: true,
    specifyQuery: 'keypair',
    queryParameters: { parameters: [{ name: 'limit', value: '250' }] },
    options: {
      pagination: { pagination: {
        paginationMode: 'updateAParameterInEachRequest',
        parameters: { parameters: [{ type: 'qs', name: 'after', value: expr('{{ $response.body.paging && $response.body.paging.next ? $response.body.paging.next.after : "" }}') }] },
        paginationCompleteWhen: 'other',
        completeExpression: expr('{{ !($response.body.paging && $response.body.paging.next && $response.body.paging.next.after) }}'),
        limitPagesFetched: true,
        maxRequests: 200,
        requestInterval: 150,
      } },
      timeout: 60000,
    },
  } } });

const toBatches = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'to batches', position: [940, 120],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// Membership pages of both lists -> batches of 100 contact ids for the batch read.
const ids = new Set();
for (const nodeName of ['HubSpot: list 792 eComm', 'HubSpot: list 802 branches']) {
  for (const it of $(nodeName).all()) {
    for (const r of ((it.json || {}).results || [])) {
      const id = String((r || {}).recordId || '');
      if (/^\\d+$/.test(id)) ids.add(id);
    }
  }
}
const all = [...ids];
const batches = [];
for (let i = 0; i < all.length; i += 100) batches.push(all.slice(i, i + 100));
return batches.map((b, n) => ({ "batch": n + 1, "inputs": b.map((id) => ({ id })) }));
` } } });

const readContacts = node({ type: 'n8n-nodes-base.httpRequest', version: 4.2, config: { name: 'HubSpot: contacts batch read', position: [1180, 120],
  retryOnFail: true, maxTries: 3, waitBetweenTries: 5000, credentials: HS,
  parameters: {
    method: 'POST',
    url: 'https://api.hubapi.com/crm/v3/objects/contacts/batch/read',
    authentication: 'predefinedCredentialType',
    nodeCredentialType: 'hubspotApi',
    sendBody: true,
    specifyBody: 'json',
    jsonBody: expr('{{ JSON.stringify({ properties: ["firstname", "lastname", "email", "e_recent_order_eclipse_id", "e_recent_order_writer", "e_recent_ship_date", "asknicely_recent_survey_date", "asknicely_recent_survey_order"], inputs: $json.inputs }) }}'),
    options: { batching: { batch: { batchSize: 4, batchInterval: 1000 } }, timeout: 60000 },
  } } });

const toPages = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'to pages', position: [1420, 120],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// Members (both lists) + contact properties -> pages of 1,000 rows for
// nps_segment_members_upsert(). A contact HubSpot did not return (deleted or
// merged) is left out, so its open entries close in "mark left and check".
const clean = (s) => (s == null ? '' : String(s)).trim();
const props = new Map();
for (const it of $input.all()) {
  for (const c of ((it.json || {}).results || [])) if (c && c.id) props.set(String(c.id), c.properties || {});
}
const rows = [];
const counts = { '792': 0, '802': 0 };
const take = (nodeName, listId, segment) => {
  for (const it of $(nodeName).all()) {
    for (const r of ((it.json || {}).results || [])) {
      const id = String((r || {}).recordId || '');
      const p = props.get(id);
      if (!p) continue;
      counts[listId]++;
      rows.push({
        list_id: listId,
        segment,
        id,
        added: clean(r.membershipTimestamp),
        firstname: clean(p.firstname),
        lastname: clean(p.lastname),
        email: clean(p.email),
        order_id: clean(p.e_recent_order_eclipse_id),
        writer: clean(p.e_recent_order_writer),
        ship_date: clean(p.e_recent_ship_date),
        survey_sent: clean(p.asknicely_recent_survey_date),
        survey_order: clean(p.asknicely_recent_survey_order),
      });
    }
  }
};
take('HubSpot: list 792 eComm', '792', 'eComm');
take('HubSpot: list 802 branches', '802', 'branches');
if (!rows.length) return [];
const runId = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const pages = [];
for (let i = 0; i < rows.length; i += 1000) pages.push(rows.slice(i, i + 1000));
return pages.map((pg, n) => ({
  "run_id": runId,
  "page": n + 1,
  "pages": pages.length,
  "seen_792": counts['792'],
  "seen_802": counts['802'],
  "results": pg,
}));
` } } });

const upsert = node({ type: 'n8n-nodes-base.postgres', version: 2.6, config: { name: 'upsert nps_segment_members', position: [1660, 120], credentials: PG,
  parameters: { operation: 'executeQuery', query: "=-- One page of members (dollar-quoted JSON, tag $npsrows$).\nSELECT {{ $json.page }} AS page, nps_segment_members_upsert($npsrows${{ JSON.stringify($json.results) }}$npsrows$::jsonb, '{{ $json.run_id }}') AS rows_written;", options: {} } } });

const finish = node({ type: 'n8n-nodes-base.postgres', version: 2.6, config: { name: 'mark left and check', position: [1900, 120], credentials: PG, executeOnce: true,
  parameters: { operation: 'executeQuery', query: `-- Open entries this run did not see have left their segment: set left_at.
-- Per list, and only when this run saw at least half of that list's open
-- entries, so a short HubSpot answer can never close everyone. $1 = run id.
WITH seen AS (
  SELECT list_id, count(*) AS n FROM nps_segment_members WHERE last_run = $1 GROUP BY list_id
),
opened AS (
  SELECT list_id, count(*) AS n FROM nps_segment_members WHERE left_at IS NULL GROUP BY list_id
),
gone AS (
  UPDATE nps_segment_members m SET left_at = now()
  FROM seen s JOIN opened o USING (list_id)
  WHERE m.list_id = s.list_id AND m.left_at IS NULL AND m.last_run IS DISTINCT FROM $1
    AND s.n * 2 >= o.n
  RETURNING 1
)
SELECT
  (SELECT coalesce(json_object_agg(list_id, n), '{}'::json) FROM seen) AS seen_this_run,
  (SELECT count(*) FROM gone) AS left_now,
  (SELECT count(*) FROM nps_segment_members WHERE last_run = $1 AND survey_sent_at IS NOT NULL) AS with_survey_date,
  (SELECT max(survey_sent_at) FROM nps_segment_members) AS last_survey_sent;
`,
    options: { queryReplacement: expr("{{ [ $('to pages').first().json.run_id ] }}") } } } });

export default workflow('nps-survey-sync', 'nps survey sync')
  .add(runSetup).to(setup).to(list792).to(list802).to(toBatches).to(readContacts).to(toPages).to(upsert).to(finish)
  .add(hourly).to(list792);
