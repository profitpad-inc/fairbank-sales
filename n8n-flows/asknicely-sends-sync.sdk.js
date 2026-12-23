import { workflow, node, trigger, expr } from '@n8n/workflow-sdk';

// asknicely sends sync (2026-12-18, on request: Chris wants the NPS page to
// show survey send dates, "Like on the NPS page", kept current by a daily
// pull). Read-only on AskNicely; writes only the warehouse table
// asknicely_sends. Nothing goes to HubSpot.
// Daily: every AskNicely survey send (sent, answered or not) from
// GET https://fairbank.asknice.ly/api/v1/responses/desc/50000/1/{since}/json/raw/sent
// (credential "Asknicely API", header X-apikey; tested 2026-12-18: since_time
// filters on the sent date). {since} is 30 days before the newest send
// already stored, so sends from the last 30 days are read again and their
// opened / answered times stay current; an empty table starts from the
// beginning (since 0). One row per AskNicely response_id.
// The manual "Run setup and load" always reloads the whole history (since 0;
// Chris, 2026-12-18: "Please go to the beginning"; it was 2026-11-01 before),
// so a new column gets filled for every stored send. The whole history was
// 6,664 sends from 2026-07-01, one page; to rows fails if it ever needs two.
// AskNicely's anonymised "Privacy User" sends (email "privacy", or
// "privacy-..."; Chris, 2026-12-18: "let's completely ignore the privacy
// user") are never stored: the upsert skips them and setup deletes any.
// 2026-12-18 (Chris: "map it to the HubSpot contacts via phone slash email
// ... it should be phone or email"): phone (AskNicely's phone_c, digits only)
// is stored so SMS sends can be matched to HubSpot contacts by phone; the
// match itself is done by the report (nps-report.sdk.js) against hs_contacts.
// 2026-12-23 (Chris: "can we also have it show the actual nps response text"):
// comment = what the customer wrote: AskNicely's comment, then the answers to
// its follow-up questions (ai_question_1_c, ai_question_2_c) when they say
// something else, one per line. Staff notes (note) are not read.
// Read by GET e-order-placement/nps-report (nps-report.sdk.js).

const PG = { postgres: { id: 'wiJjdZBJJ71KnbxL', name: 'fairbank warehouse' } };
const AN = { httpHeaderAuth: { id: 'bS653ItTfRL2oz13', name: 'Asknicely API' } };

const runSetup = trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'Run setup and load', position: [0, 0] } });
// 10:00 UTC daily (AskNicely's sends seen so far go out around 16:02 UTC, so
// a send shows the next morning).
const daily = trigger({ type: 'n8n-nodes-base.scheduleTrigger', version: 1.2, config: { name: 'Every day', position: [0, 220], parameters: { rule: { interval: [{ field: 'cronExpression', expression: '0 10 * * *' }] } } } });

