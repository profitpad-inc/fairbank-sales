-- Shared owner lookup, copied from n8n-flows/lib/owners.sql (2026-12-10 (on request)).
-- Do not edit a copy inside a Postgres node: edit lib/owners.sql, then run
-- node n8n-flows/tools/lib-sync.js ops <workflow.json> (see lib/README.md).
-- The rep's HubSpot owner and the owner list from the warehouse cache that
-- workflow `hs owners cache` (u5SVRjv80Z53Lkl4) refills every 15 minutes from
-- the same HubSpot owners and users lists the flows used to call per request.
-- $1 = the rep's Eclipse user id. A brand-new rep or owner appears after the
-- next cache refresh (up to 15 minutes).
-- owners: [{ id, userId, firstName, lastName, email, archived }] (the fields
-- of HubSpot's owners list); my_owner_id: the owner whose userId is the
-- hs_internal_user_id of the HubSpot user with that e_user_id, else null.
-- When more than one owner matches, the pick is fixed (2026-12-10 (on
-- request)): a non-archived owner first, then the lowest id.
SELECT
  (SELECT coalesce(json_agg(json_build_object('id', id, 'userId', user_id, 'firstName', first_name,
     'lastName', last_name, 'email', email, 'archived', archived) ORDER BY id), '[]') FROM hs_owners) AS owners,
  (SELECT o.id FROM hs_users u JOIN hs_owners o ON o.user_id = u.hs_internal_user_id
   WHERE upper(btrim(u.e_user_id)) = upper(btrim($1))
   ORDER BY coalesce(o.archived, false), o.id LIMIT 1) AS my_owner_id,
  (SELECT max(refreshed_at) FROM hs_owners) AS owners_refreshed_at
