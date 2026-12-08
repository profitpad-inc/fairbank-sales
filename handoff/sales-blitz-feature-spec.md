# Sales Blitz: feature spec and dependencies

Written 2026-12-08 to carry the Sales Blitz route planner from the Fairbank sales site into the ProfitPad CRM. It describes what the feature does for a rep, how the Fairbank version is built, and every outside dependency it leans on. The build log with version ids, execution numbers and history is in [sales-blitz.md](sales-blitz.md); this file is the portable summary.

Nothing here has been checked against the ProfitPad CRM itself. The "Porting to the ProfitPad CRM" section lists what the CRM would need to provide, not what it already has.

## What it does

A rep says "I'm driving from here to here" and gets every customer and prospect along the way, a drive plan that visits the ones they pick, and Google Maps links to drive it.

1. **Pick the drive.** Click the map (first click is the start A, second the end B, later clicks are via points V1, V2...) or type in the search box, which finds both customers (by name) and street addresses (Google Places). Start, end and up to 8 via points, 10 in all. Pins drag; points can be removed or reordered in the list.
2. **See who is on the way.** The server asks Google for the drive, then returns every account within a chosen corridor width (2, 5, 20 or 50 miles either side) of the road, sorted by how far along the drive each sits. Customers who are not along the route are listed below them (top 1,500 by sales for the owners picked).
3. **Filter.** Owner (several at once, "My customers", "No owner"), All / Customers / Prospects, and a minimum sales amount (the larger of this year to date and last year full).
4. **Read the summary.** "You have N stops to make along the way (x customers, y prospects)", the cities passed through, and tiles: Stops, Straight drive (time and miles with no stops), With every stop, TY YTD and LY full sales of the ticked accounts. A stop is one street address, which may hold several accounts.
5. **Choose stops.** Every row starts ticked; untick the ones to skip. Dots on the map are coloured: gold customers, blue prospects, grey unticked. A row click pans the map; a dot click scrolls to its row and its popup can include or remove the stop.
6. **Plan the drive (Optimize).** A button sends the ticked stops to Google by street address. Google picks the best order, returns drive time and miles between each stop, and the real location of each address. The table renumbers to that order and shows the drive from the stop before. Never automatic on first load, because each plan is a billed Google request per 10 stops. Once optimized, adding or removing a point or ticking a stop re-plans on its own.
7. **Drag to reorder.** Rows can be dragged into the rep's own order; times are then asked again without reordering ("Your order"), with Optimize to hand it back to Google.
8. **Traffic.** No traffic (default), Leave now, or Leave at a date and time. With a departure set, the drive tile adds the arrival time (driving only, no time at stops).
9. **Drive it.** "Copy all links" builds Google Maps directions links of 10 places each (origin, 9 waypoints, destination), each starting where the last ended, in the planned order.
10. **Save and assign.** A rep saves routes for themselves (name, points, filters, ticks, order and the last plan, so reopening an optimized route costs no Google request). A manager assigns a route to a rep, which gives the rep their own editable copy marked "Assigned by"; the manager's route is untouched. The rep sees a "New" chip and a count on the Routes button (in the page only, no email). Routes have Active and Old (archived) tabs; only archived routes can be deleted.
11. **Fixes bad coordinates as a side effect.** When Google places a stop by its full street address more than 1 mile from the stored point, the corrected latitude and longitude are written back to the warehouse and to HubSpot (and to other accounts at the same address), after the answer has gone to the page.

Desktop only: under 768px the page shows a "built for a desktop screen" note. The URL keeps the drive (`pts`, `width`, `owner` / `owner_id`, `depart`, or `route=<id>` for a saved route), so a link reopens the same view.

## How the Fairbank version is built

