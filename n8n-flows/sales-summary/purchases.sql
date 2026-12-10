-- e-order-placement/customer-purchases (2026-12-09): the customer panel's Purchases tab.
-- Read-only, warehouse only. $1 = the customer's Eclipse id.
-- Rules (user, 2026-12-09): booked generations (open, invoiced, delivered; no Bid, no
-- Cancel), every line. Orders shipped to OR billed to $1 (user, 2026-12-10: "count billed
-- orders"; was ship_to_id = $1 only, which left a bill-to like 196 with nothing because its
-- orders ship to its ship-tos). The sales summary uses the same rule (summary.sql).
-- A line shipped elsewhere carries ship_to_id / ship_to_name; on the company's own lines
-- both are null. GL type = e_products.gl_type (FTHE, FTPT, LPHE, LPPT, TRLR, ...).
-- Serial = the description's first word when it holds a digit (sales_serial(), setup.sql).
-- Equipment = FTHE, LPHE, OTHE, FTTK, TRLR (Project Harvest's split).
-- Amounts are line ext_price (no tax, no freight header charges).
-- $1 comes from the Webhook's query (e_customer_id), already checked as 1 to 12 digits by OK?.
WITH o AS MATERIALIZED (
  SELECT o.e_sorder_id, split_part(o.e_sorder_id, '.', 1) AS order_no, o.order_date, o.status,
    NULLIF(o.ship_to_id, $1::text) AS ship_to_id,
    CASE WHEN o.ship_to_id IS DISTINCT FROM $1::text THEN NULLIF(btrim(o.ship_to_name), '') END AS ship_to_name
  FROM e_sorders_v2 o
  -- plain columns, so e_sorders_v2_ship_to_idx and e_sorders_v2_bill_to_idx are used (BitmapOr)
  WHERE (o.ship_to_id = $1::text OR o.bill_to_id = $1::text)
    AND lower(o.status) IN ('invoice', 'payment', 'delivered', 'callwhenavailable', 'callwhencomplete',
      'callwhenspecified', 'shipitemcomplete', 'shipwhenavailable', 'shipwhencomplete', 'shipwhenspecified',
      'pickupnow', 'direct')
    AND NOT EXISTS (SELECT 1 FROM e_sorders_deleted x WHERE x.e_sorder_id = o.e_sorder_id)
),
ln AS MATERIALIZED (
  SELECT o.e_sorder_id, o.order_no, o.order_date, o.status, o.ship_to_id, o.ship_to_name, l.line_id, l.product_id,
    sales_summary_name(n.txt) AS name, sales_serial(n.txt) AS serial,
    coalesce(NULLIF(upper(btrim(p.gl_type)), ''), '?') AS gl,
    coalesce(NULLIF(coalesce(l.stock_qty, 0) + coalesce(l.nonstock_qty, 0), 0), l.order_qty, 0) AS qty,
    coalesce(l.price, 0) AS price, coalesce(l.ext_price, 0) AS amount
  FROM o
  JOIN e_sorder_lines l ON l.e_sorder_id = o.e_sorder_id
  LEFT JOIN e_products p ON p.product_id = l.product_id
  CROSS JOIN LATERAL (SELECT btrim(coalesce(NULLIF(btrim(l.description), ''), p.description, '')) AS txt) n
  -- No non-revenue GL lines (user, 2026-12-10: "do not show products with excluded gl's in
  -- this list. check exec dash for that"): Executive Dash's rule, e_gl_bucket() =
  -- 'non_revenue' (the 30 codes, e.g. 1530 credit card surcharge, 551 lump sums).
  WHERE e_gl_bucket(p.gl_type) IS DISTINCT FROM 'non_revenue'
),
by_gl AS (
  SELECT gl, round(sum(amount), 2) AS amount, count(*) AS lines, count(DISTINCT order_no) AS orders
  FROM ln GROUP BY gl
),
row_json AS (
  SELECT ln.*, json_build_object('order', order_no, 'e_sorder_id', e_sorder_id, 'date', order_date, 'status', status,
    'line_id', line_id, 'product_id', product_id, 'name', name, 'serial', serial, 'gl', gl,
    'qty', qty, 'price', price, 'amount', amount, 'ship_to_id', ship_to_id, 'ship_to_name', ship_to_name) AS j
  FROM ln
)
SELECT json_build_object(
  'e_customer_id', $1::text,
  -- From the lines shown, so an order of only non-revenue lines does not count.
  'orders', (SELECT count(DISTINCT order_no) FROM ln),
  'first_order', (SELECT min(order_date) FROM ln),
  'last_order', (SELECT max(order_date) FROM ln),
  'total', (SELECT coalesce(round(sum(amount), 2), 0) FROM ln),
  'by_gl', coalesce((SELECT json_agg(json_build_object('gl', gl, 'amount', amount, 'lines', lines, 'orders', orders)
    ORDER BY amount DESC) FROM by_gl), '[]'::json),
  'equipment', coalesce((SELECT json_agg(j ORDER BY order_date DESC, price DESC, line_id) FROM (
    SELECT * FROM row_json WHERE gl IN ('FTHE', 'LPHE', 'OTHE', 'FTTK', 'TRLR')
    ORDER BY order_date DESC, price DESC, line_id LIMIT 500) e), '[]'::json),
  'equipment_count', (SELECT count(*) FROM ln WHERE gl IN ('FTHE', 'LPHE', 'OTHE', 'FTTK', 'TRLR')),
  'lines', coalesce((SELECT json_agg(j ORDER BY order_date DESC, price DESC, line_id) FROM (
    SELECT * FROM row_json ORDER BY order_date DESC, price DESC, line_id LIMIT 1000) a), '[]'::json),
  'line_count', (SELECT count(*) FROM ln)
)::text AS body;  -- text, not json (2026-12-10): n8n passes one string to Respond instead of a parsed object
