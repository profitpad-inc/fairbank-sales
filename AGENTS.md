# AGENTS.md

## Start here

Read [HANDOFF.md](HANDOFF.md) first. It is a short index: what this project does, how it is structured, and which `handoff/` area file holds the details for each part. Read only the area files the task needs (they are large; grep or read a section).

## Rules

- **Always update the handoff as you write.** Every change to a page, flow, endpoint, payload, or open question goes into the matching `handoff/<area>.md` file in the same session, not at the end, plus a short dated entry at the top of `CHANGELOG.md`. Change `HANDOFF.md` itself only when the layout or an area file changes.
- **Only use preview when the user explicitly mentions it** (user, 2026-10-19): you may serve `docs/` locally and check pages in the Browser pane. Never click Place, Update or Cancel there. UI checks always include a **320px-wide** viewport, because some reps' phones are that narrow (see "Screen sizes to test" in HANDOFF.md).
- **GET requests are allowed** for testing, for example with `curl`:
  - `https://n8n.fairbankequipment.com/webhook/e-order-placement/outlook?request=info` (also `settings`, `emails`; needs an admin's session token, 401 without, 403 for non-admins). Replaced the public `outlook-dash`, removed 2026-12-07.
  - `https://n8n.fairbankequipment.com/webhook/e-order-placement/user?e_user_id=...`
  - `https://n8n.fairbankequipment.com/webhook/e-order-placement/customer?e_customer_id=60623`
  - `https://n8n.fairbankequipment.com/webhook/e-order-placement/quote?e_sorder_id=S2735877.0001`
  - `https://n8n.fairbankequipment.com/webhook/sales-outreach/customers` (needs a session token; without one it answers 401)
  - `https://n8n.fairbankequipment.com/webhook/sales-outreach/transcript?id=<AssemblyAI transcript id>` (needs a session token). Its partner `sales-outreach/transcribe` is a POST, so it is off limits; test the AssemblyAI steps with a manual n8n run instead.
  - `https://n8n.fairbankequipment.com/webhook/e-order-placement/new-customer/options` and `.../new-customer/check?name=&address=&city=&state=&zip=` (need a session token), `.../new-customer/bill-tos?q=<text>`, and `.../new-customer/address?q=<text>` or `?place_id=<id>` (session token; each call is a billed Google Places request). Their partner `e-order-placement/new-customer` is a POST that creates a real Eclipse customer, so it is off limits.
  - `https://n8n.fairbankequipment.com/webhook/e-order-placement/customers?owner=all&q=<text>` (Customers table; needs a session token)
  - `https://n8n.fairbankequipment.com/webhook/e-order-placement/admin/users` (Users page; needs an admin's session token). Its partner `e-order-placement/admin/user-update` is a POST that writes HubSpot user settings, so it is off limits.
  - `https://n8n.fairbankequipment.com/webhook/e-order-placement/raw?e_sorder_id=S2678479.0002` or `?e_customer_id=60623` (raw Eclipse records for the Raw JSON links; read-only; needs an admin's session token, 403 otherwise)
  - `https://n8n.fairbankequipment.com/webhook/e-order-placement/reports?report=top&owner=all` (Project Harvest reports; read-only; needs a session token; `report` = top, new, leaky, equipment or parts)
  - `https://n8n.fairbankequipment.com/webhook/e-order-placement/executive?owner=all&region=all` (Executive Dash; read-only; needs a session token; `owner=mine|all`, `owner_id=<id>|none`, `region=all|plains|west|none`)
  - `https://n8n.fairbankequipment.com/webhook/e-order-placement/sales-blitz/route?points=lat,lng;lat,lng&width=5` and `.../sales-blitz/legs?points=lat,lng;lat,lng;...` (Sales Blitz; read-only; need a session token; each call is one or more billed Google Routes requests)
  - `https://n8n.fairbankequipment.com/webhook/e-order-placement/sales-blitz/routes` (saved routes list; needs a session token). With `?id=N` it also marks an assigned route as seen when its owner opens it, so prefer the plain list for testing. Its partner `e-order-placement/sales-blitz/route-save` is a POST that writes `sales_blitz_routes`, so it is off limits.
  - `https://n8n.fairbankequipment.com/webhook/fairbank-product-inquiry?...` (customer search: `e_customer_name=<text>`; `e_customer_id` alone does not work)
  - `https://n8n.fairbankequipment.com/webhook/e-order-placement/admin/dashboard?months=7` (Users page Dashboard tab; read-only; needs an admin's session token; about 20 s, it pages through HubSpot searches)
- `e-order-placement/reports` also takes `&contacts=none|some` (Top and All Customers, 2026-12-08).
- `https://n8n.fairbankequipment.com/webhook/e-order-placement/prospecting?stage=new&owner=all` (Prospecting page; read-only; needs a session token; `stage` = new, attempting, connected, nurture, prospect, customer or disqualified; added 2026-12-09; `&report=qualified|first_purchase` gives the monthly reports, with `&year=2025` or later, 2026-12-23)
- **Do not send POST, PUT, PATCH or DELETE requests** to any webhook. That includes `e-order-placement/contact-create` (creates a real HubSpot contact), `e-order-placement/contact-update` (changes a real HubSpot contact) and `e-order-placement/contact-link`. A POST to `e-order-placement/outlook` overwrites the live Outlook sync settings in production; a POST to `e-order-placement/*` or `update-hs-deal` writes to live Eclipse orders or HubSpot deals.
- Keep the existing navy and gold colour scheme, the Barlow and Barlow Condensed fonts, and the visual style unless the user asks otherwise.
- **On phones, tables become cards** (user, 2026-12-23: "any table should always do that on mobile"): under 768px show the shared `.fcu-cards` record cards (name, then a few label / value fields; `cuCardsHtml()` in `docs/order-placement/app.js`), with sorting in the Sort button, never a table that scrolls sideways.
- Don't ask me to commit/push, the user will say when they want to commit

## Where you can and can't write

- Yes: `n8n-flows/*`
- Yes: `docs/archive/order-placement-v1/*`
- Yes: `docs/order-placement/*`
- Yes: `docs/outlook-sync/*` (was `docs/outlook-integration/`, moved 2026-12-09, on request; that folder now holds only a redirect page)
- Yes: `docs/outlook-integration/index.html` (redirect to `../outlook-sync/`)
- Yes: `docs/product-lookup/*` (added 2026-10-23, on request)
- Yes: `docs/sales-outreach/*` (added 2026-10-29, on request)
- Yes: `docs/sales-blitz/*` (added 2026-12-03, on request)
- Yes: `docs/prospecting/*` (added 2026-12-09, on request: the new Prospecting page)
- Yes: `docs/nps/*` (added 2026-12-17, on request: the NPS Surveys report page)
- Yes: `docs/auth.js`, `README.md`, `HANDOFF.md`, `AGENTS.md`
- Yes: `handoff/*`, `CHANGELOG.md` (added 2026-12-07, when HANDOFF.md was split)
- Yes: `docs/shared/*` (added 2026-12-07, shared front-end scripts)
- One line only: the `auth.js` script tag in `docs/index.html` and `docs/product-inquiry/index.html`
- No: `eclipse-branch-selector/*` (symlink to the original HubSpot project, read-only reference)
- No: anything else in `docs/product-inquiry/*`
