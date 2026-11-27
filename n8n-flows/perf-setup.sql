-- Warehouse performance setup (2026-11-27). Safe to re-run. Run before exec-views.sql and ph-views.sql.
-- Server: Google e2-medium (2 shared vCPUs, 4 GB RAM; n8n may share the VM, UNVERIFIED), PostgreSQL 15.
-- Measured before (run 391703): defaults shared_buffers 128MB / work_mem 4MB with about 1.5 GB of tables,
-- so most reads went to disk and sorts spilled to temp files. See HANDOFF "Warehouse performance".

-- 1. Memory settings, sized for 4 GB RAM shared with n8n. ALTER SYSTEM needs a superuser and cannot run
--    inside a transaction, so workflow `warehouse perf` sends each line below as its own query:
--      ALTER SYSTEM SET shared_buffers = '512MB';        -- only after a Postgres restart
--      ALTER SYSTEM SET work_mem = '16MB';
--      ALTER SYSTEM SET maintenance_work_mem = '128MB';
--      ALTER SYSTEM SET effective_cache_size = '2GB';
--      ALTER SYSTEM SET random_page_cost = '1.1';
--      SELECT pg_reload_conf();
--    The two refresh functions also set work_mem = 64MB for themselves (exec-views.sql, ph-views.sql).
--    2026-11-27: ALTER SYSTEM was refused (the n8n database user is not a superuser), so the same
--    values are set for that user instead (new connections pick them up). shared_buffers can only
--    be raised by whoever runs the Postgres server (config file or ALTER SYSTEM as a superuser, then restart).
--    Later the same day the server itself got shared_buffers 1GB, effective_cache_size 3GB, work_mem 16MB,
--    maintenance_work_mem 256MB (docker-compose `command:`, see HANDOFF "Warehouse performance"), so the
--    user-level memory overrides were reset; the user keeps only random_page_cost and jit.
ALTER ROLE CURRENT_USER RESET work_mem;
ALTER ROLE CURRENT_USER RESET maintenance_work_mem;
ALTER ROLE CURRENT_USER RESET effective_cache_size;
ALTER ROLE CURRENT_USER SET random_page_cost = '1.1';
-- JIT off (2026-11-27): it spent 1.3 to 1.5 s compiling the Leaky report query, which itself runs in
-- about 0.2 s; these short report queries never gain from it.
ALTER ROLE CURRENT_USER SET jit = off;

-- 2. HubSpot owners and users cache, filled every 15 minutes by workflow `hs owners cache`.
--    The executive and reports webhooks read it instead of calling HubSpot on every request.
CREATE TABLE IF NOT EXISTS hs_owners (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  first_name TEXT,
  last_name TEXT,
  email TEXT,
  archived BOOLEAN NOT NULL DEFAULT false,
  refreshed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hs_owners_user_id_idx ON hs_owners (user_id);
CREATE TABLE IF NOT EXISTS hs_users (
  id TEXT PRIMARY KEY,
  e_user_id TEXT,
  hs_internal_user_id TEXT,
  refreshed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hs_users_e_user_id_idx ON hs_users (upper(btrim(e_user_id)));

-- Replaces both tables in one transaction. An empty list (HubSpot error) leaves that table as it was.
CREATE OR REPLACE FUNCTION hs_cache_load(owners JSONB, users JSONB)
RETURNS JSONB LANGUAGE plpgsql AS $fn$
DECLARE n_o INTEGER := 0; n_u INTEGER := 0;
BEGIN
  IF jsonb_typeof(owners) = 'array' AND jsonb_array_length(owners) > 0 THEN
    DELETE FROM hs_owners;
    INSERT INTO hs_owners (id, user_id, first_name, last_name, email, archived, refreshed_at)
    SELECT DISTINCT ON (o->>'id') o->>'id', nullif(o->>'userId', ''), o->>'firstName', o->>'lastName', o->>'email',
      coalesce((o->>'archived')::boolean, false), now()
    FROM jsonb_array_elements(owners) o WHERE coalesce(o->>'id', '') <> '';
    GET DIAGNOSTICS n_o = ROW_COUNT;
  END IF;
  IF jsonb_typeof(users) = 'array' AND jsonb_array_length(users) > 0 THEN
    DELETE FROM hs_users;
    INSERT INTO hs_users (id, e_user_id, hs_internal_user_id, refreshed_at)
    SELECT DISTINCT ON (u->>'id') u->>'id', nullif(btrim(u->'properties'->>'e_user_id'), ''),
      nullif(u->'properties'->>'hs_internal_user_id', ''), now()
    FROM jsonb_array_elements(users) u WHERE coalesce(u->>'id', '') <> '';
    GET DIAGNOSTICS n_u = ROW_COUNT;
  END IF;
  RETURN jsonb_build_object('owners', n_o, 'users', n_u);
END
$fn$;

SELECT current_setting('work_mem') AS work_mem_this_session,
  (SELECT json_agg(json_build_object('name', name, 'setting', setting, 'unit', unit, 'pending_restart', pending_restart))
   FROM pg_settings WHERE name IN ('shared_buffers', 'work_mem', 'maintenance_work_mem', 'effective_cache_size', 'random_page_cost')) AS pg_settings,
  (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_superuser;
