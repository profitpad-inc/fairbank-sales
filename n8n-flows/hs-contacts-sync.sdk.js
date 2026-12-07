import { workflow, node, trigger, expr } from '@n8n/workflow-sdk';

const PG = { postgres: { id: 'wiJjdZBJJ71KnbxL', name: 'fairbank warehouse' } };

const runSetup = trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'Run setup and load', position: [0, 0] } });
const every15 = trigger({ type: 'n8n-nodes-base.scheduleTrigger', version: 1.2, config: { name: 'Every 15 min', position: [0, 220], parameters: { rule: { interval: [{ field: 'minutes', minutesInterval: 15 }] } } } });

const setup = node({ type: 'n8n-nodes-base.postgres', version: 2.6, config: { name: 'setup hs_contacts', position: [220, 0], credentials: PG,
  parameters: { operation: 'executeQuery', query: "-- hs_contacts: one row per HubSpot contact (0-1), for the sales tool's Contacts\n-- tab and Contacts table (2026-12-07). Safe to re-run: CREATE IF NOT EXISTS and\n-- CREATE OR REPLACE only, nothing is dropped.\nCREATE TABLE IF NOT EXISTS hs_contacts (\n  hs_id TEXT PRIMARY KEY,\n  firstname TEXT,\n  lastname TEXT,\n  title TEXT,\n  emails TEXT[] NOT NULL DEFAULT '{}',\n  phones TEXT[] NOT NULL DEFAULT '{}',\n  owner_id TEXT,\n  email_count INTEGER NOT NULL DEFAULT 0,\n  hs_modified_at TIMESTAMPTZ,\n  search TEXT NOT NULL DEFAULT '',\n  archived BOOLEAN NOT NULL DEFAULT false,\n  last_run TEXT,\n  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()\n);\nCREATE INDEX IF NOT EXISTS hs_contacts_live_idx ON hs_contacts (archived);\n-- Contact -> company (HubSpot customer) links, any association type, deduped.\nCREATE TABLE IF NOT EXISTS hs_contact_companies (\n  contact_id TEXT NOT NULL,\n  company_id TEXT NOT NULL,\n  PRIMARY KEY (contact_id, company_id)\n);\nCREATE INDEX IF NOT EXISTS hs_contact_companies_company_idx ON hs_contact_companies (company_id);\n\n-- One page of contacts, already shaped by the flow's \"to pages\" Code node:\n-- [{ id, firstname, lastname, title, emails[], phones[], owner_id, modified,\n--    email_count, company_ids[], search }]. Replaces each contact's company links.\nCREATE OR REPLACE FUNCTION hs_contacts_upsert(rows JSONB, run TEXT)\nRETURNS INTEGER LANGUAGE plpgsql AS $fn$\nDECLARE n INTEGER := 0;\nBEGIN\n  INSERT INTO hs_contacts (hs_id, firstname, lastname, title, emails, phones, owner_id, email_count,\n    hs_modified_at, search, archived, last_run, last_seen_at)\n  SELECT r->>'id',\n    NULLIF(btrim(r->>'firstname'), ''),\n    NULLIF(btrim(r->>'lastname'), ''),\n    NULLIF(btrim(r->>'title'), ''),\n    coalesce(ARRAY(SELECT jsonb_array_elements_text(coalesce(r->'emails', '[]'::jsonb))), '{}'),\n    coalesce(ARRAY(SELECT jsonb_array_elements_text(coalesce(r->'phones', '[]'::jsonb))), '{}'),\n    NULLIF(btrim(r->>'owner_id'), ''),\n    coalesce((r->>'email_count')::int, 0),\n    CASE WHEN coalesce(r->>'modified', '') ~ '^\\d{4}-\\d{2}-\\d{2}T' THEN (r->>'modified')::timestamptz END,\n    coalesce(r->>'search', ''),\n    false, run, now()\n  FROM jsonb_array_elements(rows) r\n  WHERE coalesce(r->>'id', '') ~ '^\\d+$'\n  ON CONFLICT (hs_id) DO UPDATE SET\n    firstname = EXCLUDED.firstname, lastname = EXCLUDED.lastname, title = EXCLUDED.title,\n    emails = EXCLUDED.emails, phones = EXCLUDED.phones, owner_id = EXCLUDED.owner_id,\n    email_count = EXCLUDED.email_count, hs_modified_at = EXCLUDED.hs_modified_at,\n    search = EXCLUDED.search, archived = false, last_run = EXCLUDED.last_run, last_seen_at = EXCLUDED.last_seen_at;\n  GET DIAGNOSTICS n = ROW_COUNT;\n\n  DELETE FROM hs_contact_companies cc\n  USING jsonb_array_elements(rows) r\n  WHERE cc.contact_id = r->>'id';\n  INSERT INTO hs_contact_companies (contact_id, company_id)\n  SELECT DISTINCT r->>'id', c\n  FROM jsonb_array_elements(rows) r, jsonb_array_elements_text(coalesce(r->'company_ids', '[]'::jsonb)) c\n  WHERE coalesce(r->>'id', '') ~ '^\\d+$' AND c ~ '^\\d+$'\n  ON CONFLICT DO NOTHING;\n  RETURN n;\nEND\n$fn$;\n\nSELECT now() AS setup_at,\n  (SELECT count(*) FROM hs_contacts) AS hs_contacts,\n  (SELECT count(*) FROM hs_contact_companies) AS links;\n", options: {} } } });

