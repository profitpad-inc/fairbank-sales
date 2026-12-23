# HANDOFF.md

Project handoff for the Fairbank sales site. This file is the short index: what the project is, how it is laid out, and where the details live. Since 2026-12-07 the details are split by area (the old single file was over 900KB and no session could read it whole).

## How to keep it current (see AGENTS.md)

- Every change to a page, flow, endpoint, payload or open question goes into the matching `handoff/` area file in the same session.
- Add a short dated entry at the top of [CHANGELOG.md](CHANGELOG.md) for each change (newest first), pointing at the area file.
- Change this index only when the layout, an area file or a project-wide fact changes.
- Area files are large; grep them or read the section you need rather than the whole file.

## Where things are documented

| File | Covers |
|---|---|
| [handoff/auth.md](handoff/auth.md) | `docs/auth.js`, HubSpot sign-in, session token, `PROTECTED` prefixes, installable web app |
| [handoff/order-placement.md](handoff/order-placement.md) | Style rules, site-wide front end (landing page, redirects, URL state, dropdowns), the order placement app, v1 archive |
| [handoff/pages.md](handoff/pages.md) | Product lookup, new customer, Customers, Orders, Users, Contacts, Sales Outreach pages |
| [handoff/outlook.md](handoff/outlook.md) | Outlook Sync page, `outlook db` flow (`e-order-placement/outlook`), hourly sync, `ms_emails` |
| [handoff/dashboards.md](handoff/dashboards.md) | Executive Dash, Project Harvest, Prospecting and NPS Surveys (flows and pages) |
| [handoff/sales-blitz.md](handoff/sales-blitz.md) | Sales Blitz route planner (flows and page) |
| [handoff/sales-blitz-feature-spec.md](handoff/sales-blitz-feature-spec.md) | Sales Blitz in plain terms: what it does, endpoints, dependencies, what a port to the ProfitPad CRM needs |
| [handoff/flows-orders.md](handoff/flows-orders.md) | n8n: auth, lookups, order and quote flows |
| [handoff/flows-crm.md](handoff/flows-crm.md) | n8n: customers, contacts, customer emails, deals, admin users, outreach, new customer, v1 flows |
| [handoff/database.md](handoff/database.md) | Postgres: login log, `fairbank_sales_settings`, Eclipse orders tables |
| [handoff/infrastructure.md](handoff/infrastructure.md) | Warehouse performance, n8n server settings |
| [handoff/todos.md](handoff/todos.md) | Unverified items and open TODOs |
| [handoff/speed-audit.md](handoff/speed-audit.md) | 2026-12-10 speed and consolidation audit: ranked findings, HubSpot webhook shutdown gaps, flow cleanup plan |
| [CHANGELOG.md](CHANGELOG.md) | Dated change notes, newest first |

Cross references written before the split ("see X above") may point to a section that is now in another area file; grep `handoff/` for the section name.

## What this is

A static GitHub Pages site (`/docs`) that replaces the HubSpot CMS pages on `sales.fairbankequipment.com`. Reps use it for product inquiry (pricing and stock) and order placement. Every HubSpot and Eclipse call goes through n8n webhooks on `n8n.fairbankequipment.com`. The original HubSpot app (deal-based CRM card plus two serverless functions) is symlinked at `eclipse-branch-selector/` for reference only. It is read-only.

## HubSpot → Eclipse flows: keep the cancellation one (2026-12-08, user)

Many HubSpot → Eclipse flows will probably be turned off, since the webtool now does what they did. **Do not turn off the "cancelled - HubSpot → eclipse" flow**: it is how a deal moved to Lost in HubSpot gets cancelled in Eclipse, and `stale bids: lost as duplicate` (see `handoff/flows-crm.md`) depends on it. Since 2026-12-10 that flow calls HS Deal → E (`lT8zzFaOFdR9Vyri`, whose "Stage is Lost/Cancel" branch is probably the flow meant) directly, so HS Deal → E itself must stay, even if HS Webhooks is switched off.

## AskNicely survey-sent properties on contacts (2026-12-17)

HubSpot's `asknicely_*` fields only record survey responses, so two contact properties were added in the `asknicely` group (portal 43793456) to record sends: `asknicely_recent_survey_date` (datetime / date, written as ISO 8601 UTC like `2026-01-20T12:34:56.000Z`) and `asknicely_recent_survey_order` (string / text, the ID of the order the survey was sent for). Backfilled 2026-12-17 from the AskNicely contacts export (`lastemailed`, `e_recent_order_eclipse_id_c`): 5,623 contacts updated by ID, 60 export rows unmatched (52 anonymized `privacy-…` entries), SMS-only addresses skipped, no contacts created; one-off workflow `y2KVwhYBkQ2O57jO`, archived. The export's `lastemailed` is fixed UTC-6 year-round (no DST), so add 6 hours to get UTC: confirmed against a survey email's Gmail receive time and against `asknicely_date` response times. Nothing keeps them current: AskNicely cannot push sends into HubSpot, so they are stale from 2026-12-17 on. The AskNicely API does list every send, though (tested 2026-12-18), so the NPS Surveys report now reads sends from the warehouse table `asknicely_sends`, filled daily by the `asknicely sends sync` flow, and not from these properties (see `handoff/dashboards.md`). They were created through `POST /crm/v3/properties/contacts` with the n8n credential "fairbank HubSpot ai mcp" (it has the schema write scope) from a one-off workflow, `xaFiiGqQp4yNWtBP`, now archived.

