# Outlook sync limits (workflow `HMLo9rwLW11HbiKv`), 2026-11-30

Read-only review. Nothing in n8n, Postgres or HubSpot was changed.

## Headline: the HubSpot branch is not connected

In the live version (`f357b271-4b75-4232-af39-2a2aba48f6af`, last updated 2026-10-23) no node feeds `upsert_emails`. `parse_emails` goes only to `build ms_emails upsert` (Postgres) and `set` (back to `loop`). Execution 408862 (2026-11-30 21:05 UTC) confirms it: `Split Out` has run data, `upsert_emails`, `upsert_contacts` and `associate_emails` have none. So each hour the sync writes emails to Postgres `ms_emails` (which the dashboard reads) and **writes nothing to HubSpot**. `track_tasks` is also unconnected. Not verified in HubSpot itself: the HubSpot connector available here points at a different portal (22691627), not Fairbank's (43793456).

## 1. Outlook fetch: 1,000 messages per mailbox per run

- `list_messages` has `returnAll` unset (false) and `top: 1000`, so it reads one page only (node type: "number of results per page (1-1000)"; paging only with Return All). No `orderBy`, so which 1,000 come back past that is unverified.
- `mailboxFolder` is unset, default `all`: Inbox, Sent Items, Drafts, Deleted Items and Junk are all read. Drafts are skipped in code; Deleted and Junk are not.
- Window is `receivedDateTime ge last_seen_at`, where `last_seen_at` is the newest eligible email already in `ms_emails` for that mailbox (else now minus 100 minutes). `ge` re-reads that last email every run, which is why every mailbox shows at least 1 email every hour. Graph setting `receivedDateTime` on sent items is assumed, unverified.
- Risk today: low. Busiest retained runs: 67 emails in total (406520) and 63 (404864) across 26 mailboxes, at most 6 emails and 10 contacts per mailbox. These are post-filter counts; raw fetched counts are not recorded.
- Fix: Return All on, `maxResults` 5000, `orderBy: receivedDateTime asc`, `mailboxFolder` excluding junk and deleted (or two calls: inbox and sent).

## 2. HubSpot batch limits (once reconnected)

- The node definition and `hs_n8n_node.md` describe automatic chunking for Fields-mode batch read and delete and association batches, but **not** for JSON-body `batchUpsert`. HubSpot allows 100 inputs per batch upsert, so more than 100 emails or contacts for one mailbox in one run would fail. Unverified whether the node splits it.
- `assocBatchCreateDefault`: "Maximum of 2000 inputs" per the node type, not described as chunked.
- Fix: chunk `hs_emails` and `contacts_to_upsert` to 100 in `parse_emails` (one item per chunk), and associations to 1,000.

## 3. Partial failure

No node has `onError` / continue settings, so a failure in one mailbox stops the run; later mailboxes in the loop wait for the next hour. Because the window starts at that mailbox's last stored email, unsynced mail is retried, not skipped. A batch that fails after the Postgres write would move `last_seen_at` past emails HubSpot never got.

## 4. Attachments

Not synced: `hasAttachments` is selected but unused. Syncing them needs a Get Message call with Include As File per email, upload to HubSpot Files, and `hs_attachment_ids` on the email.

## Retained history

Earliest execution n8n returns: 403341, 2026-11-29 09:05 UTC (37 runs, all success, none errored).
