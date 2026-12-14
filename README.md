# Sijillix API and integrated workspace

## Run both apps

Keep Sijillix_bk and Sijillix_fr as sibling directories. Use Node.js 22 or newer. Install the locked dependencies with `npm ci` in each directory on a fresh checkout. The frontend currently tracks node_modules, so reinstalling there can change tracked files.

Configure the backend environment with a reachable `MONGO_URI`, a private random `JWT_SECRET` of at least 32 characters, and optionally `PORT` (default 5000). Keep credentials outside source control.

From Sijillix_bk run `node scripts/fullstack.js` or `npm run start:full`. The script builds the frontend into its dist folder and serves the app and /api together at http://127.0.0.1:5000. Use Ctrl+C to stop. Set HOST explicitly to listen on another interface. Rebuild after frontend changes.

For hot reload, run `npm run dev` in each repository. Vite proxies /api to http://127.0.0.1:5000. Set DEV_API_TARGET in the frontend shell to change that destination.

For a separate API service, run `npm start` or `docker compose up --build -d` in this repository. Compose uses the configured MongoDB URI. Set FRONTEND_URL to the allowed browser origin or comma-separated origins. Build the standalone frontend with VITE_API_URL ending in /api. Run `docker compose down` to stop the container.

To initialize a new database, set SUPER_ADMIN_NAME, SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD and run `npm run seed:admin` once. Create organizations and users through the admin screens.

## Email sign-in

For Gmail, copy [the SMTP template](config/smtp.env.example) to the backend .env.local and fill in SMTP_USER with the complete Gmail address and SMTP_PASS with its app password. SMTP_HOST=gmail selects Nodemailer's Gmail service and uses the signed-in address as the default sender. For a custom SMTP server, set SMTP_HOST to its hostname and supply SMTP_PORT, SMTP_USER, SMTP_PASS and SMTP_FROM. Keep real credentials out of tracked files. Restart the API or recreate the Compose app container after configuration. Password sign-in works without SMTP. Email OTP works independently of CERT_EMAIL_ENABLED, which controls certificate reminders.

POST /api/auth/login with email and password returns a session directly. Alternatively, POST /api/auth/request-otp with email alone returns challengeId, expiresIn and resendAfter. Both accept organizationCode for shared addresses. Submit challengeId and a six-digit code string to POST /api/auth/verify-otp to obtain a session. POST /api/auth/resend-otp takes challengeId and returns a replacement challenge. Codes expire after five minutes and allow five guesses. Resending requires a 60-second wait. Start over after expiry. Tests intercept Nodemailer messages locally.

## API contracts

Prefix these paths with /api. Health and the four sign-in endpoints are public. Supply the access token in the Authorization header using Bearer authentication. Sign in again after upgrading or changing access. Super admins pass organizationId as a query parameter for scoped modules. Ordinary users use the organization from their session.

| Path | Methods | Purpose |
| --- | --- | --- |
| /health | GET | Database readiness |
| /auth/login | POST | Email and password, plus organizationCode for duplicate accounts |
| /auth/request-otp | POST | Request passwordless sign-in by email |
| /auth/verify-otp | POST | Exchange a single-use email code for a session |
| /auth/resend-otp | POST | Replace the pending code |
| /auth/me | GET, PATCH | View profile or update your own name |
| /auth/me/password | PATCH | Change password with password and newPassword, then sign in again |
| /organizations | GET, POST | Platform administration |
| /organizations/:id and /organizations/:id/status | PATCH | Details or active flag |
| /users | GET, POST | List or provision accounts |
| /users/:id | PATCH, DELETE | Edit or permanently remove an account |
| /employees and /documents | GET, POST | List and create records |
| /employees/:id and /documents/:id | PUT, DELETE | Edit or remove a record |
| /documents/:id/file | GET | Download a private attachment |
| /tasks | GET, POST | List and create tasks |
| /tasks/assignees | GET | Active users in scope |
| /tasks/:id | PATCH, DELETE | Edit, assign or delete a task |
| /dashboard | GET | Counts and task status |
| /auditlogs | GET | Latest 100 recorded changes for administrators |

A document's employeeId references the employee MongoDB _id. Removing an employee clears this link and retains the documents. The optional attachment field contains bare base64 with attachmentName. PDF, JPEG and PNG files up to 1 MiB are stored in MongoDB. Set removeAttachment to "yes" to clear the file. File signature checks do not scan for malware.

At 08:00 Asia/Riyadh the running API marks past active documents expired and creates renewal tasks for active documents due within 30 days. Each document and expiry date has one renewal key. Changing the date or deleting the document closes outdated renewal tasks. Activity logging is asynchronous and best effort.

## Verification

Run `npm test` for HTTP integration checks. The tests use a temporary local MongoDB instance with a generated secret and download a MongoDB binary on first use. They do not use the configured database.

## Organization announcements

