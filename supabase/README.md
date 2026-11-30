# Technology Map database

The Sites Worker uses ChatGPT sign-in and sends the trusted Site owner ID to server-only Supabase RPCs. Apply [technology-map-notes.sql](technology-map-notes.sql) once to the dedicated Supabase project. The migration grants RPC execution to `service_role`, enables RLS, and blocks direct access for browser roles.

Set `SUPABASE_URL` as a Sites runtime variable. The hosted Site uses `SUPABASE_BRIDGE_TOKEN` as a secret binding to call the `technology-map-rpc` Edge Function. Deploy that function with the SHA-256 digests of the Site token and its owner ID substituted in the entry point. The function checks both digests and uses the Supabase-provided service credential only for Technology Map RPCs. A server with a current Supabase secret API key can also use `SUPABASE_SECRET_KEY` directly. The browser calls only the Site's same-origin API.

## Verify locally

Run `npm ci`, `npm test`, and `npm run build`. Run `npm run dev` for a preview using local PostgreSQL with the production SQL schema. The preview uses the local SQLite D1 fixture and writes notes to the untracked `.preview-postgres` directory.

## Cut over the existing private Site

1. Keep the current private deployment and coordinate a pause on ChatGPT map edits.
2. Export every row from the Site's D1 `graph_topics` and `graph_dependencies` tables to a private JSON file with `topics` and `dependencies` arrays. Keep the original `owner_id` columns. Follow all D1 pagination and resolve any truncated rows before import. Keep this file out of Git and the deploy archive.
3. Run `node scripts/import-map.mjs --snapshot PATH` to rehearse and verify the snapshot. Run the same command with `--apply` using the configured Supabase URL and key to import and verify the hosted data. A repeated import preserves notes and highlights a changed or incomplete snapshot.
4. Confirm key legacy topic IDs, dependency links, and both example paths in the preview. Publish to the same owner-private Site with the Supabase runtime variables. Keep the D1 binding for the previous deployment and as a read-only source for any catalog that has yet to import.
5. Check notes and existing topic links using the signed-in owner account, then resume edits. If the deployment needs to roll back, redeploy the previous saved version and retain Supabase data for recovery.

Local note drafts survive reloading the same browser tab, where session storage is available. Closing a tab with unsaved edits triggers the browser's unsaved-changes warning where supported.
