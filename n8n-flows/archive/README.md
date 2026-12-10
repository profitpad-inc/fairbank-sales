# n8n-flows/archive

Repo copies kept for history. Nothing here is the source of truth for a live
workflow, and nothing here is read by a build script or a page.

## What is here

- `ops/`: `update_workflow` operation files (`<flow>-<change>.ops.json`, each
  `{ workflowId, versionName, operations }` or an older shape with `_about`).
  Each one was checked on 2026-12-10 against the workflow's live active
  version in n8n and found applied: its values are live, or a later file in
  this folder replaced them. They record why and when a change was made; do
  not re-apply them, the live flows have moved on.
- `v1-inventory-lookup.json`, `v1-place-order.json`: repo copies of the order
  placement v1 webhooks (`POST e-order-placement/v1/inventory-lookup` and
  `POST e-order-placement/v1/place-order`). The live v1 workflows are still
  running, because `docs/archive/order-placement-v1` still calls them.
- `backup-2026-10-19-before-hubspot-login.json`: live workflow ids and
  versions saved before the 2026-10-19 webhook auth switch (see
  `handoff/auth.md`).

## Where live copies come from

The current copy of every workflow comes from `n8n-flows/tools/pull.py`,
which writes `n8n-flows/live/<name-slug>.json` using GET requests only. It
reads the n8n API key from `N8N_API_KEY`, else from the file named by
`N8N_API_KEY_FILE`, else from `~/.config/fairbank/n8n-api-key`. Prefer
`live/` over anything in this folder when you need to know what a workflow
does today.

Ops files that are not yet confirmed applied stay in `n8n-flows/` until they
are checked.