In Notifications, a super admin can use **New announcement** without first choosing an inbox. The inbox picker controls which organization is displayed. The separate Organizations field determines delivery. It starts with the selected inbox, if any. Select one or more active organizations or use **Select all active organizations**. Review the list before sending.

Each selected organization receives its own in-app message. The sender sees it as read. Other users can mark their copies read independently. No email or WhatsApp message is generated. If some deliveries are unconfirmed, use **Retry failed** in the same dialog to reuse the original batch reference and avoid duplicates.

## Certificate management

Open Certificates to register a company or employee certificate. The Documents screen continues to use the existing document collection. No records are migrated. Organization admins manage types, required employee types, the logo and notification settings. Managers can create, edit and submit certificates for review. Administrators can verify, approve, reject or archive them. Viewers can read and download records in their organization.

Expiry and verification are separate. Expired means the date passed in Riyadh. Critical covers today through day 7, expiring soon covers days 8–30, upcoming expiry covers days 31–60 and valid covers later dates. Pending renewals keep the current version until approval. Verified certificates need renewal to replace the file or expiry date. The dashboard measures verified, unexpired certificates over the active register. Department coverage counts active employees with every required certificate verified and unexpired. Set those types on Certificate types.

The daily 08:00 Asia/Riyadh job runs while the API is running. Default reminders are 90, 60, 30, 15, 7, 1 and 0 days before expiry, plus one overdue notice. The job creates an assigned renewal task at 30 days or less. The same renewal key prevents repeats. The reminder list stores the latest 200 events for display. Outbound delivery is best effort. Check failed delivery status in Notifications. Missed intervals are not backfilled and failed messages are not automatically retried.

### Configuration

The API loads process variables first, then .env.local, then .env. Put real credentials only in the deployment environment or an untracked .env.local. For Docker supply private values as container environment variables. Restart the API after edits.

| Variable | Use |
| --- | --- |
| PUBLIC_APP_URL | Public API origin without /api. Set this before issuing QR codes. Localhost links only work on the local machine. |
| SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM | Nodemailer login codes and reminder emails. |
| CERT_EMAIL_ENABLED | Set true to allow the organization email switches described below. |
| CERT_S3_BUCKET, AWS_REGION | Optional private S3 bucket for new certificate attachments. Otherwise use MongoDB. Keep the original bucket configured to read existing S3 files. |
| CERT_OCR_ENABLED | Set true for explicit user-triggered AWS Textract extraction. The selected file is sent to AWS. Check suggested certificate numbers and ISO dates before saving. |
| CERT_WHATSAPP_ENABLED | Set true and enter a consenting recipient in Settings. |
| TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_WHATSAPP_FROM, TWILIO_CONTENT_SID | Twilio approved WhatsApp sender as +country-number and approved template with variable 1 for title and variable 2 for expiry. |

Use the AWS SDK credential chain, preferably a deployment role. Grant object read and write for the configured private bucket and DetectDocumentText only if OCR is enabled. No credentials are sent to the frontend. Keep the S3 bucket private. S3 applies to new certificate attachments; existing general documents remain in MongoDB. Attachments support PDF, PNG and JPEG up to 1 MiB. The logo limit is 128 KiB.

### Email preferences

With SMTP configured, sign-in codes and password-change notices work independently of the organization switches. Password changes by an administrator notify the previous email address. Sign-in codes expire in five minutes. No second message is sent when a code expires.

Set CERT_EMAIL_ENABLED=true and use Settings in each organization to opt into any of the following.

- Certificate expiry emails go to the responsible user, or active organization admins when unassigned. The first overdue notice also goes to active admins. Duplicate recipients receive one copy.
- Verification and renewal emails notify active organization admins when a renewal awaits review. Approval or rejection goes to the submitter and responsible user. Initial verification goes to the creator and responsible user if they are active members of the organization.
- Task assignment emails go to the new assignee on manual assignment or reassignment. Automatically generated renewal tasks use the expiry reminder schedule.

Activity notices are best effort. An email failure does not roll back a saved task, certificate or password change.

The QR link is public to anyone with its random URL. It returns the type, number suffix, expiry and organization verification status. It does not authenticate an external issuer. Archiving disables the QR. The endpoints under /api/certificates otherwise require authenticated organization scope. Super admins supply the organizationId query parameter.

Use Reports to download a template or export the current register. Import up to 500 plain XLSX rows per file (1 MiB). Keep the template headers, enter dates as YYYY-MM-DD, use an existing certificate type, and use the employee business ID or leave it blank for company records. Preserve leading zeroes by using text cells. The import creates unverified records. Attachments are added separately.

Arabic, dark mode and Hijri display preferences are per browser. Date input and Excel interchange use Gregorian dates. The Hijri switch adds Umm al-Qura dates to the Gregorian calendar grid. User-entered names, types and notes retain their original language.
