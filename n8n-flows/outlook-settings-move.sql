-- Outlook settings move (2026-11-30, prepared, NOT run)
-- Copies the four Outlook rows from outlook_integration_settings to
-- fairbank_sales_settings (same columns, "fairbank warehouse" database).
-- Run it right before publishing the node edits in
-- n8n-flows/outlook-settings-move.ops.json (see HANDOFF.md, "Outlook settings move").
-- Do not save the Outlook Sync page between this copy and the publish.

-- 1. Copy (safe to re-run: existing rows in the new table are left alone)
INSERT INTO fairbank_sales_settings (setting_id, data)
SELECT setting_id, data
FROM outlook_integration_settings
WHERE setting_id IN ('users_to_sync', 'emails_to_exclude', 'domains_to_exclude', 'domains_to_include')
ON CONFLICT (setting_id) DO NOTHING;

-- 2. Check: every row should say same = true (4 rows)
SELECT o.setting_id,
       n.setting_id IS NOT NULL AS copied,
       o.data IS NOT DISTINCT FROM n.data AS same
FROM outlook_integration_settings o
LEFT JOIN fairbank_sales_settings n USING (setting_id)
WHERE o.setting_id IN ('users_to_sync', 'emails_to_exclude', 'domains_to_exclude', 'domains_to_include')
ORDER BY o.setting_id;

-- Rollback, only if the page saved to the new table after go-live and the
-- workflows are being restored to the old table: copy the new rows back.
-- INSERT INTO outlook_integration_settings (setting_id, data)
-- SELECT setting_id, data FROM fairbank_sales_settings
-- WHERE setting_id IN ('users_to_sync', 'emails_to_exclude', 'domains_to_exclude', 'domains_to_include')
-- ON CONFLICT (setting_id) DO UPDATE SET data = EXCLUDED.data;

-- Later (not part of this move): drop outlook_integration_settings once the
-- new table has run cleanly for a while.
