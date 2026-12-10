Audit run 2026-12-10 (read-only, nothing changed). HubSpot-triggered webhooks go off the week of 2026-12-14, except the Lost/cancel path. Spot-checked by hand: execution 467239 Read token 15,410 ms; update-po and cancel-order call "Trigger HubSpot deal sync" before Respond; contact-update has no Eclipse node.

# Fairbank webtool speed and consolidation audit (read-only)

Scope: 115 workflows on the Fairbank n8n (about 75 active), 58 webtool webhook flows, plus the pages in docs/. Nothing was changed. The timings come from retained executions. update-po, update-bid, contact-update, contact-create and admin user-update have no retained runs, so their timings are inferred.

## 1. Headline: where the time goes today

- **Code nodes sometimes freeze for 6 to 15 s.** Examples:
  - customer-update 467239: Read token 15,410 ms, on a single disqualified_reason edit that took 17.5 s in total.
  - customer-update 468051: Read token 6,617 ms.
  - refresh 468661: Read token 13,227 ms.
  - auth/refresh 470091: Read token 11,002 ms.
  - customer-emails 468853: Validate 15,117 ms.
  - reports 470092: Validate 10,933 ms.
  - These nodes normally take 8 to 60 ms. Every stall found overlaps the processing phase of hs contacts sync CoD2JFx22F6Qm2bA (for example 468818, 470071, 467995). The cause is likely but not proven.
- **Order writes wait for a full HubSpot deal sync before answering.** update-po, update-bid, cancel-order and pick-up-now call update-hs-deal (MOTHOBoSFdinNgyP, which only answers after its last node) before Respond. The smallest retained runs of that sync took 4.0 s (469608), 4.1 s (469466) and 5.2 s (469616). That is the likely extra wait on a one-field PO edit (inferred). update-bid also waits for the "Deal Updated → Update Quote" sub-workflow.
- **Single-property customer saves do reads they never use.**
  - 468110 (stage edit, 926 ms): HubSpot get company took 201 ms and the result was not used.
  - 466326 (phone edit): Eclipse get customer took 2,599 ms and its result was not used. The Eclipse update then took 2,924 ms.
- **After a save, the page reloads data it already has.**
  - Prospecting empties and reloads: 470227 5.2 s, 470172 5.3 s, 470117 4.5 s.
  - The Contacts tab reloads: usually 0.4 to 2.0 s, 470178 4.0 s.
  - The order reloads after a PO save: 470246 1.74 s, 470237 1.38 s.
- **Lookups repeat live on every call.**
  - customers list 470229: find user plus owners took 570 ms of 1,643 ms.
  - deals list 468453: find user, owners and deal stages took 1,203 ms of 3.58 s.
  - product history 462419: two paged HubSpot calls took 4.7 s of 6.26 s.

## 2. Quick wins (S effort, kept)