```
Browser page (docs/sales-blitz/, code in docs/order-placement/app.js initSalesBlitz())
  | Google Maps JavaScript API (browser key, referrer-restricted)
  | session token on every call (docs/auth.js)
  v
n8n webhooks on n8n.fairbankequipment.com
  GET  e-order-placement/sales-blitz/route        corridor search      -> Google Routes + Postgres
  GET  e-order-placement/sales-blitz/legs         plan / optimize      -> Postgres + Google Routes, writes coords to Postgres + HubSpot
  GET  e-order-placement/sales-blitz/routes       saved routes list     -> Postgres (sales_blitz_routes)
  POST e-order-placement/sales-blitz/route-save   save/assign/archive   -> Postgres (sales_blitz_routes)
  GET  e-order-placement/new-customer/address     address type-ahead    -> Google Places (shared with New customer page)
  GET  e-order-placement/customers                customer type-ahead   -> Postgres (shared with Customers page)
  v
Postgres warehouse: hs_customers (HubSpot companies + coordinates), ph_revenue (sales), hs_owners, fairbank_sales_settings (roles), sales_blitz_routes
```

All business logic lives in the n8n Code nodes; the page only draws and filters.

### 1. Corridor search: `sales-blitz/route` ([n8n-flows/sales-blitz-route.json](../n8n-flows/sales-blitz-route.json))

- **In:** `points=lat,lng;lat,lng;...` (2 to 10), `width` (miles), owner filter (`owner=mine`, `owner_id=` comma list of ids, `none`, `mine`), `depart` (`now` or ISO UTC). `all=1` skips Google and returns the top customers by sales (for the "not along the route" list).
- **Steps:** Google Routes `computeRoutes` for the drive polyline (`TRAFFIC_UNAWARE`, or `TRAFFIC_AWARE` with a departure) → owner list → decode the polyline, cut it into up to 40 pieces, and put each piece's bounding box (padded by the width) into the SQL WHERE → query non-archived companies with coordinates and a street address, joined to sales → in code, flat-earth distance from each company to the nearest road segment, keep those within the width, `along_miles` for sort order, cap at 1,500 rows.
- **Out:** `{ route: { polyline, miles, seconds, legs }, rows, totals, capped, owners, my_owner_id, warnings }`. A row has HubSpot id, Eclipse customer id, name, kind (`prospect` when no Eclipse id), address, phone, lat/lng, owner, TY YTD, LY YTD, LY full, last order date, `off_route_miles`, `along_miles`.

### 2. Plan the drive: `sales-blitz/legs` ([n8n-flows/sales-blitz-legs.json](../n8n-flows/sales-blitz-legs.json))

- **In:** `points=a;b;...` (2 to 150, drive order). Each item is `lat,lng` (start, end, via point) or `h<HubSpot company id>` (a stop). `optimize=0` keeps the order sent. `depart` as above.
- **Steps:** read each stop's street address from the warehouse → cut the list at every via point and into Google requests of at most 10 stops between two fixed ends → send stops by street address (ZIP-centre coordinates when the street is empty or a PO box) with `optimizeWaypointOrder` → retry any request Google could not route once with ZIP-centre coordinates → stitch the legs, order and places together.
- **Out:** `{ order, legs: [{ seconds, miles }], places: [{ lat, lng, how, partial }], polylines, total_seconds, total_miles, zip_stops }`. `how` is `point`, `address` or `zip`; `partial` means Google matched only part of the address.
- **After the answer:** stops placed by full address and more than 1 mile from the stored point get the new coordinates in `hs_customers` (and other accounts at the same address) and in HubSpot (company batch update of `latitude` / `longitude`).
- **Limit to carry over:** Google orders stops only within one request, so a town with more than 10 stops is not ordered as a whole.

### 3. Saved routes: `sales-blitz/routes` and `sales-blitz/route-save`

