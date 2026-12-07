-- e-order-placement/contacts?customer_q= (2026-12-07): the customer picker on
-- the Contacts page (linking a contact to a customer). Warehouse only, fast.
-- $1: lower-case words; every word must be in the name, the Eclipse id, the
-- city or the state. Names that start with the first word come first.
WITH p AS (SELECT coalesce($1::text, '') AS q),
words AS (SELECT w FROM p, unnest(string_to_array(p.q, ' ')) w WHERE w <> '')
SELECT json_build_object('success', true, 'customers', coalesce((
  SELECT json_agg(s ORDER BY s.starts DESC, lower(s.name), s.hs_id) FROM (
    SELECT c.hs_id, c.e_customer_id, c.name, c.billto_shipto_flag AS flag,
      concat_ws(', ', NULLIF(btrim(c.city), ''), NULLIF(btrim(c.state_2char), '')) AS place,
      (SELECT NULLIF(btrim(concat_ws(' ', o.first_name, o.last_name)), '') FROM hs_owners o WHERE o.id = c.owner_id) AS owner_name,
      lower(c.name) LIKE (SELECT w FROM words LIMIT 1) || '%' AS starts
    FROM hs_customers c
    WHERE NOT coalesce(c.archived, false) AND coalesce(c.name, '') <> ''
      AND EXISTS (SELECT 1 FROM words)
      AND NOT EXISTS (
        SELECT 1 FROM words
        WHERE strpos(lower(concat_ws(' ', c.name, c.e_customer_id::text, c.city, c.state_2char)), w) = 0)
    ORDER BY (lower(c.name) LIKE (SELECT w FROM words LIMIT 1) || '%') DESC, lower(c.name), c.hs_id
    LIMIT 20
  ) s), '[]'::json)) AS body;