const fetchContacts = node({ type: 'n8n-nodes-base.httpRequest', version: 4.2, config: { name: 'HubSpot: contacts', position: [460, 120],
  executeOnce: true, retryOnFail: true, maxTries: 3, waitBetweenTries: 5000,
  credentials: { hubspotApi: { id: 'sVf2mkwjVlflhBbV', name: 'Fairbank Webtool' } },
  parameters: {
    method: 'GET',
    url: 'https://api.hubapi.com/crm/v3/objects/contacts',
    authentication: 'predefinedCredentialType',
    nodeCredentialType: 'hubspotApi',
    sendQuery: true,
    specifyQuery: 'keypair',
    queryParameters: { parameters: [
      { name: 'limit', value: '100' },
      { name: 'properties', value: 'firstname,lastname,jobtitle,email,hs_additional_emails,alternate_email,phone,mobilephone,hubspot_owner_id,lastmodifieddate' },
      { name: 'associations', value: 'companies,emails' },
      { name: 'archived', value: 'false' },
    ] },
    options: {
      pagination: { pagination: {
        paginationMode: 'updateAParameterInEachRequest',
        parameters: { parameters: [{ type: 'qs', name: 'after', value: expr('{{ $response.body.paging && $response.body.paging.next ? $response.body.paging.next.after : "" }}') }] },
        paginationCompleteWhen: 'other',
        completeExpression: expr('{{ !($response.body.paging && $response.body.paging.next && $response.body.paging.next.after) }}'),
        limitPagesFetched: true,
        maxRequests: 400,
        requestInterval: 150,
      } },
      timeout: 60000,
    },
  } } });

