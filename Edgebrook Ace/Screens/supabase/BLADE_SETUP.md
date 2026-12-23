# Blade and screen service setup

## Supabase

1. Back up the existing database, and test this on a development Supabase project first.
2. Open **SQL Editor → New query** in the Supabase dashboard.
3. Paste the entire contents of [`migrations/202612220001_blade_services.sql`](migrations/202612220001_blade_services.sql) and click **Run**.
4. Run [`migrations/202612220002_admin_autosave.sql`](migrations/202612220002_admin_autosave.sql) as a separate query to enable transactional admin autosaves.
5. Confirm that `public.blade_services` contains 13 rows on a fresh installation.
6. Deploy the updated frontend and Netlify functions together, or restart Netlify Dev.

The migration adds:

- **`blade_services`**: editable per-tool sharpening prices. A null price requires an intake quote.
- **`repair_items.service_type`**: `screen` or `blade`; existing records default to `screen` (including glass).
- **`repair_items.blade_service_id`**: the catalog identifier.
- **`repair_items.tool_name`**: the tool name at intake, preserved for history/reprints.
- **`create_service_ticket`**: a service-role-only function that saves a ticket and its items in one transaction.

No new environment variables, browser database credentials, or changes to the `repairs` table are needed.
Keep the existing `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in Netlify, not in the HTML.
The catalog uses RLS with no browser-access policies; Netlify functions read/write it using the service role.
The migration expects the existing `repairs` and `repair_items` tables used by the app.
Blade rows use zero dimensions and empty material values to remain compatible with the existing screen columns.

The SQL is transactional. Existing catalog prices are not overwritten when rerunning the first migration, but deleted built-in tools will be seeded again; do not rerun it to enable autosave. Existing installations only need the second migration for autosave.
If it fails because your live schema differs, do not remove existing constraints blindly; review the error first.

## Prices and policies to confirm

- Mower Blade: $7; Hedge Trimmer: $8; Grass Shears: $6.
- Pruning Shears and Lopper: $5 each.
- Scissors: under 3" $4; 3" and over $5.
- Knives: under 4" $4; 4" and over $5.
- Chisel: under 1" $4; 1" and over $5.
- Shovel: $5.
- Axe: quote required, because no price was supplied. Set a fixed price in **Admin → Pricing → Blade / Tool Sharpening** when known.
- The unlabeled $5 entry from the supplied price list has not been added.

Sharpening is charged once per item, with no additional labor fee. Its revenue appears in **Service Subtotal** (the existing `repair_total` database field).
**Sharpening is not taxed. The existing tax rate applies only to the screen/glass portion of a ticket.**
Screen turnaround/30-day notices remain bold and only appear on tickets with screen/glass items.
Sharpening tickets say the store will call when ready; no unconfirmed sharpening turnaround is promised.

## Admin history and editing

History labels glass/plexiglass separately using the saved material, including older rows whose `service_type` is `screen`.
Filter by service, customer name, phone digits, employee ID, or inclusive **intake dates** (`repair_date`).
Service filters match tickets containing at least one matching item; mixed tickets still display every service they contain.
Filters run in Supabase before pagination. Choose 25/50/100/200 tickets **per page** and use First/Previous/Next/Last to browse the entire matching history. There is no 200-ticket total limit.
The page count and “Showing X–Y of Z” refer to all matching tickets. Applying/clearing filters or changing page size starts at page 1.
History queries use the existing foreign-key relationship from `repair_items.repair_id` to `repairs.id`.

In **Admin → Pricing → Blade & tool sharpening**, edit a tool's name and price; changes save automatically.
Use **+ Add tool** to create a row or **Remove** to remove one, just like the glass and screen sections.
Adds/removals are automatically saved. Only explicitly removed tools are deleted from the catalog; an omitted tool in a stale browser is not automatically deleted.
Reload the intake form to get the new name. Previously saved tickets keep their original `tool_name` and prices.
No additional database columns or migration are needed for filters or tool renaming.

## Autosave

Existing installations must run **only** [`migrations/202612220002_admin_autosave.sql`](migrations/202612220002_admin_autosave.sql) for this update. It adds a service-role-only `save_admin_changes` function; it does not change existing prices.

- All pricing sections, tax/corner settings, and employees autosave after a 450ms typing pause or when leaving a field.
- Each section saves independently. An incomplete new glass row does not block tool edits.
- Removals save automatically; complete all required fields before new rows can save. Blank tool prices remain valid quotes.
- Wait for **All changes saved** before refreshing. Unsaved/incomplete entries trigger a browser warning when leaving.
- Failed saves show an error with **Retry**. Switching admin sections waits for pending saves and stays on the current page if they fail.
- Updates to each catalog are transactional: failed validation or inserts do not leave a deleted/partially replaced catalog.
- Autosave requests for a section run in order, including edits made during an in-flight save. Multiple managers editing the same section still use last-write-wins behavior.
- No edits are persisted to local storage; closing the page after dismissing the unsaved-changes warning can discard pending work.

## Test before going live

Run `npm test` from the Screens directory (Node.js 18+).
These tests mock Supabase; they do not apply or validate the SQL against a real database.

Using `npx netlify-cli dev` connected to a **test database**, check:

1. **Screen-only**: original screen/glass, labor, corner calculations and printed notices still work.
2. **Blade-only**: the form starts empty. Add a blade/tool, choose a tool and quantity. Tax must be $0.
3. **Mixed**: combine screens and tools. Tax must apply only to the screen/glass portion. Confirm totals, both print copies, and admin history/reprints.
4. **Quoted**: choose Axe. The form must require a price before submitting.
5. **Save failure**: interrupt the connection. Entries should be retained and no completed receipt printed.
6. **Admin pricing**: change a tool price, reload the intake form, and confirm the new rate appears. Older tickets retain their original prices.
7. **SQL transaction**: in a test project, submit an item that violates a database constraint and verify neither the ticket nor its items was created.
8. **Autosave**: edit each pricing section and employee directory, wait for **All changes saved**, then refresh. Add/remove rows, try incomplete/duplicate rows, and interrupt the connection to test **Retry** and the unsaved-changes warning.

Generating a ticket writes real records to whichever Supabase project Netlify is configured to use.

References:
- [Supabase SQL editor](https://supabase.com/docs/guides/database/overview)
- [Supabase row-level security](https://supabase.com/docs/guides/database/postgres/row-level-security)
- [Netlify Dev](https://docs.netlify.com/cli/local-development/)
