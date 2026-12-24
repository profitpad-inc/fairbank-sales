-- Sales summary (2026-12-09): the two-line `sales_summary` HubSpot company property shown
-- above the Customer / Contacts / Emails tabs. Run daily by `sales summary: daily`
-- (n8n-flows/sales-summary.sdk.js). Read-only: returns only the companies whose summary
-- differs from what was last written (table sales_summary_state, see setup.sql).
--
-- Rules (user, 2026-12-09):
--   orders = booked generations (open, invoiced, delivered; no Bid, no Cancel) shipped to
--     OR billed to the company (user, 2026-12-10: "you'll also need to update the sales
--     summary", after Purchases began counting billed orders; was ship_to_id only, so a
--     bill-to whose orders sit on its ship-tos got "Orders are on its ship-tos");
--   "largest product" = highest unit price line, skipping $0 lines, the 33 Project Harvest
--     excluded products (freight, lump sums, misc), non-revenue GL codes and NOI-* misc
--     items; if the last order has no such line, its highest priced line is used;
--   Profiled (Qualified until 2026-12-23), no orders: "- Prospect profiled on Jan 1, 2026" / "- No orders yet";
--   other stages, no orders: "- <Stage>, created Jan 1, 2026" / "- Missing: address, email,
--     phone" (company's own fields, same as the page's hasAllContactInfo) or "- No orders yet";
--   product names drop Eclipse's "}WORD{" markers and the space before them, e.g. }IE{,
--     }MSDS{, }DATE{ (user, 2026-12-10: "remove ' }IE{' ... '}IE{'", then "Yes, strip
--     them" for the others).
-- "Today" is US/Eastern (HubSpot portal timezone).
-- $1 limit (0 = no limit), $2 hs_id ('all' = every company): for test runs.
WITH d AS MATERIALIZED (
  SELECT (now() AT TIME ZONE 'America/New_York')::date AS today
),
co AS MATERIALIZED (
  SELECT c.hs_id, btrim(c.e_customer_id) AS e_customer_id, c.prospecting_stage AS stage,
    (c.hs_created_at AT TIME ZONE 'America/New_York')::date AS created,
    CASE WHEN NULLIF(btrim(c.props->>'date_prospect_became_qualified'), '') IS NOT NULL
      THEN left(btrim(c.props->>'date_prospect_became_qualified'), 10)::date END AS qualified,
    NULLIF(btrim(coalesce(c.address, '')), '') IS NOT NULL AS has_address,
    NULLIF(btrim(coalesce(c.props->>'email', '')), '') IS NOT NULL AS has_email,
    (NULLIF(btrim(coalesce(c.props->>'all_phones', '')), '') IS NOT NULL
      OR NULLIF(btrim(coalesce(c.phone, '')), '') IS NOT NULL) AS has_phone
  FROM hs_customers c
  WHERE NOT c.archived
    AND (coalesce($2::text, 'all') = 'all' OR c.hs_id = $2::text)
),
booked AS MATERIALIZED (
  SELECT o.e_sorder_id, btrim(o.ship_to_id) AS ship_to_id, btrim(o.bill_to_id) AS bill_to_id, o.order_date
  FROM e_sorders_v2 o
  WHERE o.order_date IS NOT NULL
    AND lower(o.status) IN ('invoice', 'payment', 'delivered', 'callwhenavailable', 'callwhencomplete',
      'callwhenspecified', 'shipitemcomplete', 'shipwhenavailable', 'shipwhencomplete', 'shipwhenspecified',
      'pickupnow', 'direct')
    AND NOT EXISTS (SELECT 1 FROM e_sorders_deleted x WHERE x.e_sorder_id = o.e_sorder_id)
),
-- Each order counts for its ship-to and, when different, its bill-to (column cust).
lines AS MATERIALIZED (
  SELECT k.cust, b.order_date, l.price, l.ext_price, l.e_sorder_id, l.line_id, n.txt AS descr,
    (coalesce(l.price, 0) > 0
      AND (l.product_id IS NULL OR l.product_id NOT IN (10508, 71443, 86798, 144109, 88318, 99744, 15500, 17752,
        15675, 17736, 28643, 21899, 102140, 68436, 144728, 57000, 13406, 63062, 15680, 73096, 60512, 29472, 143798,
        15676, 21732, 17657, 49809, 144537, 25397, 144536, 144535, 144534, 144533))
      AND e_gl_bucket(p.gl_type) IS DISTINCT FROM 'non_revenue'
      AND upper(n.txt) NOT LIKE 'NOI-%'
      AND upper(n.txt) NOT LIKE '%RESTOCKING FEE%') AS counts
  FROM booked b
  JOIN e_sorder_lines l ON l.e_sorder_id = b.e_sorder_id
  LEFT JOIN e_products p ON p.product_id = l.product_id
  CROSS JOIN LATERAL (SELECT btrim(coalesce(NULLIF(btrim(l.description), ''), p.description, '')) AS txt) n
  CROSS JOIN LATERAL (VALUES (b.ship_to_id),
    (CASE WHEN b.bill_to_id IS DISTINCT FROM b.ship_to_id THEN b.bill_to_id END)) k(cust)
  WHERE k.cust IN (SELECT e_customer_id FROM co WHERE e_customer_id IS NOT NULL)
),
last_day AS (
  SELECT cust, max(order_date) AS last_date FROM lines GROUP BY 1
),
last_top AS (
  SELECT DISTINCT ON (ln.cust) ln.cust, ln.descr
  FROM lines ln JOIN last_day ld ON ld.cust = ln.cust AND ld.last_date = ln.order_date
  ORDER BY ln.cust, ln.counts DESC, ln.price DESC NULLS LAST, ln.ext_price DESC NULLS LAST, ln.e_sorder_id DESC, ln.line_id DESC
),
six_top AS (
  SELECT DISTINCT ON (ln.cust) ln.cust, ln.descr
  FROM lines ln CROSS JOIN d
  WHERE ln.counts AND ln.order_date > (d.today - interval '6 months')::date
  ORDER BY ln.cust, ln.price DESC, ln.ext_price DESC NULLS LAST, ln.order_date DESC, ln.e_sorder_id DESC, ln.line_id DESC
),
summ AS (
  SELECT co.hs_id,
    CASE
      WHEN ld.last_date IS NOT NULL THEN
        '- Last order ' || sales_summary_date(ld.last_date) || ': ' || coalesce(NULLIF(btrim(regexp_replace(sales_summary_name(lt.descr), '\s*\}[^{}]*\{', '', 'g')), ''), 'no product name')
        || E'\n' || coalesce('- Top product, last 6 months: ' || NULLIF(btrim(regexp_replace(sales_summary_name(st.descr), '\s*\}[^{}]*\{', '', 'g')), ''), '- No orders in the last 6 months')
      WHEN co.stage IS NULL THEN ''
      ELSE
        CASE
          WHEN co.stage IN ('Profiled', 'Qualified') THEN '- Prospect profiled' || coalesce(' on ' || sales_summary_date(co.qualified), '')
          ELSE '- ' || co.stage || coalesce(', created ' || sales_summary_date(co.created), '')
        END
        || E'\n' ||
        CASE
          WHEN co.stage IN ('Profiled', 'Qualified', 'Customer') THEN '- No orders yet'
          WHEN NOT (co.has_address AND co.has_email AND co.has_phone) THEN '- Missing: ' || concat_ws(', ',
            CASE WHEN NOT co.has_address THEN 'address' END,
            CASE WHEN NOT co.has_email THEN 'email' END,
            CASE WHEN NOT co.has_phone THEN 'phone' END)
          ELSE '- No orders yet'
        END
    END AS summary
  FROM co
  LEFT JOIN last_day ld ON ld.cust = co.e_customer_id
  LEFT JOIN last_top lt ON lt.cust = co.e_customer_id
  LEFT JOIN six_top st ON st.cust = co.e_customer_id
)
SELECT s.hs_id, s.summary
FROM summ s
LEFT JOIN sales_summary_state t ON t.hs_id = s.hs_id
WHERE s.summary IS DISTINCT FROM coalesce(t.summary, '')
ORDER BY s.hs_id
LIMIT NULLIF(coalesce($1::int, 0), 0);