| # | Change | Where | Time saved | Calls saved | Risk |
|---|---|---|---|---|---|
| 1 | Answer the page right after the Eclipse write and change log comment, then run "Trigger HubSpot deal sync", Update Quote, Price records and closed lost after Respond, in the same execution. In pick-up-now, Respond goes after Note print. | update-po SBud8rwAmHXeNq5T, update-bid bT5AU8qHTdZ7aWiT, cancel-order t9cMyVLwlnagtfce, pick-up-now S7JTSa6TR0zz3963. Page: app.js:6743 (reopenAfterSave), 6920 | Estimated 4 to 6 s per order edit, cancel or invoice, plus the Update Quote time (not measured) and up to about 4 s of closed-lost retries | 0 (the work moves off the rep's wait) | Low to medium. The "HubSpot sync did not start" warning and the price_records and lost_reason_saved warnings are lost from the response, so failures go to error workflow 46Nq6SF5h75qB1RN. An immediate order reload may show the old HubSpot deal. Leave create-order as is, because the done screen needs hs_deal_id (app.js:6101). |
| 2 | Skip "HubSpot: get company" unless phones or emails changed. Skip "Eclipse: get customer" for phone edits; email edits keep it. | customer-update sDzx1mv1fUTvdv3V | Measured: 180 to 375 ms per plain-field save (467224, 467239, 468110) and 335 to 2,599 ms per phone save (468051, 466326) | 1 per save | Low. Nodes that reference $('Eclipse plan') must handle the case where it did not run (isExecuted or a stand-in Set node). Test one phone save. |
| 3 | contact-update: add an IF so "HubSpot: current phones" only runs when Decide.props has a phone. Remove "HubSpot: read contact" and build the warehouse row from the hs_contacts row that "Postgres: allowed" reads, plus the values just written. | contact-update MemHa2wVF86sV1W3 | Estimated 400 to 700 ms per plain edit and 200 to 350 ms per phone edit (no retained runs) | 2 HubSpot GETs per plain edit, 1 per phone edit | Low to medium. Primary-email swaps inside emails[] need care. Do not move the warehouse save after Respond. |
| 4 | After a contact edit or create, patch ct.list from d.contact instead of calling ctLoad. Fall back to ctLoad only when just {id} comes back with a warning. | app.js:12456 to 12461, 12348 to 12353 (and 12315 for link, if its response carries the row) | Measured: 0.4 to 2.0 s per save, up to 4 s (470178) | 1 contacts GET | Low. The contact-create and contact-link response shapes were not checked live. |
| 5 | For a PO, instructions or notes save, patch state.existing and state.header from data.changes, close the dialog, then reload the order in the background. Keep the full reload for bid, cancel and create. | app.js:6914 to 6935, 6743 to 6760 | Measured: 0.9 to 1.7 s per save (470246, 470237, 470256, 470251) | 1 order lookup | Low. state.existing must be updated so a quick second edit compares against the new values. The "saved at" text needs the local time. |
| 6 | Prospecting: after a save, repaint the row in place when the stage did not change. When it did change, move the row and refresh in the background without emptying the list. | app.js:15908 to 15916, 16273 to 16304 | Measured: 4.5 to 5.3 s of empty list per edit (470227, 470172, 470117) | 1 prospecting call per non-stage edit | Low |
| 7 | Clear only the affected caches after a POST. Order writes keep the full clear. customer-update clears prospecting and reports, plus that customer's lookup key only for phone or email edits. Contact writes clear only that company's contacts key. Comments, quote-pdf, send-quote, send-order-confirmation, admin user-update and route saves clear nothing. | app.js:653 to 672, 736 to 745 | Estimated 1.3 to 2 s on the next Orders tab, 0.4 to 4 s on the next Contacts tab, 4.5 to 5 s on the next Prospecting visit | Up to 4 to 6 GETs per non-order write | Low to medium. A missed scope shows data up to 5 minutes old. |
| 8 | Customer panel saves for plain fields (stage, industry, description, PH type): show the new value as soon as Save is clicked. Keep a "Saving..." marker and the leave-page guard (app.js:10900), and revert visibly if the save fails. Phones and emails keep the spinner (see section 6). | app.js:10913 to 10965 | Measured: 0.8 to 2.8 s typical, 7 to 17.5 s worst (467224, 467239, 468051), taken off the perceived wait | 0 | Medium. Auto-qualify and the Prospecting tab move still only happen after the answer. |
| 9 | Look up owners and users from the warehouse (hs_users joined to hs_owners, the "cache: owners" query) instead of live HubSpot find user and owners. Also cache deal stages. | customers list UA8kNlEbznoj2x26, deals list 9bYJRApdEU5meibv, customer-emails tf1qeZD4DodYo2i4, new-prospect 3rOUAOXEZ4Ci81tG, new-customer yDXVfQuRrVBdUjmB | Measured or estimated: about 0.28 s per customers list call (470229), 0.9 to 1.2 s per deals list load (468453, deal stages need a new cache), 0 to 0.3 s per customer-emails call (resolving names in the page would save the most), 350 to 500 ms per new prospect | 2 HubSpot calls per list call, 3 per deals list, 1 per emails call, 2 per new customer or prospect | Low. A brand-new rep appears up to 15 minutes late. Act-as keeps working because the query uses e_user_id. |
| 10 | Remove the duplicate token check (Read token, Has token?, Verify session). Read $json.jwtPayload and do the hub_id, iss and roles checks in one node, the same pattern already live in new-prospect and outlook db. auth-refresh keeps its own check, because its webhook has no jwtAuth. | customer-update, contact-update (verified live), contact-create (also fix "Postgres: log activity", which reads $('Verify session')), contact-link, contacts, customer purchases, admin dashboard, admin users list, admin user-update | About 30 to 650 ms per request (Check session took 8 ms in 466326 and 623 ms in 468051), and fewer nodes for a stall to land on | 3 nodes per request in 9 flows | Low. The in-flow 401 is already unreachable today. |
| 11 | cancel-order: connect Cancellable? straight to Eclipse: cancel. Move the change log read after Respond if the log still wants the printed flag. | cancel-order t9cMyVLwlnagtfce | Estimated 0.3 to 2.6 s per cancel, more when its retries fire | 1 Eclipse read (up to 3 tries) | Low |
| 12 | update-bid: set waitForSubWorkflow to false on "Deal Updated → Update Quote", or move it after Respond (covered by #1). Delete it only with your OK. | update-bid bT5AU8qHTdZ7aWiT | The full Update Quote run time on every bid update (not measured) | 0 to 1 sub-run | Low to medium. HubSpot quotes may still be opened by someone. |
| 13 | Use the browser's sessionStorage to cache the act-as user lookup per e_user_id for the session or 15 minutes. Clear it when act-as changes. | docs/auth.js:322 to 351 | Measured: 0.56 to 1.4 s per page or frame load (467452, 468689, 468663), admins only | 1 per page load | Low |
| 14 | loadBillTo: use the cached loadCustomerData instead of a plain getJson. | app.js:9058 to 9071 | 1.3 to 2 s when the panel already preloaded the customer (470239, 470215) | 1 customer lookup | Very low |
| 15 | For bill-to rows, start loadOrdersData(r.e_customer_id) at the same time as loadCustomerData instead of after it. | app.js:11163 to 11185, 9835 | Estimated 1.3 to 2 s off the Orders tab when opened quickly | 0 | Low. It is not verified that r.e_customer_id always equals the Eclipse bill-to id. |
| 16 | When a parent page opens an order frame and knows the customer id, warm loadCustomerData at the same moment. | app.js:14773, 13179 to 13189, 1249 to 1318 | Estimated up to 1.3 to 2 s from the Orders page, Outlook and product lookup. No gain from the customer panel. | 0 | Low. It is not verified that deal rows carry the bill-to id. |
| 17 | Cache the ship-via settings and the state and industry options in localStorage with a daily expiry, and refresh them in the background. Cache only the no-parameter options answer, not the per-company bill_to part. | app.js:2236 to 2265, 9036 to 9055, 10535 to 10548. Flows FK94eaRZKMITiSvc, RQblLRAxSNeOjfYR | 0.4 to 1.1 s per New customer form (98 runs, 0.41 to 1.21 s, 470098). Fewer executions overall. | 1 settings call and up to 2 HubSpot calls per page or frame load | Low. A new HubSpot option shows up the next day. The options flow's Shape node says it reads these on every open on purpose, so this needs your OK. |
| 18 | After adding a change log comment, add the line locally and refresh the log in the background. | app.js:4835 to 4857 | Estimated 0.5 to 1.5 s per comment (not measured) | 1 change log GET | Low |
| 19 | Rewrite the prospecting SQL so it uses a GROUP BY CTE (or a value precomputed in ph_refresh) instead of a min(order_date) subquery per company. Run EXPLAIN ANALYZE first. | prospecting bwYkkgaPficKtkTb, node Build | Not measured. At most part of the 3,565 ms "Postgres: prospecting" node in 470227 (owner=all). Less for "mine" views. | 0 | Low. Check that the metrics match before switching. |
| 20 | Treat an Eclipse 404 as final: write the order with how = 'not_found' so it stops coming back. | eclipse order bid flags es9XmLh3TnSAGjY4 (candidates, is_was_bid, save flags) | Background only: 50 to 135 s runs drop to seconds (468974, 470332, 468762) | About 9,000 Eclipse calls per hour | Low |
| 21 | Turn off saving of successful runs (keep errors) on background flows. Keep it on for webtool flows so their timings are kept. | es9X, CoD2, 7FkZ, MOTH, pLk4, b02i, GqRs, fNHZ, lzFl | No verified latency gain. Webtool run history is kept much longer for diagnosis. | 0 | Low |
| 22 | Spread the quarter-hour job start minutes apart (executive dash db, eclipse orders db at 55 s in 468737, hs customers sync, owners cache). Changing how often they run needs your OK. | Schedules listed in background | Not verified for users. It reduces peak load only. | 0 | Low |
| 23 | Retire "Used to be a Bid" after checking that the HubSpot branch of the bid flags flow covers the same deals. The rules differ slightly. | GqRs1LcV1iVdu1s9 vs es9XmLh3TnSAGjY4 | Background only | About 576 runs per day | Low to medium |
| 24 | outlook db POST: write the 4 settings rows in one INSERT ... ON CONFLICT ... RETURNING statement, and check admin in an IF on jwtPayload.roles. | outlook db S8xezHAa0hqBT7M2 | Estimated 50 to 300 ms, admin-only page | 4 queries become 1 | Low. Low priority. |
| 25 | Security, not speed: take the writer from jwtPayload.e_user_id (allow a value in the body only for act_as or admin roles), and apply the contacts-list roles rule to ?e_user_id=. | update-bid.json:41, 1491, 1593; update-po, cancel-order, pick-up-now, create-order; customers list, deals list, reports, prospecting | 0 | 0 | Low to medium. Act-as must keep working. Live versions were not checked against the repo. |

## 3. Bigger changes (M or L effort, kept)

| # | Change | Where | Time saved | Calls saved | Risk |
|---|---|---|---|---|---|
| B1 | Make hs contacts sync incremental: search on lastmodifieddate since the last run, plus one full sweep at night that keeps the archive marking. Move the row shaping into Postgres (a jsonb parameter to a plpgsql function) and drop the "to pages" and "patch pages" Code nodes. As a stopgap, run it hourly or outside working hours. | hs contacts sync CoD2JFx22F6Qm2bA | Likely removes the 6.6 to 15.1 s webhook stalls (cause not proven). Background runs drop from 4 to 8 min (468818 took 4 min 5 s) to seconds (estimated). | About 480 HubSpot calls per run, about 46,000 per day (estimated) | Medium. Deletes and merges must be caught by the nightly sweep. Also, run 468818 saw exactly 40,000 contacts, which equals the 400-page cap, so the current sync may be cutting off contacts (not verified). |
| B2 | After the duplicate token check is removed (#10), merge the remaining Code nodes in each write flow: Validate plus Eclipse plan, Decide plus Phones, and Shape replaced by a Set node or a Respond expression. | customer-update, contact-update, contact-create, admin user-update | Fewer places for a stall to land. The size of the reduction is not verified. | 0 | Low |
| B3 | Answer product order history from the warehouse (e_sorder_lines joined to e_sorders_v2, excluding e_sorders_deleted) instead of HubSpot "search lines" plus "read deals". The page never reads hs_deal_id. bill_to_name needs a join. | product lookup AapmJciRidB07Bpg; docs/product-lookup/app.js loadDeals | Up to about 4.7 s per open (462419: 2,151 + 2,557 ms of 6.26 s). The SQL time depends on a product_id index existing. | 2 paged HubSpot calls per open | Medium. It also removes HubSpot's 10,000-result cap. |
| B4 | One source for contact-create logic: reuse new-customer-contact/source.js. contact-create keeps HubSpot create and Respond inline, then calls the Eclipse step after Respond without waiting. | contact-create BPW30TOUEWBgC4de, new customer contact XayIsurOy8gQfOBf | 0 ms for the user | Replaces the HubSpot webhook path to HS Contact → E | Medium. Live graphs were not re-checked. |
| B5 | Eclipse write for contact edits and creates after Respond (see section 4). | contact-update, contact-create | 0 ms (correctness fix) | n/a | Medium |
| B6 | Repo layout and pull (see section 5). | n8n-flows/ | 0 | 0 | Low |

## 4. HubSpot webhook shutdown

**What stops happening:**
- **Webtool contact edits and creates stop reaching Eclipse.** contact-update MemHa2wVF86sV1W3 and contact-create BPW30TOUEWBgC4de have no Eclipse node. HS Contact → E I9jWXLGFRcSuTA7W only runs when HS Webhooks t9TNqTdFMs21sfBj calls it (handoff/flows-crm.md:200).
  - E Contacts → HS zzGNy7S3BG6oYV8K stays on and copies Eclipse phones into HubSpot all_phones, so a later Eclipse change could overwrite a webtool edit that never reached Eclipse.
  - Fix: call HS Contact → E after Respond with waitForSubWorkflow false, passing {objectId, propertyName}. It uses e_contact_id and its error path already creates a HubSpot task.
  - Its create branch only runs when create_in_eclipse is yes, so contact-create must pass that or have its own create step.
- **The Lost-to-cancel step lives behind HS Webhooks.** It is the "Stage is Lost/Cancel" branch of HS Deal → E lT8zzFaOFdR9Vyri, reachable only through HS Webhooks, so HS Webhooks cannot simply be switched off. Keep only the deal dealstage subscription, either on a small dedicated flow or on HS Webhooks with every other subscription removed. Check HS Deal → E's unpublished draft before moving that branch.
- "cancelled - HubSpot → eclipse" was not found by name. It is most likely this branch (inferred).
- Company, deal and line edits made in HubSpot itself, including the iOS app (467118), stop syncing to Eclipse. This is intended.
- update-bid still calls "Deal Updated → Update Quote" qUK6790gaYNOjFRK, a HubSpot-side quote sync. That flow is not readable through MCP.

**Not affected:**
- update-hs-deal is an internal webhook and stays.
- Delete HS Deal/Lines is called by E Deals → HS, which is Eclipse-triggered.
- Associate Deal email to Contact b02ia9oC4TlvRujU and Used to be a Bid GqRs1LcV1iVdu1s9 use HubSpot polling triggers, not webhooks. This contradicts the inventory note that Associate Deal stops at the cutoff.

**Echo work that goes away, and guards:**
- HS Line → E runs after each 5-minute E Deals → HS cycle and does nothing. 466109 dropped a line_item.deletion with changeSource ASSOCIATIONS.
- HS Contact → E writes e_contact_id back to HubSpot, which likely triggers a second run (468753 and 468754, 467272 and 467273; inferred from timing).
- customer-update already writes Eclipse first, so the HS Customer → E echo is unnecessary.
- cancel-order's "HubSpot: closed lost" write (repo lines 395 and 540) matches HS Deal → E's cancel rule. The dealstage flow that stays on should skip events whose changeSource is the integration, or orders that are already Cancelled, so a webtool cancel does not cancel the same order in Eclipse a second time.
- The existing echo guards inside the HS * → E flows could not be read, and can be removed when those flows retire.

## 5. Flow cleanup

**Target layout for n8n-flows/:**
- **live/**: the source of truth, filled by tools/pull.py (read-only GET). n8n-flows/live/ does not exist yet, because pull.py has never been run; it needs an API key (HANDOFF.md:69). Add a diff check between live/ and src/ builds.
- **src/<flow>/**: source plus build script, only for generated flows (new-customer-contact, quote-pdf, prospecting, sales-summary, and the contact-* flows once they move to lib/).
- **lib/**: shared snippets inlined by the build scripts. No sub-workflows.
  - session-check.js: one claims check, replacing the deny() helper's 4 variants.
  - phones.js: splitExt (12 copies), phoneE164 (11), phoneDisplay (9), phoneKey, readPhones, cleanLabel. Use customer-update's ×✕✖ rule, which the contact flows lack.
  - order-id.js: parseId (4 identical copies).
  - owners.sql: the hs_users joined to hs_owners query.
- **archive/**:
  - The 30 ops.json files, once pull.py confirms they are applied. Confirmed applied so far: contact-update-all-phones, customer-update-auto-qualify, disqualified-reason.
  - v1-inventory-lookup.json and v1-place-order.json.
  - create-quote.json (rKtgRCgpcqfC4uF9) and quote-lookup.json (19VIdJfegfHuaqBD); neither has a page caller.
  - backup-2026-10-19-before-hubspot-login.json.
  - stale-bids-duplicate.sdk.js, sync-quote-lines.json and hs-billto-shipto-from-eclipse.json; no live flow was found for these.
  - After the cutoff: hs-contact-to-e-all-phones.ops.json and deal-contact-ship-to.ops.json.

**Retire in n8n:**
- More than 25 inactive one-offs: My workflow 2 and 11 to 14, Shopify tests, retro, recon, probes.
- Used to be a Bid (after #23).
- Rename the old-named "Product Inquiry Tool Webhook" carefully, since product-lookup and order-placement app.js still call it.
- Fix the outlook-dash comments; the live path is e-order-placement/outlook.

**Consolidate:**
- One owner-lookup pattern (#9).
- One token-check pattern (#10).
- One contact-create source (B4).
- One set of phone helpers.

**Drift found:**
- contact-update.sdk.js is stale. Live has 19 nodes, including "HubSpot: current phones" and "Phones".
- auth-refresh.json is stale. Live has 16 nodes, including Read roles and Add roles; the repo has 14.
- contacts live has a "Customer search?" node that is not in contacts-list.sdk.js. It is not verified whether an ops file covers it.
- Unpublished drafts (versionId differs from activeVersionId): E Deals → HS, HS Deal → E, eclipse orders db.
- Node counts match the repo for update-bid (77), update-po (24), create-order (46), cancel-order (19), customer-update (20) and contact-create (16).
- 22 workflows are not readable through MCP, including HS Webhooks, Update Quote, UPS x3, Update HS * Daily, Price Class and invoice dates.

## 6. Considered and rejected (would slow users or break behaviour)

- **Drop the webtool's update-hs-deal call and rely on the 5-minute poll:** the deals list and order lookup would show stale deals, and the done screen would lose hs_deal_id. Move the call after Respond instead (#1).
- **Batch customer-panel edits into one save:** each field's confirmation would come later, and one Eclipse refusal would block unrelated fields.
- **Write HubSpot and Eclipse in parallel in customer-update:** E Customers → HS reverts HubSpot-only phones (401695). It saves 270 ms at most.
- **Skip Eclipse: get order in update-po:** that read is what refuses Invoice and Cancel generations and skips unchanged fields.
- **Show phone and email saves as saved before the answer:** Eclipse refuses some (418403), which would cause visible rollbacks.
- **Merge the change log into order lookup:** every order would wait for the change log before first paint.
- **One "customer bundle" endpoint:** every tab would wait for customer-emails (about 5 s, 470176).
- **Merge the Outlook boot loads:** settings and the user picker would wait for the dashboard query.
- **Deliver settings inside auth/refresh:** refresh is throttled to every 5 minutes and has stalled for 11 s (470091).
- **Merge customers list, prospecting, reports, outreach and executive into one flow:** they read different sources, and no call would get faster.
- **Combine contacts, customer-emails and prospecting into one request:** Contacts would wait for Emails, because one execution runs its nodes one at a time.
- **Fix admin dashboard paging:** there is no paging loop. The runs took 0.59 s (468492) and 2.45 s (462536).
- **Serve customer credit, terms and AR from the warehouse:** orders would be placed against stale credit.
- **Replace customer-emails with ms_emails:** ms_emails is a filtered, hourly copy, so emails would be missing or late.
- **Sub-workflows for auth, owners or phone formatting:** this adds an execution hop to every request.
- **One router workflow for all 58 webhooks:** loses per-endpoint isolation, with no speed gain.
- **Lower N8N_CONCURRENCY_PRODUCTION_LIMIT:** webtool requests would queue behind background runs. The 2026-12-01 attempt left 1,189 runs stuck.
- **Write the Eclipse contact before Respond:** adds about 0.9 s to every contact save (based on 468051).
- **Merge hs contacts sync, hs customers sync and the owners cache into one flow:** widens the heavy processing window and ties their failures together.
- **Compute the "used to be a bid" flag inside order writes:** adds an Eclipse read and a HubSpot update to the rep's wait.

## 7. Dropped by skeptic

- **Preconnect plus CORS preflight caching:** the preflight cost was never observed. Access-Control-Max-Age is unverified, and the preconnect gain is marginal.
- **Batch the product lookup price levels:** the serial background calls are intentional, there is no user gain, and they could arrive later.
- **Back off the sales outreach transcript polling:** long transcriptions would show later, which slows the user.
- **Run customer lookup in parallel inside n8n:** one execution runs its nodes one at a time, and Net terms? depends on Eclipse get customers. The inventory's "3 calls could run in parallel" is wrong for the same reason.
- **Run the admin users list in parallel and read owners from cache:** same sequential-execution flaw, and owners from cache is not faster (185 ms vs 293 ms).
- **Serve the Customers table from hs_customers:** the list would lose columns (industry, price class, home branch) and look stale after edits, for about 0.3 s gained.

## 8. Unverified items

- The root cause of the Code-node stalls: task runner, CPU, or hs contacts sync overlap. Check N8N_RUNNERS_MODE, N8N_RUNNERS_MAX_CONCURRENCY and EXECUTIONS_DATA_* over SSH.
- How long update-hs-deal takes for a single order from the webtool. No webtool-mode runs are retained.
- Timings for update-po, update-bid, cancel-order, pick-up-now, contact-update, contact-create and admin user-update. None are retained.
- Whether hs contacts sync is cut off at 40,000 contacts (468818). If it is, "mark archived" may hide real contacts.
- The response shapes of contact-create and contact-link, and the live graphs of contact-create and XayIsurOy8gQfOBf.
- Whether the HubSpot quote object, and so Update Quote qUK6790gaYNOjFRK, is still used.
- What HS Webhooks does inside, including any echo or changeSource filtering. It is not readable through MCP.
- Whether "cancelled - HubSpot → eclipse" is the Lost/Cancel branch of HS Deal → E.
- Whether e_sorder_lines.product_id is indexed, and whether e_sorder_lines has uom.
- Whether e_recent_order_email is in hs_customers.
- Whether deal rows carry the bill-to id (#16), and whether a bill-to row's r.e_customer_id always equals the Eclipse bill_to id (#15).
- Whether a deal stages cache table exists.
- The orphan status of stale-bids-duplicate.sdk.js, sync-quote-lines.json, hs-billto-shipto-from-eclipse.json and the backup file.
- Whether ops.json files beyond the three checked are applied live.
- Whether the live versions of the order-write flows match the repo on the writer-from-body issue (#25).
- That the customer-update emails path still works once Eclipse get customer is skipped for phone edits. Test one phone save.

Key files: /Users/riipen/Desktop/python/_profitpad/fairbank/fairbank-sales/docs/order-placement/app.js, /Users/riipen/Desktop/python/_profitpad/fairbank/fairbank-sales/docs/auth.js, /Users/riipen/Desktop/python/_profitpad/fairbank/fairbank-sales/n8n-flows/ (update-bid.json, update-po.json, cancel-order.json, pick-up-now.json, contact-update.sdk.js, contact-create.sdk.js, customer-update.json, auth-refresh.json, tools/pull.py), /Users/riipen/Desktop/python/_profitpad/fairbank/fairbank-sales/handoff/flows-crm.md:200, /Users/riipen/Desktop/python/_profitpad/fairbank/fairbank-sales/handoff/infrastructure.md
## Build, 2026-12-10 (on request: order writes answer first, incremental contacts sync, unused reads, reloads after a save)

**Published 2026-12-10 (on request: "Yes, publish all").** New active versions: update-po `764c53dd-a96b-4e13-951f-235604e277be`, update-bid `6ba9d285-2f28-413a-9034-b94ee9af7887`, cancel-order `7ac96390-f871-478d-9a31-6803f7fa0ef4`, pick-up-now `336aab9e-333f-40a0-84b0-4b5ffadad4f0`, customer-update `b796c153-32b4-4a90-8e18-02a6635a9bd8`, contact-update `1225a182-30dc-4740-820b-4230ba1a648d`, hs contacts sync `4b9f9f16-b514-414f-8b82-205709bf4d61`. The "Active (rollback)" column below is the version before. The 10:00 UTC full run of the old version (470416) was cancelled by the publish. **First incremental run checked:** 470810 (10:15 UTC) took 1.7 s (old full runs 3.5 to 8 min): `since_source` "newest hs_modified_at" (07:18 UTC), 46 contacts upserted, 0 archived, watermark saved (`next_since` 10:10:29 UTC), so the credential can write `fairbank_sales_settings`. Still to check: the first 2:07 AM Chicago sweep, and the order, customer and contact flows on real saves. Each change was reviewed against its draft by a separate agent; the review fixes are included. Nothing has been run against the drafts.

| Flow | Workflow | Before (rollback) | Ops files |
|---|---|---|---|
| update-po | `SBud8rwAmHXeNq5T` | `94ab1b73-c636-478e-afc5-575d63d3e986` | `archive/ops/update-po-respond-first.ops.json` |
| update-bid | `bT5AU8qHTdZ7aWiT` | `32b2d3d7-d838-459a-84d9-541cfc1b4977` | `archive/ops/update-bid-respond-first.ops.json`, `archive/ops/update-bid-set-continue.ops.json` |
| cancel-order | `t9cMyVLwlnagtfce` | `1daf2597-be2b-4c2e-a9e8-02d41cca71b3` | `archive/ops/cancel-order-respond-first.ops.json` |
| pick-up-now | `S7JTSa6TR0zz3963` | `7f5243ce-8aa8-4bd5-901a-5701e081a2e8` | `archive/ops/pick-up-now-respond-first.ops.json` |
| customer-update | `sDzx1mv1fUTvdv3V` | `25333e8b-70c6-4657-be2e-9ae42c726928` | `archive/ops/customer-update-skip-reads.ops.json` |
| contact-update | `MemHa2wVF86sV1W3` | `b8114c50-4e41-4078-bce1-d9d3119c3bec` | `archive/ops/contact-update-skip-reads.ops.json` |
| hs contacts sync | `CoD2JFx22F6Qm2bA` | `40951c54-4ec0-4967-af21-9e9d938f4144` | `archive/ops/hs-contacts-sync-incremental.ops.json`, `archive/ops/hs-contacts-sync-incremental-fixes.ops.json`, `hs-contacts-sync-incremental.sql` |

**Order writes (update-po, update-bid, cancel-order, pick-up-now).** New node `Respond (saved)` right after `Final` (pick-up-now: after the print outcome, `Final invoice`); `Trigger HubSpot deal sync` and everything that reads its answer run after it in the same execution (update-bid: `set` → `Deal Updated → Update Quote`, `Price records` → `HubSpot: price change records`; cancel-order: `HubSpot: closed lost`, which finds the deal by `e_sorder_id`, so it stays after the sync). The original `Respond` keeps the error and unchanged paths, which never sync. Success bodies lose `hs_deal_id`, `hubspot_sync`, `price_records` (bid) and `lost_reason_saved` (cancel); every other field and every error body is unchanged. The page treats the missing fields as no warning; the done screen (shown only when a reload fails) no longer has the HS Deal button. cancel-order: `Eclipse: change log`, `Check printed` and `Not printed?` removed (their result never blocked a cancel); `Cancellable?` goes straight to `Eclipse: cancel`. update-bid `set` now continues on error, so a failed sync no longer stops the price change records. Repo exports `update-po.json`, `update-bid.json`, `cancel-order.json`, `pick-up-now.json` updated to match. create-order untouched (its done screen needs `hs_deal_id`). Open: none of the four sets an error workflow, so a HubSpot failure after the answer shows only in that execution. Stale comment left in cancel-order `Check status` ("Check printed (next) ...").

**customer-update.** `Read token`, `Has token?`, `Verify session` removed (the Webhook's jwtAuth already checks the token); `Check session` reads `jwtPayload` (header decode fallback), checks hub_id 43793456 and iss fairbank-sales, outputs `{ ok, e_user_id, reqBody }`. New IF `Read company?` (only when `all_phones` or `email` changed) before `HubSpot: get company`; new IF `Read Eclipse?` (only for emails) before `Eclipse: get customer` (Eclipse's update merges phones itself). Response unchanged. `customer-update.json` updated. Existing, not changed: a save that changes both phones and emails sends only the emails to Eclipse.

**contact-update.** Same token change (`Check` reads `jwtPayload`, keeps the admin/exec rule). New IF `Phone edit?` so `HubSpot: current phones` runs only for phone edits. New IF `Read HubSpot?`: `HubSpot: read contact` now runs only for email edits (or a failed phones read); otherwise `Build row` builds the warehouse row from the `Postgres: allowed` row (now also returns title, emails, phones, all_phones) plus the values just written. Fields the edit did not touch then come from the warehouse copy until the next sync. Still no Eclipse step (see the shutdown gap above). `contact-update.sdk.js` is stale and was left alone.

**hs contacts sync.** Every 15 min: `read watermark` (row `hs_contacts_sync` in `fairbank_sales_settings`, created on the first run; without it, newest `hs_modified_at` minus 5 minutes) → `HubSpot: changed contacts` (search, `lastmodifieddate` GTE, ascending, 200 a page, up to the 10,000 window; a full window carries on next run from the last date read) → `any rows?` → the same email and new `HubSpot: contact companies` v4 batch reads → upsert → finish. Incremental runs never mark anything archived. `Nightly 2 AM` (runs 2:07 America/Chicago; workflow timezone set to America/Chicago) → `start full sweep` → the full list, page cap raised 400 → 2,000 (live runs saw exactly 40,000, the old cap); archive marking only after a sweep that read every page, by `last_seen_at` before the sweep start. A complete sweep sets the watermark to its start minus 5 minutes, so anything an incremental run wrote during the sweep is read again. An association batch that only reports "no associations" counts as empty. Setup SQL: none required (optional seed and check query in `hs-contacts-sync-incremental.sql`). Unverified: that the Postgres credential can write `fairbank_sales_settings`; search paging with a body `after`; how HubSpot answers a v4 batch where no id has links. Limits: link changes that do not touch `lastmodifieddate`, and deleted or merged contacts, wait for the nightly sweep. `hs-contacts-sync.sdk.js` is stale.

**Page (`docs/order-placement/app.js`; live only when `docs/` is pushed).**
- Update Order (PO, instructions, notes): `patchOrderFields()` takes the saved values from the answer into `state.existing`, the header and the loaded order, closes the dialog, then `quietReloadOrder()` reads the order behind it (no spinner; a field being retyped keeps its text; dropped if a later save started, `poSaveSeq`). Bid updates, convert, cancel, create and Pick Up Now still use `reopenAfterSave`.
- Change log comment: the line appears at once from the answer's `comment`, then `refreshChangeLog()` reads the log behind it. `loadChangeLog()` now drops an answer from a read that a newer one replaced.
- Contacts: `ctPatchRow()` merges the answer's row into `ct.last.list` after an edit or create; `ctLoad` only when the answer has no row. Link still reloads.
- Prospecting: a save that keeps the stage repaints the row in place; a stage change moves the row locally and refreshes quietly (`load(force, quiet)` never empties the list).
- `loadBillTo` uses the cached `loadCustomerData`.
- Cache clearing after a POST is scoped (`postJson(url, body, clear)`, `getCacheDrop`): contact create and link drop that company's contacts (plus Harvest answers); a contact edit drops every company's contacts; customer-update drops Prospecting and Harvest, and every customer lookup on phone or email edits; comments, quote PDF, send quote, send confirmation, admin user-update and route saves drop nothing; order writes and new customer or prospect keep the full clear.
- Checked with `node --check` only, not in a browser.

**Test after publishing** (real saves, by the user): one PO edit, bid update, cancel and Pick Up Now, each checking that the nodes after `Respond (saved)` ran; one plain-field, phone and email customer save; a name, phone and email contact edit; the first incremental contacts runs (seconds, `since_source` "saved" after the first) and the first 2:07 AM sweep (not capped, `seen_this_run` and `archived_now`); then the page items above at 320px and desktop.

### hs contacts sync full sweep through a HubSpot export (2026-12-10, on request: "run the full sync once, do it via an export")

Before this, the full sweep paged the contacts list endpoint (the old flow's method); it now uses the same CRM export as hs customers sync (`cqgb1t1fk4tKso0K`): `HubSpot: start export` (VIEW, CSV, CONTACT, internal names and values) → `Wait 15s` / `HubSpot: export status` loop (up to 80 polls, 3 tries each) → `download export` → `zip?` / `unzip` → `export files` (one item per CSV in the zip; the customers flow reads only the first file) → `read CSV` → `to pages` → the same association reads and upsert. `HubSpot: contacts` (list) removed. Both `Nightly 2 AM` (2:07 Chicago) and `Run setup and load` use it; the 15-minute incremental path is unchanged.
- Guards: `to pages` stops before writing if the CSV headers are not internal property names or any date is not ISO; contacts in a failed association batch are left out of the upsert (so their company links are kept) and the sweep counts as not complete; new `full sweep check` fails the run when a full sweep was not complete (nothing archived, watermark unchanged).
- `alternate_email` removed from the export properties: HubSpot refused it ("not a part of the object", run 471063, stopped before writing). The CRM search had ignored it silently, so it never held data.
- Ops: `n8n-flows/archive/ops/hs-contacts-sync-export.ops.json`, `-2`, `-3` (guards), `-4` (properties). Published, active `cf287ce5-e3bd-4d5e-af8a-fd6a48f7b3ef`.
- **Run once on request: execution 471067**, 10:37:45 to 10:41:44 UTC (4 min), 1 CSV file, **41,233 contacts** (the table had 40,219 before: the old list read stopped at its 40,000 cap), 0 archived, 13,699 with HubSpot emails (201,632 email links), 29,231 with no company, watermark set to 10:32:45 UTC, `full sweep check` passed.

### Consolidation round (2026-12-10, on request: "#1 and #4", shared helpers, repo cleanup)

**Published 2026-12-10 on the user's "Yes, publish all"** at the exact reviewed versions below ("Draft" is now the active version; "Active (rollback)" is the version before):

| Workflow | Id | Draft | Active (rollback) | What |
|---|---|---|---|---|
| contact-create | BPW30TOUEWBgC4de | 8e2c3926 | 0a43b081 | Eclipse contact created after Respond when the customer has an Eclipse id, e_contact_id / e_customer_ids written back, HubSpot task on error; session check from lib (token nodes removed) |
| contact-update | MemHa2wVF86sV1W3 | 4a2b5a97 | 1225a182 | Eclipse contact updated after Respond (only changed fields, only when e_contact_id is set), HubSpot task on error; Check / Decide / Phones use lib phones |
| new customer contact | XayIsurOy8gQfOBf | 6cf6eef7 | 6c2ac994 | Plan and Contact regenerated from the shared source |
| contact-link | 9N2n8dnnJvNaI9PV | 06742d8b | 2c8237a6 | lib session check |
| contacts | 6HHrcRukUoNyMkT0 | d962f66a | 6f9ecfa1 | lib session check |
| customer purchases | 5LB8EA4InYMEUnJE | 658f699a | c60cadce | lib session check |

**customer purchases, later the same day (2026-12-10, on request):** no Code nodes at all, active `0379af0a` (rollback `658f699a`). See `handoff/flows-crm.md`. The same pattern (IF node on `jwtPayload` instead of a session Code node, the query answering text, Respond sending it as is) would help other read-only GET flows whose answers are large.
| admin users list | o3Bs8lVlNzV65Jk6 | 4edf8359 | 8eb01850 | lib session check |
| admin user update | Sy6ilKGU1dxjIQ6r | feb2bde9 | 2f55d14d | lib session check |
| admin dashboard | xh5BU4ksQ85m8Ed2 | fa282c6c | 83243f93 | lib session check |
| customers list | UA8kNlEbznoj2x26 | 67ba0c9b | 675b6ae4 | owners from the warehouse (`cache: owners`) instead of 2 HubSpot calls |
| deals list | 9bYJRApdEU5meibv | 0001f5fa | 4ca349e8 | same owners change |
| customer update | sDzx1mv1fUTvdv3V | a6f400db | b796c153 | Validate / Eclipse body phone helpers from lib |

- **One source for contacts:** `n8n-flows/new-customer-contact/contact-lib.js` (shared contact rules, phones from `lib/phones.js`) and `contact-ops.js`; `node n8n-flows/new-customer-contact/build.js` regenerates `new-customer-contact.sdk.js` and the contact ops files. Ops order: contact-create-session then contact-create-eclipse; contact-update-eclipse then contact-update-shared-phones.
- **Shared helpers:** `n8n-flows/lib/` (session.js, phones.js, order-id.js, owners.sql, README.md) and `n8n-flows/tools/lib-sync.js` (`check` for drift, `ops` to sync marker blocks `// <lib:x>` / `-- <lib:x>`). Not yet converted: order flows' parseId, sync flows' phones, owner lookups in customer-emails / new-prospect / new-customer, contact-update's own `me` owner query and Check session.
- **create_in_eclipse:** webtool creates always create in Eclipse when the customer has an Eclipse id; the property is neither set nor read (setting it would make HS Contact -> E create a duplicate while webhooks are on). Prospects stay HubSpot only. Edits never create Eclipse contacts.
- **Behaviour changes:** phone extension marks × ✕ ✖ now accepted in contact flows; phones de-duped by phoneKey (+1 / leading + ignored); Eclipse phone format "613-222-0328"; new customer contact splits a picked contact's all_phones on newlines only; contact-update puts an edited `phone` first in Eclipse when all_phones was not sent; owners list order by id then name; a new rep shows in owner lists after the 15-minute owners cache refresh; the unreachable "No session token." 401 text is gone.
- **Until the HubSpot webhooks go off:** a webtool contact edit updates Eclipse twice (here and through HS Contact -> E), same data; the e_contact_id write-back fires one echo.
- **Unverified (needs real saves):** whether Eclipse replaces or merges a contact's phones / emails on update (a removed phone may stay in Eclipse); `e_customer_ids` separator (HS Contact -> E writes `,`, others `;`).
- **Tests after publish:** create a contact on a customer with an Eclipse id (same answer speed, Eclipse contact exists with labels, e_contact_id set, no duplicate); create on a prospect (no Eclipse); edit name / phones / email on a contact with e_contact_id and check Eclipse; edit one without (skipped); force a failure (HubSpot task, execution errored); New customer with a picked and a new contact; contact-link / contacts / purchases / admin pages with a valid and an expired session, rep gets 403 on admin; customers and deals lists owner names and "My customers"; customer update phones with extensions.

**Archive (#4): nothing archived by Claude.** 16 candidates have MCP access off and n8n keeps about 1 day of executions, so "unused for 30 days" could not be proven. The user is archiving them by hand from the list (My workflow 2, 11 to 14, Shopify tests, retro gl types, Retro update sorder property, changelog for shipdate issue, shipdate_issue, dupe deals, lines product sku, send outlook email, OLD Outlook emails -> HubSpot, update_salespeople, create quote rKtgRCgpcqfC4uF9, quote lookup 19VIdJfegfHuaqBD). Check before archiving: no Execute Workflow Trigger in dupe deals / lines product sku / OLD Outlook; Deal Updated -> Update Quote qUK6790gaYNOjFRK does not call the quote flows.

**Repo cleanup:** 40 applied ops files moved to `n8n-flows/archive/ops/`; v1-inventory-lookup.json, v1-place-order.json and backup-2026-10-19-before-hubspot-login.json to `n8n-flows/archive/` (see archive/README.md). Kept in place (live changed since, no ops file records it): outlook-settings-move, hs-contacts-sync-paged, customer-emails. `tools/pull.py` now reads the key from N8N_API_KEY or `~/.config/fairbank/n8n-api-key`; not run yet (no key on this machine). Side note: hs customers sync cqgb1t1fk4tKso0K has an unauthenticated GET webhook `newtab-start` that starts the incremental path; worth reviewing.
