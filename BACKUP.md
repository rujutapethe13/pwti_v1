# OneDrive backups

Workspace backups use Microsoft Graph delegated access and the existing private
Supabase Storage `backup-temp` bucket. OAuth refresh tokens are encrypted with
AES-256-GCM and are only read by server-only code. A workspace has one
OneDrive destination; workspace owners and admins can connect, run, disconnect,
and view its backup history.

Required server environment variables:

- `MS_CLIENT_ID`
- `MS_CLIENT_SECRET`
- `MS_TENANT_ID`
- `MS_REDIRECT_URI`
- `CRON_SECRET`
- `BACKUP_ENCRYPTION_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`

The app's startup check names any missing required variable (without printing
its value) in the server log and disables only the backup endpoints until they
are set; the rest of the app keeps serving. This matters on Preview
deployments, where production-scoped variables do not apply. `BACKUP_ENCRYPTION_KEY` must decode from base64 to exactly 32 bytes.

## What is saved

Each board is exported as an Excel workbook with Items - Tasks, Columns -
Groups, Members, Comments, Activity, and Meta worksheets. Excel forbids `/` in
worksheet names, so the two combined sheet names use ` - ` instead. The current
application has no persisted comments feature/table, so Comments is an empty
worksheet until comments are added to the product data model.

The workspace workbook contains workspace details, members, boards, and exact
board/record/group/column/member counts. `manifest.json` includes schema
version, app version, file paths, sizes, SHA-256 hashes, and file-level status.
As with any self-describing manifest, it does not include its own hash.

Manual backups render all saved board views sequentially in a same-origin,
transparent in-viewport browser frame using `modern-screenshot`; each PNG uploads directly from the browser to
Supabase Storage through a short-lived signed upload URL, then server code
moves it to OneDrive and removes the temporary object. No PNG is sent through a
Vercel API request body. Scheduled backups do not launch a browser: Excel and
manifest files are saved, and each view PNG is marked `skipped (needs browser)`.

The OneDrive folder layout is:

```text
PowerWeaveBackups/<workspace-name>/<YYYY-MM-DD_HHmm>/
  workspace-summary.xlsx
  manifest.json
  boards/<board-name>.xlsx
  views/<board-name>/<view-name>.png
```

Names are sanitized for OneDrive. If views share a name, an ID suffix keeps
their files distinct.

## Manual backup

1. Sign in as a workspace owner/admin and open that workspace's Overview.
2. Select **Backup settings**.
3. Select **Connect OneDrive** and complete Microsoft consent. The connecting
   admin's account is the destination for the workspace.
4. Select **Back up now**. Progress is shown while the server exports one board
   at a time and the browser captures each view. If the page is interrupted,
   use **Resume** on that manual run in Backup history.
   For a completed/partial run, **Retry failed views** retries only failed PNG
   files; successful PNGs and board workbooks are left untouched. Keep this tab
   visible while screenshots are rendering.
5. Check Backup history for success/partial/failed status, per-file errors, and
   the **Open OneDrive folder** link.
6. Confirm `workspace-summary.xlsx`, `manifest.json`, board workbooks, and a PNG
   for each saved view are in the timestamped folder.

OneDrive uploads under 4 MiB use a direct Graph PUT. Larger files use a
resumable Graph upload session in 320 KiB chunks.

## Scheduled runs and retention

`vercel.json` schedules `/api/cron/backup` daily at 04:30 UTC. Vercel supplies
`Authorization: Bearer <CRON_SECRET>`. The route compares the credential in
constant time, starts a run for each connected workspace, and chains one-board
continuation requests. It also removes expired `backup-temp` objects older
than 24 hours. Do not invoke the cron endpoint without the configured bearer
secret.

After each completed backup, OneDrive keeps the newest 14 timestamped folders
per workspace and deletes older folders. The retention count is stored on each
run; new runs default to 14.

## Database setup

Run the complete files, in timestamp order, in the Supabase Dashboard SQL
Editor:

1. [`supabase/migrations/20261215000000_onedrive_backups.sql`](./supabase/migrations/20261215000000_onedrive_backups.sql)
   creates the connection, run, and file tables, indexes, and owner/admin RLS
   policies.
2. [`supabase/migrations/20261217000000_backup_interrupted_status.sql`](./supabase/migrations/20261217000000_backup_interrupted_status.sql)
   adds resumable interrupted runs and heartbeat tracking.

Migration files are applied manually in this project; do not use
`supabase db push`.

## Troubleshooting

- **Startup reports missing variables:** verify the seven names above are
  present in the server environment. Never paste their values into logs or
  support messages.
- **Reconnect required:** refresh-token revocation/expiry marks the connection
  `needs_reconnect`. An owner/admin must reconnect from Backup settings.
- **Partial backup:** expand its history entry and resolve each failed or
  skipped file. A scheduled run intentionally skips view PNGs.
- **Interrupted manual backup:** use **Resume** on its history entry. Failed
  runs can also be resumed after fixing the reported connection or service
  issue.
- **No history or access denied:** confirm the signed-in user is a workspace
  owner/admin and that the migration has been applied.
- **429/503 responses:** Graph requests retry using `Retry-After`, then
  exponential backoff. Check Microsoft service availability if retries exhaust.
- **Screenshot missing:** keep the settings page open and visible until
  completion. The capture frame verifies the requested board, view, type, and
  non-zero layout before capture; stage diagnostics appear in the browser
  console as `[backup:view]`. The signed Storage upload expires and abandoned
  objects are cleaned up after 24 hours.
- **Build/test checks:** run `pnpm exec vitest run src/tests/unit/backup.test.ts
  src/tests/unit/backup-graph.test.ts`, `pnpm run typecheck`, and
  `pnpm run build`. The repository currently has unrelated baseline type errors;
  inspect whether any reported path is part of the backup change.

## End-to-end verification

1. Apply the migration above in Supabase SQL Editor and confirm all three
   `backup_*` tables exist.
2. Deploy with the required server variables and the redirect URI pointing at
   `/api/backup/onedrive/callback`.
3. As a workspace owner/admin, connect OneDrive and confirm the connected
   account is shown without exposing tokens.
4. Run **Back up now** on a workspace with at least two boards and multiple
   view types. Confirm progress, then check every workbook worksheet and each
   view PNG in OneDrive.
5. Verify the manifest hashes by downloading each listed file and computing
   SHA-256; verify sizes against the corresponding OneDrive files.
6. Wait for, or manually invoke with the configured Bearer token, the daily
   cron route. Confirm its workbooks/manifest are present and view files are
   marked `skipped (needs browser)` in history.
7. For retention, temporarily create more than 14 timestamped backup folders
   under one workspace destination, run a backup, and confirm only the newest
   14 remain.
