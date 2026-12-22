# Solana4U CRM

An internal CRM for solar sales, dispatch and field work across Panay and Guimaras. The lead pipeline runs from Inquiry through Site Assessment, Proposal, Follow-up and Follow-up Visit to Closed Won or Closed Lost. Each client card uses one assigned ID, either ISB or ASB.

## Run the demo

Use Node.js 24 and npm. Run these commands from the repository in PowerShell.

```powershell
npm.cmd ci
$env:CRM_MODE = 'demo'
npm.cmd run dev -- --hostname 127.0.0.1
```

Open `http://127.0.0.1:3000`. All four sample accounts use the demo password `Solana4U-Demo!`.

| Demo email | Role |
| --- | --- |
| `admin@example.test` | Admin |
| `intake@example.test` | Sales/Intake |
| `dispatch@example.test` | Dispatch |
| `engineer@example.test` | Engineer |

The demo uses embedded Postgres with the CRM migrations, fabricated records, local private files, labelled text extraction and a mock Teamup calendar. It stores demo state in `.crm-demo`. Use a fresh directory through `CRM_DEMO_DIR` to start over. Never put real client data in the demo.

Run the production build and automated HTTP and filesystem checks.

```powershell
npm.cmd run check
npm.cmd run build
npm.cmd test
```

Run the desktop and phone browser flows with `npx playwright install chromium` followed by `npm.cmd run test:ui` after building. Set `PLAYWRIGHT_CHROME_EXECUTABLE` to an existing Chromium-compatible browser executable to use it for the test run.

Inbox attachments are private and available to authorized intake staff while the inquiry is awaiting a match. Linking the inquiry moves its attachments onto the client record and queues available files for archiving. Apply the latest Supabase migration before rolling out this interface.

In the demo, use **New inquiry → Use sample message → Extract draft**, confirm the details, enter `ISB-1042`, and save. Open Elena Ramos’s card, add a task, upload a sample document and book a future assessment. Open another browser profile and sign in as Dispatch to download it while the archive is Pending. Open the visit and reschedule it. Its Teamup event ID stays the same.

## Supabase and the first administrator