const setup = node({ type: 'n8n-nodes-base.postgres', version: 2.6, config: { name: 'setup asknicely_sends', position: [220, 0], credentials: PG,
  parameters: { operation: 'executeQuery', query: `-- asknicely_sends: one row per AskNicely survey send (response_id). Safe to
-- re-run: CREATE IF NOT EXISTS and CREATE OR REPLACE only, nothing is dropped.
CREATE TABLE IF NOT EXISTS asknicely_sends (
  response_id TEXT PRIMARY KEY,
  contact_id TEXT,
  name TEXT,
  email TEXT,
  segment TEXT,
  segment_name TEXT,
  delivery_method TEXT,
  order_id TEXT,
  writer TEXT,
  sent_at TIMESTAMPTZ NOT NULL,
  opened_at TIMESTAMPTZ,
  responded_at TIMESTAMPTZ,
  answer INTEGER,
  phone TEXT,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS asknicely_sends_sent_idx ON asknicely_sends (sent_at);
CREATE INDEX IF NOT EXISTS asknicely_sends_email_idx ON asknicely_sends (email);
-- 2026-12-18: phone (digits only), for matching SMS sends to HubSpot contacts.
ALTER TABLE asknicely_sends ADD COLUMN IF NOT EXISTS phone TEXT;
-- 2026-12-23: comment, the customer's own words.
ALTER TABLE asknicely_sends ADD COLUMN IF NOT EXISTS comment TEXT;

-- One page of sends, shaped by the flow's "to rows" Code node:
-- [{ response_id, contact_id, name, email, segment_name, delivery_method,
--    order_id, writer, sent, opened, responded, answer, phone, comment }],
-- times as ISO UTC, phone digits only. A run that sends no comment keeps
-- the stored one.
-- segment: 'eComm' or 'branches' from AskNicely's segment name.
CREATE OR REPLACE FUNCTION asknicely_sends_upsert(rows JSONB)
RETURNS INTEGER LANGUAGE plpgsql AS $fn$
DECLARE n INTEGER := 0;
BEGIN
  INSERT INTO asknicely_sends (response_id, contact_id, name, email, segment, segment_name, delivery_method,
    order_id, writer, sent_at, opened_at, responded_at, answer, phone, comment, last_seen_at)
  SELECT r->>'response_id',
    NULLIF(btrim(r->>'contact_id'), ''),
    NULLIF(btrim(r->>'name'), ''),
    NULLIF(lower(btrim(r->>'email')), ''),
    CASE WHEN r->>'segment_name' ILIKE '%ecomm%' THEN 'eComm'
         WHEN r->>'segment_name' ILIKE '%branch%' THEN 'branches'
         ELSE NULLIF(btrim(r->>'segment_name'), '') END,
    NULLIF(btrim(r->>'segment_name'), ''),
    NULLIF(lower(btrim(r->>'delivery_method')), ''),
    NULLIF(btrim(r->>'order_id'), ''),
    NULLIF(upper(btrim(r->>'writer')), ''),
    (r->>'sent')::timestamptz,
    CASE WHEN coalesce(r->>'opened', '') ~ '^\\d{4}-' THEN (r->>'opened')::timestamptz END,
    CASE WHEN coalesce(r->>'responded', '') ~ '^\\d{4}-' THEN (r->>'responded')::timestamptz END,
    CASE WHEN coalesce(r->>'answer', '') ~ '^\\d+$' THEN (r->>'answer')::int END,
    NULLIF(regexp_replace(coalesce(r->>'phone', ''), '\\D', '', 'g'), ''),
    NULLIF(btrim(r->>'comment'), ''),
    now()
  FROM jsonb_array_elements(rows) r
  WHERE coalesce(r->>'response_id', '') <> '' AND coalesce(r->>'sent', '') ~ '^\\d{4}-'
    -- AskNicely's anonymised Privacy User: not stored.
    AND NOT (lower(btrim(coalesce(r->>'email', ''))) ~ '^privacy([-@.]|$)'
      OR lower(btrim(coalesce(r->>'name', ''))) = 'privacy user')
  ON CONFLICT (response_id) DO UPDATE SET
    contact_id = EXCLUDED.contact_id, name = EXCLUDED.name, email = EXCLUDED.email,
    segment = EXCLUDED.segment, segment_name = EXCLUDED.segment_name,
    delivery_method = EXCLUDED.delivery_method, order_id = EXCLUDED.order_id, writer = EXCLUDED.writer,
    sent_at = EXCLUDED.sent_at, opened_at = EXCLUDED.opened_at, responded_at = EXCLUDED.responded_at,
    answer = EXCLUDED.answer, phone = EXCLUDED.phone,
    comment = coalesce(EXCLUDED.comment, asknicely_sends.comment), last_seen_at = EXCLUDED.last_seen_at;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$fn$;

-- AskNicely's anonymised Privacy User (2026-12-18): drop any stored before
-- the upsert skipped it.
DELETE FROM asknicely_sends
WHERE lower(btrim(coalesce(email, ''))) ~ '^privacy([-@.]|$)' OR lower(btrim(coalesce(name, ''))) = 'privacy user';

-- since for the manual run: always the whole history (0).
SELECT now() AS setup_at, (SELECT count(*) FROM asknicely_sends) AS rows, 0::bigint AS since;
`, options: {} } } });

const since = node({ type: 'n8n-nodes-base.postgres', version: 2.6, config: { name: 'since', position: [460, 120], credentials: PG, executeOnce: true,
  parameters: { operation: 'executeQuery', query: `-- Unix seconds to read from: 30 days before the newest stored send, or
-- 0 (the whole history) when the table is empty.
SELECT coalesce(extract(epoch FROM max(sent_at) - interval '30 days')::bigint, 0) AS since
FROM asknicely_sends;
`, options: {} } } });