- **Table `sales_blitz_routes`:** `route_id`, `owner_email`, `owner_name`, `name`, `data JSONB`, `assigned_by_email`, `assigned_by_name`, `assigned_at`, `source_route_id`, `seen_at`, `archived_at`, `deleted_at` (soft delete), created and updated timestamps.
- **`data` (version 1):** `{ v, points: [{ lat, lng, label, id }], width, who, kind, min, depart, on: [ticked ids], order, legs, legs_sig, legs_mode, stops, miles, seconds }`. `legs` is the whole plan answer; it is reused when the ticked stops still match `legs_sig` and the departure is not "Leave now". Sales figures are not saved; they load fresh on open, and accounts new to the corridor come unticked.
- **List (GET):** the caller's routes and, for managers, the copies they assigned to others with whether each has been opened. `?id=N` returns one route to its owner or its assigner, and marks an assigned route as seen when its owner opens it.
- **Save (POST, `action`):** `save` (insert or update own), `rename`, `archive`, `restore`, `delete` (archived only), `assign` (manager only: a copy for a HubSpot owner, looked up by owner id to get their email). Name 1 to 80 characters, at most 10 points, `data` under 300,000 characters.
- **Identity** is always the session token's email and name, never a request field.

## Dependencies

### External services

| Service | Used for | Where | Notes |
|---|---|---|---|
| Google Routes API (`routes.googleapis.com/directions/v2:computeRoutes`) | Drive polyline; stop order, legs and real stop locations | n8n route and legs flows, server key | Server key passed as a query parameter credential. At most 25 intermediate waypoints per request; over 10 is billed at a higher rate, hence batches of 10 (checked against Google's docs 2026-12-03). `optimizeWaypointOrder` is billed at a higher rate per Google's docs; `TRAFFIC_AWARE` is believed to be too (unverified). **Prices and free monthly amounts: unverified.** |
| Google Maps JavaScript API | The map, pins, dots, drive line | Browser, loaded only on this page | Needs its own browser key, HTTP-referrer restricted to the site's domain. Uses legacy `google.maps.Marker` because `AdvancedMarkerElement` needs a Map ID. |
| Google Places API (Autocomplete + Details) | Add a point by address; put a customer on the drive by its street address | Shared `new-customer/address` endpoint | Each call is a billed request; one Google session per pick. |
| Google Maps directions links | "Copy all links" | Browser, plain URLs | At most 9 waypoints per link (3 on mobile browsers) and 2,048 characters (Google's docs, checked 2026-12-03). |
| HubSpot | Source of companies, owners and coordinates; target of coordinate write-back | Warehouse sync flow; legs flow | Company properties `latitude`, `longitude`, address fields, `hubspot_owner_id`, `e_customer_id`. Batch update scope for companies is needed for write-back. What originally fills HubSpot's coordinates is unknown. |
| HubSpot OAuth sign-in | Who the rep is | `docs/auth.js` + n8n sign-in flow | Produces the session token below. |
| n8n | Every endpoint | `n8n.fairbankequipment.com` | Webhook nodes with a JWT credential; Code, IF, Postgres, HTTP Request and HubSpot nodes. |

### Data the feature needs

| Data | Source in Fairbank | Fields the feature reads |
|---|---|---|
| Accounts with coordinates | `hs_customers` (HubSpot companies synced every 15 minutes by `hs customers sync`), columns `latitude` / `longitude` filled from `props` by trigger `trg_hs_customers_latlng`, partial index `hs_customers_latlng_idx` | HubSpot id, Eclipse customer id (blank = prospect), name, bill-to / ship-to flag, Project Harvest type, address, address2, city, state, ZIP, phone, lat, lng, owner id, archived |
| Sales | `ph_revenue` (Project Harvest roll-up of Eclipse sales orders, refreshed every 15 minutes), joined the way `v_ph_accounts` does: bill-to roll-up when the company is a bill-to, else its ship-to revenue | TY YTD, LY YTD, LY full, last order date |
| Owners | `hs_owners` (and the reports flow's cached owner query) | owner id, name, email, archived |
| Roles | `roles` row of `fairbank_sales_settings`, also put in the session token as `roles` | `exec` = manager (can assign routes) |
| Saved routes | `sales_blitz_routes` (created by the save flow's manual "Set up table") | see above |

Data quality the feature depends on:
- Most stored coordinates are **ZIP-code centres**, not the building. The corridor search therefore only says who is in the general area; the plan step routes by street address, and the write-back slowly corrects the stored points. Before a drive is planned, the page fans dots out in a spiral around their ZIP centre so they do not stack.
- Accounts with no street address are left out. PO box addresses are routed to their ZIP centre. HubSpot's address line 2 is never sent to Google (it often holds a DBA name that breaks the lookup), except when line 1 has no digit and line 2 starts with one.
- About 123 HubSpot companies (2026-12-02) had an address but no latitude and never show on the map.

### Session and permissions

- Every call carries the session token (a JWT signed by n8n after HubSpot sign-in). It holds the rep's `email`, `name`, Eclipse user id and `roles`. Webhooks reject calls without it (401).
- "My customers" resolves the rep to their HubSpot owner id on the server.
- Managers are the `exec` role. A non-manager's assign is answered 400, not 403, because `auth.js` ends the session on 401 / 403.
- While an admin is acting as another rep, saving and assigning are switched off in the page (the server would save as the real login).
- For now the rail item is shown to one login only (BECCHR).

### Front-end pieces it reuses

- `docs/order-placement/app.js`: `initSalesBlitz()` plus shared helpers (`cuMapAddress()`, the owner picker `cuWhoHtml()`, `LUCIDE` icons).
- `docs/order-placement/dropdown.js`: custom dropdowns, including the multi-pick owner list.
- `docs/order-placement/rail.js`: the left rail, `FbRail.isExec()`.
- `docs/order-placement/styles.css`: the `fbz-` block (navy and gold, Barlow and Barlow Condensed).
- The Customers page (a customer's name opens it filtered to that customer) and the New customer address endpoint.

## Porting to the ProfitPad CRM

What the CRM would need to supply, mapped from the Fairbank pieces. Each item is a requirement, not a claim about what the CRM has today.

1. **Accounts table with coordinates.** Per account: id, name, customer or prospect, street address (one line), city, state, ZIP, owner, latitude, longitude, archived flag, and an index usable for a bounding-box query on lat / lng. If the CRM has no coordinates, geocode on import (Google Geocoding or similar; cost unverified) or accept ZIP centres and rely on the plan step's write-back.
2. **Sales per account.** This year to date, last year to date, last year full, last order date. Optional: without it, drop the sales filter, sales tiles and sales columns.
3. **Owners and the current user's owner id**, for "My customers" and the owner filter.
4. **A manager role**, for assigning routes.
5. **A routes table** with the columns above, keyed by user (email or user id), with soft delete and archive.
6. **Google Cloud project** with Routes API, Maps JavaScript API and Places API enabled; one server key (Routes, Places) kept on the server and one browser key (Maps JavaScript) restricted by referrer. Budget for the higher Routes rate when optimizing (and likely when using traffic, unverified).
7. **Four endpoints** with the same contracts (corridor search, plan, list routes, save routes). The n8n Code nodes are plain JavaScript and can be lifted into any backend: polyline decoding, corridor bounding boxes, point-to-segment distance, batching stops into requests of 10, stitching legs, and the coordinate write-back rule.
8. **Coordinate write-back target.** In Fairbank it is the warehouse and HubSpot; in the CRM it would be the account record itself. Decide whether to keep pushing to HubSpot.
9. **Address type-ahead** (Places Autocomplete + Details) and **customer type-ahead** endpoints, if the CRM does not already have them.

Open decisions for the port:
- Whether the CRM's account addresses are clean enough to route by (line 2 as DBA names was a real Fairbank problem).
- Whether saved routes should notify by email as well as in the page (Fairbank chose in the page only).
- Whether to keep the 1,500 row cap and the 150-stop plan limit.

## Known gaps in the Fairbank version

- The page has not been fully checked in a browser after the latest changes (saved routes, archive tabs, re-plan on tick).
- The legs flow's retry path (ZIP-centre fallback) has only been run against fake answers.
- Traffic with a departure time, multi-owner requests and saved routes have not been tried end to end with a real session token.
- Whether `optimizeWaypointOrder` is accepted together with `TRAFFIC_AWARE` is unverified.
- Something outside these flows may set HubSpot coordinates back to ZIP centres; unknown.
- The page still says other pins sit near their ZIP code's centre, even after write-back has corrected many.