const toPages = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'to pages', position: [700, 120],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: "// HubSpot contacts list pages (one item per page, with each contact's company\n// and email ids inline) -> pages of 1,000 rows for hs_contacts_upsert().\n// email_count = the contact's HubSpot email records (the same set the customer\n// panel's Emails tab reads for a contact).\nconst clean = (s) => (s == null ? '' : String(s)).trim();\nconst recs = [];\nfor (const it of $input.all()) {\n  const j = it.json || {};\n  if (Array.isArray(j.results)) recs.push(...j.results);\n  else if (j.id && j.properties) recs.push(j);\n}\nconst byId = new Map();\nfor (const c of recs) if (c && c.id) byId.set(String(c.id), c);\nconst assocIds = (a) => [...new Set(((a || {}).results || []).map((x) => String(x.id)).filter((x) => /^\\d+$/.test(x)))];\nlet paged = 0;\nconst pagedIds = [];\nconst rows = [];\nfor (const c of byId.values()) {\n  const p = c.properties || {};\n  const as = c.associations || {};\n  const emails = [];\n  const rawEmails = [p.email, ...clean(p.hs_additional_emails).split(/[;,\\s]+/), ...clean(p.alternate_email).split(/[;,\\s]+/)];\n  for (const e of rawEmails) {\n    const v = clean(e).toLowerCase();\n    if (v.includes('@') && !emails.includes(v)) emails.push(v);\n  }\n  const phones = [];\n  const seenDigits = new Set();\n  for (const ph of [p.phone, p.mobilephone]) {\n    const v = clean(ph);\n    const d = v.replace(/\\D/g, '');\n    if (!v || !d || seenDigits.has(d)) continue;\n    seenDigits.add(d);\n    phones.push(v);\n  }\n  const companyIds = assocIds(as.companies);\n  const emailIds = assocIds(as.emails);\n  if ((as.companies && as.companies.paging) || (as.emails && as.emails.paging)) {\n    paged++;\n    if (pagedIds.length < 20) pagedIds.push(String(c.id));\n  }\n  const search = [p.firstname, p.lastname, p.jobtitle, ...emails, ...phones].map(clean).filter(Boolean).join(' ').toLowerCase() +\n    ' ' + phones.map((x) => x.replace(/\\D/g, '')).join(' ');\n  rows.push({\n    id: String(c.id),\n    firstname: clean(p.firstname),\n    lastname: clean(p.lastname),\n    title: clean(p.jobtitle),\n    emails,\n    phones,\n    owner_id: clean(p.hubspot_owner_id),\n    modified: clean(p.lastmodifieddate),\n    email_count: emailIds.length,\n    company_ids: companyIds,\n    search,\n  });\n}\nif (!rows.length) return [];\nconst runId = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);\nconst pages = [];\nfor (let i = 0; i < rows.length; i += 1000) pages.push(rows.slice(i, i + 1000));\nreturn pages.map((pg, n) => ({\n  \"run_id\": runId,\n  \"page\": n + 1,\n  \"pages\": pages.length,\n  \"rows\": pg.length,\n  \"total\": rows.length,\n  \"assoc_paged\": paged,\n  \"assoc_paged_ids\": pagedIds,\n  \"results\": pg,\n}));\n" } } });

const upsert = node({ type: 'n8n-nodes-base.postgres', version: 2.6, config: { name: 'upsert hs_contacts', position: [940, 120], credentials: PG,
  parameters: { operation: 'executeQuery', query: "=-- One page of contacts (dollar-quoted JSON, tag $hsrows$).\nSELECT {{ $json.page }} AS page, hs_contacts_upsert($hsrows${{ JSON.stringify($json.results) }}$hsrows$::jsonb, '{{ $json.run_id }}') AS rows_written;", options: {} } } });

const finish = node({ type: 'n8n-nodes-base.postgres', version: 2.6, config: { name: 'mark archived and check', position: [1180, 120], credentials: PG, executeOnce: true,
  parameters: { operation: 'executeQuery', query: "-- Contacts not seen in this run are gone from HubSpot (deleted or merged): mark\n-- them archived. Only when this run saw at least half of the live contacts, so a\n-- short HubSpot answer can never archive everyone. $1 = run id.\nWITH seen AS (SELECT count(*) AS n FROM hs_contacts WHERE last_run = $1),\nlive AS (SELECT count(*) AS n FROM hs_contacts WHERE NOT archived),\narch AS (\n  UPDATE hs_contacts SET archived = true\n  WHERE NOT archived AND last_run IS DISTINCT FROM $1\n    AND (SELECT n FROM seen) * 2 >= (SELECT n FROM live)\n  RETURNING 1\n)\nSELECT\n  (SELECT n FROM seen) AS seen_this_run,\n  (SELECT count(*) FROM arch) AS archived_now,\n  (SELECT count(*) FROM hs_contacts k WHERE last_run = $1\n     AND NOT EXISTS (SELECT 1 FROM hs_contact_companies cc WHERE cc.contact_id = k.hs_id)) AS no_company,\n  (SELECT coalesce(sum(email_count), 0) FROM hs_contacts WHERE last_run = $1) AS email_links,\n  (SELECT count(*) FROM hs_contacts WHERE last_run = $1 AND email_count > 0) AS with_emails;\n",
    options: { queryReplacement: expr("{{ [ $('to pages').first().json.run_id ] }}") } } } });

export default workflow('hs-contacts-sync', 'hs contacts sync')
  .add(runSetup).to(setup).to(fetchContacts).to(toPages).to(upsert).to(finish)
  .add(every15).to(fetchContacts);