1. Create a Supabase project. Link it with `npx supabase link --project-ref <project-ref>`, then run `npx supabase db push`. The migrations create the private `crm-files` bucket and access policies. Apply only `supabase/migrations` to Supabase.
2. In Authentication settings, turn off new-user sign-ups, enable the email provider, and set the site URL to `https://<CRM_DOMAIN>`. Supabase Auth verifies employee passwords. Configure custom SMTP if you plan to send password recovery emails from Supabase. [Supabase password sign-in](https://supabase.com/docs/guides/auth/passwords) · [Supabase custom SMTP](https://supabase.com/docs/guides/auth/auth-smtp)
3. In Authentication → Users, create the first Auth user with the intended administrator’s email, set a unique password, and mark the email confirmed. Run the following in the SQL editor after substituting the approved address and name. Check that exactly one row is returned.

```sql
insert into public.employees(id,email,name,role,active)
select id,lower(email),'First Administrator','Admin',true
from auth.users where lower(email)='admin@your-company.example'
returning id,email,role;
```

4. Give the CRM the project URL, publishable key and server-only service-role key. Staff sign in with their email and password. The CRM checks for a matching, active `public.employees` record. Administrators can create and approve employees from Settings by providing an initial password for new Auth users. For existing Auth users, leave the password field blank to grant or reactivate CRM access using their existing credentials. An inactive account loses access on the next request.
5. Enter the **existing** company ISB format as a PostgreSQL regular expression and the allowed Teamup subcalendar IDs in the SQL editor. The app matches existing IDs case-insensitively and preserves their stored spelling. Use the company’s existing assignment process before creating a client. Inquiries with an unknown ID remain in Intake review. The example pattern below belongs to the synthetic demo. Replace it and the example calendar IDs with the approved values before use.

```sql
insert into public.crm_settings(singleton,isb_pattern,teamup_calendars)
values(true,'(ISB|ASB)-[0-9]+',array[111111,222222])
on conflict(singleton) do update
set isb_pattern=excluded.isb_pattern,teamup_calendars=excluded.teamup_calendars;
```

The Admin, Sales/Intake and Dispatch roles can work on client records, confirm visits and retry failed Teamup syncs. Engineers see client cards they own or have assigned tasks or confirmed visits for, along with authorized files and proposals on those cards. Engineers can update their own tasks, upload files for accessible clients and submit assessments for their assigned visits. Administrators handle access changes and monitor the integration queue.

## Hostinger VPS

1. Use a Linux VPS with Docker Engine and the Compose plugin. Point the CRM domain’s DNS at the VPS. Allow HTTPS and HTTP for Caddy certificate issuance. Restrict SSH to administrators. Keep port 5678 closed in the VPS firewall.
2. Copy `.env.example` to `.env`, set the values and restrict access with `chmod 600 .env`. Generate unique machine, worker, n8n, and encryption secrets, for example with `openssl rand -hex 32` for each. Set `CRM_DOMAIN` to the public hostname. Set `N8N_IMAGE` to the tested release tag or digest before production roll-out.
3. Run `docker compose config --quiet`, `docker compose build crm`, then `docker compose up -d`. Check `docker compose ps` and `docker compose logs --tail=100 crm worker n8n proxy`. Request `https://<CRM_DOMAIN>/api/health` and check for `"mode":"live"`.
4. Access the n8n editor through SSH forwarding, for example `ssh -N -L 5678:127.0.0.1:5678 admin@<VPS>`, and open `http://localhost:5678`. Create an n8n owner account and enable MFA. The Compose port binds to loopback. Caddy forwards only **POST /webhook/teamup-changes** to n8n. Server-to-server extraction and Teamup job webhooks use the private Compose network.
5. Import the five workflows under `n8n/`. If replacing an older installation, deactivate the old Teamup event transport before publishing the new workflow that owns `crm-teamup`. Select the named credentials in the imported nodes. Use **Header Auth** for the CRM and OpenAI credentials. Use **Custom Auth** for Teamup and enter `{"headers":{"Teamup-Token":"<Teamup API key>"}}`. Publish the workflows to activate their production webhook routes.

| Credential | Header | Value | Nodes |
| --- | --- | --- | --- |
| CRM internal webhooks | `X-CRM-Integration` | `N8N_CRM_TOKEN` | CRM extraction, CRM calendar job |
| OpenAI API key | `Authorization` | `Bearer <OpenAI key>` | OpenAI structured extraction |
| Teamup calendar credentials | `Teamup-Token` | Teamup API key | Teamup events |
| CRM worker bearer token | `Authorization` | `Bearer <CRM_WORKER_TOKEN>` | Verify and queue in CRM |

The extraction workflow uses strict structured output. Set `OPENAI_MODEL` to a model supported by the OpenAI project and the Chat Completions structured-output API. Employees approve every draft. They can complete the form manually whenever extraction is unavailable. [OpenAI Structured Outputs](https://platform.openai.com/docs/guides/structured-outputs)

### Six-calendar mirror

#### Direct Teamup API mode

Set `TEAMUP_TRANSPORT=direct` and `TEAMUP_API_KEY=<Teamup API key>` in the CRM server’s private `.env`. Keep the six link keys and webhook secrets in `TEAMUP_CONNECTION_SECRETS`. The CRM sends the API key in the `Teamup-Token` header. Use `https://<CRM_DOMAIN>/api/teamup/webhook` for each Teamup master and subscribe to event created, modified, and removed. Copy the generated secret for each master into its entry in `TEAMUP_CONNECTION_SECRETS`. Rebuild the CRM and recreate the CRM, worker, and proxy so the public webhook route is active. Teamup calendar operations use the direct server connection in this mode. Messenger inquiry extraction still uses n8n. [Teamup API guide](https://calendar.teamup.com/kb/api-teamup-calendar/) · [Teamup webhook SDK](https://github.com/TeamupCom/webhook-utils-php)

Sign in as a CRM Admin. Select **Teamup connections** from the account menu or **Calendars** screen, or open **Settings** in the workspace menu. Choose **Configure** beside the company calendar. Enter its actual Teamup master ID, the numeric IDs for its approved sub-calendars, and optionally the employee account-access URL. Choose who can view and edit, set the import window, then select **Enable mirroring** and **Save connection**. Select **Sync now** for the first import. A connection that already contains synced events keeps its original master ID. Use a staging database for test calendar assignments.

The setup below also describes the optional n8n transport. In direct mode use the URL above and skip the Teamup n8n imports in step 2. The import and live-write checks apply in both modes.

Apply the migrations through `202612100012_client_inventory.sql`. The mirror migration seeds these six independent connection records. Assign each one the identifiers and access for its own master calendar.

The Clients inventory opens with all stages and searches CRM records and imported Teamup events available to the signed-in employee. Teamup titles with an explicit `ISB_number_Client Name` segment supply the ID and name for clients without a CRM record. To use a Teamup custom ISB field, set the private `TEAMUP_ISB_FIELDS` environment variable on the CRM and worker to a JSON map from connection ID to the field key in the event’s `custom` object. For example, `TEAMUP_ISB_FIELDS='{"residential":"isb"}'`. Use text fields to preserve leading zeros. Recreate the CRM and worker after changing the map and use **Sync now** on the affected connections to refresh the fields for events in their configured import windows. An exact, unambiguous title match is used when the field is empty or unconfigured. Events outside the import windows appear if they were already imported or are covered by a CRM visit.

| Connection ID | Teamup calendar |
| --- | --- |
| `ceramico` | CERAMICO ARTS & CRAFTS |
| `commercial` | S4U COMMERCIAL |
| `general` | S4U GENERAL |
| `residential` | S4U RESIDENTIAL |
| `services` | S4U SERVICES |
| `technical` | S4U TECHNICAL INSTALLATION |

1. Start with a separate Teamup test master calendar and a test sub-calendar. In Teamup Settings → Sharing, create a passwordless integration link restricted to the intended sub-calendars, with read-only access for initial validation. Take the master calendar ID from an employee’s account-access URL after `/c/`. Verify each numeric sub-calendar ID in Settings → Calendars or with `GET /{calendar-key}/subcalendars`. Verify the link belongs to the same master calendar before saving the connection. [Teamup sub-calendar IDs](https://calendar.teamup.com/kb/sub-calendar-id-number/) · [Teamup account URLs](https://calendar.teamup.com/kb/glossary/)
2. Import `n8n/teamup-calendar-mirror.json` and assign the existing **CRM internal webhooks** and **Teamup calendar credentials**. Publish it at the private `crm-calendar-mirror` webhook. Keep the shared API token in the n8n `Teamup-Token` header credential. Publish the existing `teamup-inbound.json` relay once for all six masters. In **each** Teamup master, register event created, modified, and removed at `https://<CRM_DOMAIN>/webhook/teamup-changes`. Record the unique secret Teamup assigns to that webhook. The relay forwards the original bytes and signature. The CRM selects the connection by the signed calendar ID and verifies HMAC-SHA256 before queuing work. [Teamup API guide](https://calendar.teamup.com/kb/api-teamup-calendar/) · [Teamup webhook SDK](https://github.com/TeamupCom/webhook-utils-php)
3. In the CRM server’s private `.env`, set `TEAMUP_CONNECTION_SECRETS` to a JSON object keyed by the connection IDs above. Each value has `calendarKey` and `webhookSecret`. For example, use `TEAMUP_CONNECTION_SECRETS='{"residential":{"calendarKey":"<test-calendar-link-key>","webhookSecret":"<test-webhook-secret>"}}'` for a one-connection test instance. Keep `TEAMUP_MIRROR_WRITES=false` during import validation. Recreate the CRM and worker. Use a staging workspace or Supabase project for test assignments because an imported connection’s master calendar ID cannot be repointed.
4. In **CRM Settings → Teamup connections**, open **Configure**, enter the master ID and numeric sub-calendar IDs, and set the import window in days before and after today. The server checks that the integration key can read the configured sub-calendar IDs. Set an optional employee account-access URL under `https://teamup.com/c/…`. Assign **Can view** and **Can edit** roles, then enable mirroring. Admins can configure all six connections. Edit roles must also have view access. **Sync now** queues an import. The worker periodically rechecks the configured window in weekly chunks and checks Teamup’s recent change feed for edits and deletion markers missed by webhooks.
5. Verify the read-only import twice and check that the same event IDs are reused. Test events with the same Teamup ID in different masters where available, an all-day event spanning two dates, and a recurring series. Check that a view-only employee sees the permitted calendars and that edit attempts are rejected. Teamup Free and Plus webhooks cover future events only. Pro and higher also cover past events. The periodic change feed can recover recent missed changes within its retention window. Inspect older deletions or events outside the configured import window directly in Teamup after a prolonged outage. [Teamup plan coverage](https://calendar.teamup.com/kb/overview-of-teamup-integrations-with-other-tools-and-apps/) · [Teamup list events](https://apidocs.teamup.com/docs/api/0f9f896800ffe-get-events)
6. Once the read-only checks pass on staging, give the test integration link **Modify** permission on its test sub-calendar. Set `TEAMUP_MIRROR_WRITES=true`, recreate the CRM and worker, and enable **Event writes** for the tested connection. Repeat with separate test source and destination connections for moves. Create an assessment and follow-up under the same sample ISB, reschedule just one, then edit its counterpart in Teamup. Compare version conflicts and retry behavior, verify cancellations from both sides, and check the account link on a phone before enabling the company connections. Repeat the credential, webhook, and permission checks individually for all six company calendars.

In **Calendars**, toggle one or more master cards and switch between Month, Week, and Agenda. Edit a date and time in the event form on desktop or mobile. An existing client can be selected by ISB, or the event can be kept internal. Repeating events are mirrored for display. Change a single occurrence or a series in Teamup, where Teamup provides the scope choice. [Teamup recurring events](https://calendar.teamup.com/kb/recurring-events/)

#### Recover a queued Teamup import

For live development outside Compose, set `SUPABASE_SERVICE_ROLE_KEY` and `CRM_WORKER_TOKEN` in the server's private `.env.local`, restart Next.js, and run `npm.cmd run worker` in a second terminal. The worker defaults to `http://127.0.0.1:3000`. Set `CRM_WORKER_BASE_URL` if the local Next.js server uses a different port. On the VPS, rebuild and recreate `crm` and `worker` with `docker compose up -d --build crm worker`, then check `docker compose logs --tail=100 worker crm` for `calendar-tick` messages.

**Teamup connections** shows the scan count and oldest queue time, along with errors the worker records. The worker resumes abandoned imports after their leases expire. Once pending work clears, **Sync now** starts a new pass through the configured import window. For the S4U GENERAL check, open the week of December 6, 2026 with JESSA enabled and confirm the Wednesday event appears at 7:30 AM PHT. If the import is run later, set the connection's past-days window so it includes December 9 before syncing.

The worker queues a Teamup change check about once a minute, with a short overlap to catch changes made while the previous check was running. It refreshes the full configured date window every 30 minutes. Keep the worker running for both checks.

Click an empty hour in Week view to start an event or click an existing event to view, print, or copy its authenticated CRM link. CRM comments and uploaded files stay in the CRM. Files attached to an ISB-linked event also appear on the client card and enter the existing archive queue. Use an employee account in Teamup for personal reminders, recurrence editing, and Teamup comments and attachments.

Changing sub-calendars within a master uses a versioned update to the same Teamup event. A cross-master move requires confirmation and edit access to both masters. The CRM verifies the destination event before removing the source. It preserves the CRM ID and client link and reports partial failures on the event. Use **Retry** after checking the source and destination in Teamup. If either copy was independently edited, inspect both before taking further action. Move events with attachments, custom fields, comments, or signups in Teamup so those fields can be handled there. [Teamup update event](https://apidocs.teamup.com/docs/api/8b5d0d1556103-update-an-event) · [Teamup delete event](https://apidocs.teamup.com/docs/api/260f3631bec7b-delete-an-event)

For an existing single-calendar integration, finish pending jobs and backfill verified visit calendar IDs before enabling the same master in the mirror. Imported visits are matched to existing visits by master calendar ID and Teamup event ID. Once that master is mirrored, edit these events in **Calendars** or on their client card. The original CRM visit and assessment history are retained.

The local demo seeds six mock Teamup masters, each with one sample event. **Calendars** imports them on first open. Dispatch can edit the demo events and Engineer has view-only access. Use **Settings → Teamup connections → Sync now** to repeat an import.

### Teamup staging and production

1. Apply the Supabase migrations through `202612080006_teamup_visits.sql`. Set up an isolated Teamup test calendar and sub-calendar. Create a dedicated, passwordless Teamup link with **Modify** access to the test sub-calendar only. Put the link key in the CRM server’s `TEAMUP_CALENDAR_KEY` and the separate API key in the n8n **Teamup calendar credentials** as `Teamup-Token`. Keep both values out of browser configuration. [Teamup API guide](https://calendar.teamup.com/kb/api-teamup-calendar/)
2. Set `TEAMUP_CALENDAR_ID` to the calendar ID after `/c/` in the Teamup account-access URL. Confirm it matches the `calendar` field in a signed test delivery. Verify the numeric **sub-calendar** ID in Teamup Settings → Calendars. You can also use `GET https://api.teamup.com/<calendar-key>/subcalendars` with the Teamup credential. Add that number to `public.crm_settings.teamup_calendars` using the configuration in the Supabase section above. Optionally set the picker label with `TEAMUP_CALENDAR_LABELS='{"111111":"Test field visits"}'`. [Teamup sub-calendar IDs](https://calendar.teamup.com/kb/sub-calendar-id-number/) · [Teamup account-access URL](https://calendar.teamup.com/kb/glossary/)
3. Under Teamup Settings → Integrations → Webhooks, select event created, modified and removed. Use `https://<CRM_DOMAIN>/webhook/teamup-changes`, copy the generated secret into `TEAMUP_WEBHOOK_SECRET`, and recreate the CRM and worker. The relay forwards the exact body and `Teamup-Signature`. The CRM verifies its HMAC-SHA256, checks the calendar ID, and deduplicates by calendar and delivery ID. Linked events are fetched again by ID. A signed removal plus an unavailable event marks the CRM visit Cancelled. [Teamup webhook overview](https://apidocs.teamup.com/docs/api/4e0ae695f913b-webhook-overview) · [Teamup webhook SDK](https://github.com/TeamupCom/webhook-utils-php)
4. Give engineers account access to the test sub-calendar and have them add it in the Teamup mobile app. Set `TEAMUP_STAFF_CALENDAR_URL` to the account-access URL under `https://teamup.com/c/…`. **Open in Teamup** opens the visit’s date using the employee’s own access. Enable mapping on the Teamup **Where** field for mobile directions. [Calendar link parameters](https://calendar.teamup.com/kb/calendar-link-parameters/) · [Teamup event fields and mapping](https://calendar.teamup.com/kb/how-to-configure-event-fields/)
5. With a sample client, save a tentative assessment and confirm it from the Visits tab. Book a follow-up under the same ISB. Check that the two Teamup event IDs differ and that rescheduling the follow-up changes only its event. Compare Manila times, Where, Who and notes. Edit the address directly in Teamup and check the CRM. Verify a Teamup-only custom field, signup setting and attachment survive CRM rescheduling. Cancel one sample visit from the CRM and another in Teamup and confirm that both CRM records are retained. Use a sample event in the past to verify webhook coverage if the plan includes it.

Teamup Free and Plus deliver webhooks for future events only. Pro and higher also cover past events. Check the active plan under Teamup Settings → Subscription. If a past edit or webhook outage leaves the CRM out of date, staff can request a fresh read with `POST /api/write` and `{"op":"reconcile","id":"<visit UUID>"}`. An unavailable event without a signed removal is flagged for review. [Teamup webhook plan coverage](https://calendar.teamup.com/kb/overview-of-teamup-integrations-with-other-tools-and-apps/)

The create workflow uses `POST /events` and sends the ISB and visit type as the title, Manila-offset start and end times, site address as `location`, engineer as `who`, instructions as HTML-escaped `notes`, and the numeric destination in `subcalendar_ids`. The update workflow fetches the saved event first and sends `PUT /events/{id}` with the matching body ID, current version, required fields, and the CRM edits. If Teamup changed the version, staff choose **Load from Teamup**, review the refreshed visit, then reapply their edits. Changes to Who must match one active CRM engineer. The CRM keeps its visit type and displays a separately edited Teamup title.

The existing cancellation policy keeps the CRM row and its Teamup ID in history. A confirmed CRM cancellation removes the linked event with Teamup’s versioned `DELETE /events/{id}`. Cancelling a tentative visit is CRM-only. Complete the staging cancellation checks in both directions before using the workflow with dispatch data.

An uncertain create records its attempt before the HTTP request. **Retry** searches for the stable `solana4u-<visit UUID>` remote ID in the original booking window. If Teamup returns exactly one reliable match, the CRM links it. If the event moved outside that window or the evidence is ambiguous, inspect the calendar before rebooking. After a definite request rejection, correcting the reported issue allows a new attempt. Use the original test calendar to resolve any pre-upgrade uncertain attempts.

For existing records with `teamup_id` and a blank `teamup_calendar_id`, verify the saved event IDs against their original calendar before assigning the ID. For each verified visit, use the Supabase SQL editor to run `update public.visits set teamup_calendar_id = '<verified calendar ID>' where id = '<verified visit UUID>' and teamup_calendar_id is null;`. Complete this before resuming synchronization for legacy links.

[Teamup API guide](https://calendar.teamup.com/kb/api-teamup-calendar/) · [List events](https://apidocs.teamup.com/docs/api/0f9f896800ffe-get-events) · [Get an event](https://apidocs.teamup.com/docs/api/016e0077fd9cc-get-an-event) · [Create an event](https://apidocs.teamup.com/docs/api/3269d0159ae9f-create-an-event) · [Update an event](https://apidocs.teamup.com/docs/api/8b5d0d1556103-update-an-event) · [Delete an event](https://apidocs.teamup.com/docs/api/260f3631bec7b-delete-an-event) · [Webhook specification and SDK](https://github.com/TeamupCom/webhook-utils-php)

## Windows archive helper

1. Use the designated office PC and install Node.js 24 under the same Windows account that runs the Sync.com desktop app. Confirm that the Sync.com desktop app is signed in and that the existing `04 ASB_LEADS` folder is available on a local NTFS volume. Start with a separate non-production test folder also named `04 ASB_LEADS`.
2. Copy `archive/archive.example.json` to an account-private `archive.local.json`. Set the public CRM HTTPS origin, full archive root path and log path. Set the machine token to the CRM’s `ARCHIVE_TOKEN`. Restrict read access to the designated Windows account and administrators. The helper can also read `CRM_ARCHIVE_TOKEN` from its process environment.
3. Set the exact linked folder name on each CRM client card if the existing folder lacks an unambiguous ISB prefix. When creating a folder, enter its approved name in the client card using the company’s actual naming rule. The helper uses an existing exact folder or a unique folder named by the ISB ID followed by a space. It creates only a single approved folder under `04 ASB_LEADS`.
4. Run `node archive/helper.mjs C:\path\archive.local.json --once`. Verify the file appears under the expected client and that the archive state reads **Saved locally**. Compare a downloaded file with the archive file and confirm a pre-existing file with the same original name remains intact. Each archived filename includes its job UUID.
5. From PowerShell under the office user, run `./archive/install.ps1 -ConfigPath C:\path\archive.local.json`. Supply `-NodePath` if Node is outside PATH. Task Scheduler starts the helper at sign-in and keeps one instance running. Read the configured log and Task Scheduler history for failures.
6. Stop the scheduled task, upload a test document, then start the task again. The CRM file should be downloadable throughout. A lost acknowledgment leaves a lease for up to ten minutes. On retry, the helper confirms identical bytes at its job-specific path and completes the original job. Cloud sync remains unverified in the CRM. Check Sync.com desktop status and verify the test file through Sync.com separately.

For a local demo helper test, use `http://127.0.0.1:3000`, `allowLoopback: true`, and token `local-demo-archive`. Create the demo archive root before starting the helper. Keep that configuration separate from the real Sync folder.

## Operations and backups

- Watch the Administration queue for retry counts and errors. Teamup and archive jobs are persisted in Supabase. The worker runs recovery for uploads whose object arrived before the browser could acknowledge it. Keep one CRM worker on the VPS for routine processing.
- Enable Supabase database backups appropriate to the project. Maintain a separately encrypted copy of the private Storage objects because database backups contain Storage metadata rather than file bytes. Store the source, deployment configuration and a secure copy of the secrets separately. [Supabase backup guide](https://supabase.com/docs/guides/platform/backups)
- Back up the `n8n_state` volume and its encryption key together. For a consistent SQLite copy, stop n8n briefly and archive the volume before restarting the container. Keep Caddy data and the existing office Sync folder in the organization’s backup plan. Test restores in a separate environment with calendar, archive and webhook credentials isolated to staging.
- Keep the CRM secure behind HTTPS. Rotate the archive token in both the CRM and office config if the designated PC changes. Treat writable n8n workflow access as server administrator access.

## Solana4U Field Assessment

The Flutter app uses this CRM's Supabase project to list scheduled engineer assignments and submit photos and notes by Visit ID. Open **Assessments** on an ISB card to see saved submissions and their Google Drive status. See [Field Assessment setup](FIELD-ASSESSMENT.md) for project locations, Drive authorization, and acceptance tests.

## Meta conversations

The CRM **Conversations** page is available to Admins and employees assigned to the Marketing team. It receives new business messages from Facebook, Instagram, and WhatsApp, supports text replies, and lets staff assign chats, link clients, or review a message as a new inquiry. Attachments stay in the original channel. Demo mode seeds sample conversations and keeps replies local.

1. Apply `202612220036_meta_conversations.sql` and its prerequisite `202612220035_employee_teams.sql` if it is pending.
2. In the CRM server's private environment, set `META_MESSAGING_ACCOUNTS` to a JSON array with one entry per authorized inbox. Use `channel` (`facebook`, `instagram`, or `whatsapp`), `accountId` (Facebook Page ID, Instagram professional account ID, or WhatsApp **phone number ID**), `accessToken`, `appSecret`, and a unique `verifyToken`. Instagram uses Instagram Login. Set `META_GRAPH_VERSION` if the app uses a different supported Graph API version.
3. In Meta, use `https://<CRM_DOMAIN>/api/meta/webhook/<channel>` as the callback with that channel's verify token. Subscribe the Page, Instagram account, or WhatsApp Business Account to the messaging webhooks. Use one verification token per app and channel if that callback covers several accounts. Obtain the required permissions and complete applicable app review for the intended audience.
4. Send a test message from an authorized tester and confirm it appears in **Conversations**. Send one test reply from the CRM and confirm it arrives in the original channel.

Admins can select **Import Facebook history** in Conversations to copy existing one-to-one Messenger chats from a configured Facebook Page. The import uses the same message IDs as the webhook, so rerunning it does not create duplicates. It copies text, timestamps, customer names when available, and attachment indicators. Imported chats may appear unread. The amount of history available depends on Meta and the Page token. [Meta Page Conversations](https://developers.facebook.com/docs/graph-api/reference/page/conversations/)

The CRM sends free-form replies within 24 hours of the latest incoming message. Other reply modes and history imports from Instagram or WhatsApp are outside this integration. [Facebook webhooks](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/webhooks-for-pages/) · [Instagram Messaging](https://developers.facebook.com/documentation/business-messaging/instagram-messaging/features/send-message) · [WhatsApp messages](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages)

## Archive client files in Google Drive

Apply the migrations through `202612120019_backfill_client_drive.sql` and configure the account, OAuth credentials, destination folder and private worker as described in [Authorize the company Drive](FIELD-ASSESSMENT.md#authorize-the-company-drive). Set `CRM_CLIENT_DRIVE_ENABLED=true` on the CRM server and run the existing `/api/internal/drive-tick` n8n workflow. `CRM_DRIVE_ENABLED=true` additionally archives submitted field assessments into the client's **Assessments** folder.

For a CRM running on this PC, create a Google Cloud **Desktop app** OAuth client and download its JSON outside the repository. Set `CRM_DRIVE_ROOT_ID` in `.env.local` and run `node deploy/authorize-drive.mjs <desktop-client-json> <drive-account-email>`. Complete consent in the browser. The helper verifies the destination and saves the server credentials in `.env.local`. With `CRM_CLIENT_DRIVE_ENABLED=true` and the CRM running, `npm run worker` can process the Drive queue from this PC in place of the n8n schedule.

Each client gets a folder named with its exact ISB ID under the configured Drive destination. The worker reuses a unique matching folder directly under that destination and verifies its permissions. If the name matches multiple folders, verify the correct folder and map it using `field_drive_folders` before retrying as an Admin. Finalized CRM uploads, including inquiry attachments and calendar-event attachments once linked to the client, go into the client folder. The **Files** tab shows progress and provides the Google Drive link. Drive access follows the destination folder's Google sharing permissions.

The backfill migration queues existing clients and finalized uploads. For a staging check, create a test client with an inquiry attachment, confirm the folder and attachment in Drive, then upload another file from the client's **Files** tab and confirm both uploads are present. CRM contact details, notes, tasks and other structured fields stay in the CRM database.

## Call clients from the browser

1. Apply `202612120018_browser_voice.sql`. The CRM must be available over HTTPS at the configured `PUBLIC_ORIGIN`.
2. In the company Twilio account, create a TwiML App with Voice Request URL `https://<CRM_DOMAIN>/api/voice/twiml` and method **POST**. Enable outbound calls to the Philippines in Voice Geographic Permissions. Choose an outbound caller ID in international format. Use a voice-enabled Twilio number or verify the company number in Twilio. Test that the intended caller ID displays and connects on the mobile networks you use. [Twilio browser calling](https://www.twilio.com/docs/voice/sdks/javascript) · [Philippines voice guidelines](https://www.twilio.com/en-us/guidelines/ph/voice)
3. Configure the CRM server with `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`, `TWILIO_AUTH_TOKEN` (the primary Auth Token for webhook validation), `TWILIO_VOICE_APP_SID`, and `TWILIO_VOICE_CALLER_ID`. Use a server-side secret store or private deployment environment. Set `CRM_BROWSER_VOICE_ENABLED=true` and redeploy the CRM.
4. Add a test client with a Philippine mobile or area-code landline number you control. Open its record in the live CRM, select **Call client**, and allow microphone access. Verify audio in both directions, the displayed caller ID, and **End call**. Twilio bills connected call legs under its [Philippines rates](https://www.twilio.com/en-us/voice/pricing/ph).

The browser uses a short-lived authorization tied to the employee and the saved CRM number. Provider callbacks must be signed by Twilio. Demo mode and installations without Twilio configuration keep the device-dialer link.