const pull = node({ type: 'n8n-nodes-base.httpRequest', version: 4.2, config: { name: 'AskNicely: sends', position: [700, 120], credentials: AN,
  executeOnce: true, retryOnFail: true, maxTries: 3, waitBetweenTries: 10000,
  parameters: {
    method: 'GET',
    url: expr('https://fairbank.asknice.ly/api/v1/responses/desc/50000/1/{{ $json.since }}/json/raw/sent'),
    authentication: 'genericCredentialType',
    genericAuthType: 'httpHeaderAuth',
    // Large answers may redirect (to S3 or /responses/check-request); the
    // docs ask for a long timeout and many redirects.
    options: { timeout: 600000, redirect: { redirect: { followRedirects: true, maxRedirects: 200 } } },
  } } });

const toRows = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'to rows', position: [940, 120],
  parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// AskNicely answer -> pages of 1,000 rows for asknicely_sends_upsert().
// Stops the run (an error, so n8n shows it failed) when AskNicely did not
// answer success, or when the answer has more than one page.
const b = $input.first().json || {};
if (b.success !== true && b.success !== 'true') throw new Error('AskNicely did not answer success: ' + JSON.stringify(b).slice(0, 300));
if (Number(b.totalpages || 1) > 1) throw new Error('AskNicely answer has ' + b.totalpages + ' pages; only page 1 is read.');
const clean = (s) => (s == null ? '' : String(s)).trim();
// AskNicely stores some text HTML-escaped, some of it twice (&amp;amp;).
const plain = (s) => {
  let t = clean(s);
  for (let i = 0; i < 3; i++) t = t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
  return t.replace(/\\r\\n?/g, '\\n').trim();
};
// What the customer wrote: the comment and the follow-up answers, each once,
// leaving out ones with no letter or digit in them (a lone comma).
const said = (r) => {
  const out = [];
  for (const v of [r.comment, r.ai_question_1_c, r.ai_question_2_c]) {
    const t = plain(v);
    if (/[\\p{L}\\p{N}\\p{Extended_Pictographic}]/u.test(t) && !out.includes(t)) out.push(t);
  }
  return out.join('\\n');
};
const iso = (v) => { const n = Number(v); return n > 0 ? new Date(n * 1000).toISOString() : ''; };
const rows = (Array.isArray(b.data) ? b.data : []).map((r) => ({
  response_id: clean(r.response_id),
  contact_id: clean(r.contact_id),
  name: clean(r.name),
  email: clean(r.email),
  segment_name: clean(r.segment),
  delivery_method: clean(r.deliverymethod),
  order_id: clean(r.e_recent_order_eclipse_id_c),
  writer: clean(r.e_recent_order_writer_c),
  sent: iso(r.sent),
  opened: iso(r.opened),
  responded: iso(r.responded),
  // -1 means not answered.
  answer: Number(r.answer) >= 0 && iso(r.responded) ? clean(r.answer) : '',
  phone: clean(r.phone_c).replace(/\\D/g, ''),
  comment: Number(r.answer) >= 0 && iso(r.responded) ? said(r) : '',
})).filter((r) => r.response_id && r.sent);
if (!rows.length) return [];
const pages = [];
for (let i = 0; i < rows.length; i += 1000) pages.push(rows.slice(i, i + 1000));
return pages.map((pg, n) => ({ "page": n + 1, "pages": pages.length, "total": Number(b.total || 0), "results": pg }));
` } } });

const upsert = node({ type: 'n8n-nodes-base.postgres', version: 2.6, config: { name: 'upsert asknicely_sends', position: [1180, 120], credentials: PG,
  parameters: { operation: 'executeQuery', query: "=-- One page of sends (dollar-quoted JSON, tag $anrows$).\nSELECT {{ $json.page }} AS page, asknicely_sends_upsert($anrows${{ JSON.stringify($json.results) }}$anrows$::jsonb) AS rows_written;", options: {} } } });

const check = node({ type: 'n8n-nodes-base.postgres', version: 2.6, config: { name: 'check', position: [1420, 120], credentials: PG, executeOnce: true,
  parameters: { operation: 'executeQuery', query: `SELECT count(*) AS rows, max(sent_at) AS last_sent,
  count(*) FILTER (WHERE last_seen_at > now() - interval '10 minutes') AS seen_this_run
FROM asknicely_sends;
`, options: {} } } });

export default workflow('asknicely-sends-sync', 'asknicely sends sync')
  .add(runSetup).to(setup).to(pull).to(toRows).to(upsert).to(check)
  .add(daily).to(since).to(pull);