## Screen sizes to test (2026-12-08, on request)

Some reps use phones that show only **320 CSS px** of width. Dave's Samsung measured about 320 x 515 visible, likely with display zoom turned up. That is narrower than the usual 360 to 412. **Every UI check must include 320px wide**, as well as the usual phone width and desktop. At that size, check for no sideways page scroll (`document.documentElement.scrollWidth` equals the width), no clipped button labels, and that fixed bars don't cover the content. See "Existing order on a narrow phone" in `handoff/order-placement.md` for what broke at that width.

## Layout

```
docs/
  index.html                      redirect to order-placement (was product-inquiry until 2026-10-19)
  auth.js                         Sign in with HubSpot gate + session token on webhook calls (all pages); also adds the installable web app tags
  shared/manifest.webmanifest     web app manifest (home screen install, iOS and Android), icons in shared/icons/
  shared/table-export.js          CSV and Excel downloads made in the page, no library (Prospecting monthly reports, 2026-12-23)
  favicon.png
  product-inquiry/                old page (do not edit beyond the auth.js line); its content lives on as product-lookup's Product tab since 2026-12-08, nothing links here
  order-placement/                new keyboard-first order entry (plain page: index.html, styles.css, app.js)
                                  dropdown.js = ProfitPad CRM-style list for every <select>, loaded by every order-placement page and outlook-sync
                                  index.html = inline layout (default), strip under the focused line; side.html = same app, side panel;
                                  details.html = same app, a Details dialog per line
  archive/order-placement-v1/     port of the deal-based Branch Fulfillment card
  outlook-sync/                   Outlook Sync admin page (plain page: index.html, styles.css, index.js), webhook outlook-dash
  outlook-integration/            redirect to ../outlook-sync/ (old URL, moved 2026-12-09)
  product-lookup/                 Product Lookup (plain page: index.html, styles.css, app.js; reuses ../order-placement/styles.css), webhook e-order-placement/product-lookup; Product tab (default, since 2026-12-08) is the old product inquiry, webhook fairbank-product-inquiry
  order-placement/new-customer/   New customer / new ship-to form (index.html only; same ../app.js and ../styles.css, data-page="new-customer")
  order-placement/customers/      Customers table (index.html only; same ../app.js and ../styles.css, data-page="customers"), webhook e-order-placement/customers
  order-placement/orders/         Orders table, HubSpot deals (index.html only; same ../app.js and ../styles.css, data-page="deals"), webhook e-order-placement/deals
  order-placement/users/          Users (admins only; Dashboard and Users tabs; index.html only; same ../app.js and ../styles.css, data-page="users"), webhooks e-order-placement/admin/users, admin/user-update and admin/dashboard
  sales-outreach/                 Sales Outreach call list (plain page like product-lookup; reuses ../order-placement/styles.css), webhook sales-outreach/customers
  prospecting/                    Prospecting, HubSpot prospecting_stage tabs (index.html only; ../order-placement/app.js and styles.css, data-page="prospecting"), webhook e-order-placement/prospecting (live 2026-12-09)
  sales-blitz/                    Sales Blitz route planner, desktop only (index.html only; ../order-placement/app.js and styles.css, data-page="blitz"), webhooks e-order-placement/sales-blitz/route and .../legs, saved routes .../routes and .../route-save (table sales_blitz_routes)
  nps/                            NPS Surveys report (index.html, app.js, styles.css; plain page, no rail; URL only, not linked anywhere), webhook e-order-placement/nps-report (exec and admin); added 2026-12-17
n8n-flows/
  tools/pull.py                   read-only pull of live workflows into n8n-flows/live/ (GET only; needs N8N_API_KEY in the environment; drops pinData / staticData; skips any workflow that looks like it holds a secret, since the repo is public). Added 2026-12-07, not run yet (no key on this machine)
  live/                           output of tools/pull.py: the live copy of each workflow, by name; prefer it over the older hand-kept .json / .sdk.js / .ops.json files once it exists
  archive/                        repo-only copies kept for history (see archive/README.md):
    v1-inventory-lookup.json      POST e-order-placement/v1/inventory-lookup (live v1 flow stays, docs/archive/order-placement-v1 calls it)
    v1-place-order.json           POST e-order-placement/v1/place-order (same)
    backup-2026-10-19-before-hubspot-login.json   live workflow ids and versions before the webhook auth switch
    ops/                          update_workflow ops files confirmed applied to the live active versions (moved 2026-12-10)
  auth-hubspot.json               GET  e-order-placement/auth/hubspot   (HubSpot OAuth redirect URI, live workflow GwJbTHp6sQAN8EQT)
  auth-refresh.json               GET  e-order-placement/auth/refresh   (sliding 48 h session renewal, live workflow ySZs7NS0ka2Mvwnh)
  user-lookup.json                GET  e-order-placement/user
  customer-lookup.json            GET  e-order-placement/customer
  create-order.json               POST e-order-placement/create-order   (one generation per ship branch, custom lines as 15680; live workflow 7CTuJDaU94slnEH3, published 2026-10-19)
  order-lookup.json               GET  e-order-placement/order
  customer-orders.json            GET  e-order-placement/customer-orders
  order-changelog.json            GET  e-order-placement/order-changelog
  order-changelog-comment.json    POST e-order-placement/order-changelog-comment   (live workflow g1PF6YAlXQv4kdg9, JWT, published 2026-10-23, not run yet)
  quote-lookup.json               GET  e-order-placement/quote   (live workflow 19VIdJfegfHuaqBD; not in the auth-switch backup, so switch its webhook to JWT with the rest)
  create-quote.json               POST e-order-placement/create-quote   (live workflow rKtgRCgpcqfC4uF9, JWT, published 2026-10-19; first run 2026-10-30 failed on a HubSpot domain issue, since fixed)
  send-quote.json                 POST e-order-placement/send-quote     (live workflow eyoMa4yP92Y1ETTL, JWT, published 2026-10-19, not run yet)
  quote-pdf.json                  POST e-order-placement/quote-pdf      (quote PDF drawn on the server, uploaded to HubSpot Files, attached to the deal; GENERATED by quote-pdf/build-flow.js; not imported yet, 2026-11-27)
  quote-pdf/                      template.js (the quotation form as HTML, pasted into the flow's Build HTML node) and build-flow.js (writes quote-pdf.json)
  quote-renderer/                 Dockerfile + server.js: headless Chromium HTTP renderer (POST /pdf) for quote-pdf, runs beside n8n on n8n_net; README has the install steps
  order-placement-settings.json   GET  e-order-placement/settings  (ship_vias_by_branch for the page; live workflow FK94eaRZKMITiSvc, JWT, published 2026-11-04)
  fairbank-sales-settings.json    daily 5 AM: ship_vias_by_branch from Eclipse into fairbank_sales_settings; manual run also creates the table (live workflow NNUQPUAElqxiRTup, published 2026-11-04)
  sync-quote-lines.json           sub-workflow of the master HubSpot webhook flow (deal events): quote lines follow the deal's lines (added 2026-10-22, not imported yet)
  update-bid.json                 POST e-order-placement/update-bid     (header, branch moves, comments, custom lines, convert; live workflow bT5AU8qHTdZ7aWiT, published 2026-10-19)
  cancel-order.json               POST e-order-placement/cancel-order
  pick-up-now.json                POST e-order-placement/pick-up-now    (Pick Up Now: invoice, then print the ticket with Printer Format T; since 2026-12-02 invoice with printer_id prints in the same run; branch printing-on-demand; live workflow S7JTSa6TR0zz3963, published 2026-10-23, synced from live 2026-10-28)
  product-lookup.json             GET  e-order-placement/product-lookup   (HubSpot only; live workflow AapmJciRidB07Bpg, published 2026-10-23)
  new-customer-options.json       GET  e-order-placement/new-customer/options   (HubSpot state + industry options; live workflow RQblLRAxSNeOjfYR, published 2026-10-29)
  new-customer-check.json         GET  e-order-placement/new-customer/check     (Eclipse address validation + HubSpot duplicate search; live workflow qZiyflhaUi5mFvsO, published 2026-10-29)
  new-customer-address.json       GET  e-order-placement/new-customer/address   (Street address type-ahead, Google Places API (New); live workflow Nc2Y8HwEoIUvUETo, published 2026-10-30)
  new-customer-bill-tos.json      GET  e-order-placement/new-customer/bill-tos  (Bill to search, bill-tos only; live workflow fGvmKQcmto0NUdWB, published 2026-10-30)
  new-prospect.json               POST e-order-placement/new-prospect           (HubSpot company only, never Eclipse; live workflow 3rOUAOXEZ4Ci81tG, published 2026-11-27)
  new-customer.json               POST e-order-placement/new-customer           (Eclipse customer create, then HubSpot; live workflow yDXVfQuRrVBdUjmB, published 2026-10-29, never run)
  new-customer-contact.sdk.js     sub-workflow: one contact from New customer / New prospect (HubSpot upsert + Eclipse contact; workflow XayIsurOy8gQfOBf, 2026-12-09, NOT published; GENERATED by new-customer-contact/build.js from new-customer-contact/source.js)
  sales-outreach-get-customers.json  GET sales-outreach/customers   (Sales Outreach list, HubSpot only; live workflow pvONO9WOHyT3g5WN, published 2026-10-29)
  prospecting.json                GET  e-order-placement/prospecting   (Prospecting page; GENERATED by prospecting/build-flow.py from reports.json; prospecting/setup.sql adds hs_customers.prospecting_stage; live workflow bwYkkgaPficKtkTb, published 2026-12-09)
  sales-summary/                  setup.sql, summary.sql, purchases.sql, build.py (writes the two files below)
  sales-summary.sdk.js            daily: HubSpot company sales_summary, changed companies only (workflow PirTIXIjYk5QwnbE, 2026-12-09, NOT published; GENERATED)
  customer-purchases.sdk.js       GET  e-order-placement/customer-purchases   (panel Purchases tab; workflow 5LB8EA4InYMEUnJE, published 2026-12-10; GENERATED)
  customers-list.json             GET  e-order-placement/customers   (Customers table, HubSpot companies 100 a page; live workflow UA8kNlEbznoj2x26, published 2026-11-26)
  deals-list.json                 GET  e-order-placement/deals       (Orders table, HubSpot deals 100 a page; live workflow 9bYJRApdEU5meibv, published 2026-11-26)
  contact-create.sdk.js           POST e-order-placement/contact-create     (Contacts tab Create contact: HubSpot contact owned by the customer's owner, linked to the customer, plus the warehouse rows; live workflow BPW30TOUEWBgC4de, published 2026-12-08)
  contact-update.sdk.js           POST e-order-placement/contact-update     (Contacts tab edit pencil: changes name, title, first email, first phone in HubSpot, then rewrites the hs_contacts row; live workflow MemHa2wVF86sV1W3, published 2026-12-08)
  stale-bids-duplicate.sdk.js     daily: 6-month-old bids whose bill-to has a later order → Lost, Lost Reason Duplicate (HubSpot only; workflow 09DMxBwGy8i91mIf, created 2026-12-08, not published)
  admin-dashboard.sdk.js          GET  e-order-placement/admin/dashboard    (Users page Dashboard tab: webtool vs Eclipse counts per rep and month; admins only; workflow xh5BU4ksQ85m8Ed2, published 2026-12-08)
  webtool-created-by-property.sdk.js  one-off: HubSpot property webtool_created_by on deals, contacts, companies (Hx05KXUp1pQL3L7n, run 2026-12-08)
  admin-users-list.json           GET  e-order-placement/admin/users        (Users page: every HubSpot user + property options; admins only; live workflow o3Bs8lVlNzV65Jk6, published 2026-11-26)
  reports-to.sdk.js               GET  claude/reports-to                    (who someone reports to, by branch_region; Claude runs it manually via the n8n connector; workflow uflvX2desj4RFNF7, not published)
  nps-survey-sync.sdk.js          hourly: AskNicely survey segments (HubSpot lists 792, 802) into nps_segment_members (workflow hfHrotT6yF8XtzvP, published 2026-12-17)
  nps-report.sdk.js               GET  e-order-placement/nps-report   (NPS Surveys page; exec and admin; workflow PPo8rw9dB62ooKDo, published 2026-12-17)
  admin-user-update.json          POST e-order-placement/admin/user-update  (Users page: change one user's settings; admins only; live workflow Sy6ilKGU1dxjIQ6r, published 2026-11-26)
  eclipse_n8n_node.md, hs_n8n_node.md   custom node references
```

`product-inquiry` and `archive/order-placement-v1` use the HubSpot-module layout: an `index.html` loader fetches `module.html`, strips HubSpot template tags, then loads `module.js`, with styles in `module.css`. The `hide-header` snippet hides their "LocalHost" header on `profitpad-inc.github.io`. In `product-inquiry` (2026-10-27, on request, after the header showed on `sales.fairbankequipment.com`) the check is inverted: the header shows only when the hostname is `localhost` or `127.0.0.1` and is hidden everywhere else. Its tab title is now `Fairbank | Product Inquiry` (the "LocalHost" prefix is dropped everywhere). `archive/order-placement-v1` is unchanged.

`order-placement` is a normal web page: `index.html` holds the markup and loads `../auth.js`, `styles.css`, and `app.js` (deferred, mounts on `#app`). Do not convert it to the module layout.

