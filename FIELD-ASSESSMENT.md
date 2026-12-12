# Solana4U Field Assessment setup

The CRM, Supabase migrations, and n8n workflow are in `C:\Users\Solana4U Inc\Documents\transition_proj`. The Flutter app and Android instructions are in `C:\Users\Solana4U Inc\Documents\solanamobileapp`. The CRM README referred to a separate Flutter survey app. Its source was unavailable in the inspected workspace and neighboring project folders, so the mobile app starts from a new Flutter project.

## Supabase and CRM staging

1. Start with an isolated CRM staging deployment and Supabase project. Apply the CRM migrations through `202612120016_field_directory_uploads.sql`. Deploy the CRM with its standard Supabase settings. Give the mobile app the same project URL and publishable key.
2. In CRM Settings, approve a test **Engineer** and office staff member with **Dispatch**, **Sales/Intake**, or **Admin** access. Use fabricated clients. Give the engineer a **Scheduled** Site Assessment and a **Scheduled** Follow-up Visit on the same ISB. Assign another visit for that ISB to a second engineer. Teamup-only events need a linked CRM Visit ID before they can become app assignments.
3. The **Assessments** tab shows finalized assessments and legacy text-only assessments. Field submissions have one record per Visit ID. Reassigning a visit before submission invalidates the former engineer’s server draft. The phone stores unsaved files in Android’s app-private storage and accepts up to 12 images, 10 MB each.
4. Office staff can open the assessment while Drive is unavailable. An Admin can retry an errored or review-state job in the tab. Removed or replaced draft objects may remain in the private bucket without an authorized read path. If clearing older drafts, use the Storage API and delete only verified unreferenced objects under the company’s retention policy.

## Client directory and general uploads

The mobile Client Cards directory reads all CRM clients and ISB cards from Teamup calendars visible to the employee. It exposes the client name, ISB, date, and address. Imported Teamup descriptions stay out of the field directory.

On a card, **Upload files or pictures** records the attachment in the existing private CRM Files workflow. On a Teamup-only card it attaches to the selected event. Office staff can find the attachment in the imported card's Files tab once the CRM view refreshes. When staff link that event to a CRM client, its field attachments move onto the linked client's Files tab. Assigned-visit assessment submissions continue to use the separate Assessments and Google Drive workflow.
## Authorize the company Drive

1. In the company Google Cloud project, enable Drive API and configure a Workspace-approved OAuth web client for the company’s dedicated automation account. Grant the account write access to the intended staging root. Request offline consent using `access_type=offline` and Drive scope `https://www.googleapis.com/auth/drive` so it can inspect and reuse existing folders. Limit the account’s Drive membership and access to the intended archive area. Use the registered redirect URI and the Google authorization-code exchange to obtain a refresh token. [Google OAuth server guide](https://developers.google.com/identity/protocols/oauth2/web-server)
2. Set `CRM_DRIVE_OAUTH_CLIENT_ID`, `CRM_DRIVE_OAUTH_CLIENT_SECRET`, and `CRM_DRIVE_OAUTH_REFRESH_TOKEN` in the CRM server’s private environment or secret store. Set `CRM_DRIVE_ACCOUNT` to the expected Google email, `CRM_DRIVE_ROOT_ID` to the approved archive parent, and `CRM_DRIVE_SHARED_ID` to the Shared Drive ID when applicable. For a Shared Drive root, the root and Drive IDs can be the same. Keep `CRM_DRIVE_ENABLED=false` and create a dedicated random `CRM_DRIVE_WORKER_TOKEN`.
3. From the private deployment network, send `POST /api/internal/drive-check` to the CRM with `Authorization: Bearer <CRM_DRIVE_WORKER_TOKEN>`. Compare the returned account, root and Shared Drive ID with the Workspace administrator’s records. The check reads root permissions and verifies the account can add children. Confirm company office accounts can open the test folder and that public link access is disabled. The worker checks for public access and does not change sharing.
4. Identify the test ISB’s folder **directly under the configured root** and store its verified ID in the CRM with the SQL below. Existing Sync.com archive folder names use a separate setting. If multiple **Assessments** folders exist, check the correct folder and explicitly set `assessments_folder_id` in this mapping before retrying.

```sql
insert into public.field_drive_folders (client_id, client_folder_id)
select id, '<verified test client folder ID>'
from public.clients
where isb = '<sample ISB>';
```

5. Import `n8n/field-assessment-drive.json`. Select an n8n **Header Auth** credential named **CRM assessment Drive worker**, with header name `Authorization` and value `Bearer <CRM_DRIVE_WORKER_TOKEN>`. The workflow calls `http://crm:3000/api/internal/drive-tick` on the private Compose network. Update the URL if you use a different internal hostname. The existing Caddy configuration blocks this route from the public internet.
6. In staging, set `CRM_DRIVE_ENABLED=true`, recreate the CRM container, and publish the workflow. Run the acceptance checks against a test folder. Before enabling the production worker, repeat the read-only check with the actual company account and root, verify the ISB mapping and office permissions, and perform the isolated write check inside the company Drive. Keep the production flag disabled until those checks pass.

The worker reuses the mapped client folder and its verified **Assessments** child, or creates that child if none exists. It creates a per-submission folder named `YYYY-MM-DD - Visit type - Submission ID` using the Philippine submission date. It reserves and saves each Google ID before writing the folder, photo or `Assessment.txt` and verifies the item on retry. [Google Drive create and retry behavior](https://developers.google.com/workspace/drive/api/guides/create-file)

## Staging acceptance checks

1. Sign in on Android with the sample engineer account. Open the Site Assessment card and compare its ISB, address, and Philippine time with the CRM. Capture two photos, enter a description and captions, and save. Sign in as office staff and open the same ISB’s **Assessments** tab. Inspect both previews and downloads, the description, engineer and date, and the entry in **Activity**.
2. On a fresh visit, disconnect after the first upload succeeds. Reopen the app and check that it still has its on-device draft. Reconnect and retry. Check one submitted assessment and the intended photo count. Repeat with a loss of connection as finalization returns.
3. Stop the n8n workflow before saving a test visit. Confirm the assessment is visible with **Drive archive pending**. Restore the workflow and inspect the mapped test folder for both files and `Assessment.txt`. Open it through the CRM link as office staff. Repeat with a controlled Drive interruption after a successful file write and check that the same folder and file IDs are reused.
4. Complete the follow-up on the same ISB. Check two Visit IDs in the CRM and two submissions under the same **Assessments** child. Sign in as the first engineer and attempt to prepare the second engineer’s visit and upload to that engineer’s Storage path. Both must be denied. Check that unauthenticated photo requests are denied.
5. For the missing-mapping case, use a sample ISB without a Drive mapping. Confirm **Drive archive needs review** and that no folder was created for the submission. Add the verified staging mapping and retry as Admin.

Run `node --test tests/field-assessment.test.mjs` in the CRM to exercise the database and mocked Drive worker. To include the browser check, build the CRM, set `CRM_FIELD_BROWSER` to an installed Chromium executable, and run the same test. The browser check uses fabricated data in the CRM demo.
