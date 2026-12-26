# Internship module

The dedicated internship service uses MongoDB and WebSockets for applications,
accounts, offers, onboarding, work, certificates, messages and notifications.
Its routes are `/careers/intern`, `/intern/portal` and `/intern/dashboard`.
The company workspace at `/dashboard` is separate; visitor presence is another
protocol hosted by the same `realtime-server` process.
Previously saved browser demo data is left in place and is not imported.

## Local setup

Install the repository dependencies and the Bun dependencies in
`backend/realtime-server`. Configure `INTERNSHIP_MONGODB_URI` in
`backend/realtime-server/.env` with a MongoDB Atlas replica-set connection string and
database name. The database user needs permission to create indexes, use
transactions, open change streams and store GridFS files. Do not commit this file.
The sample settings are in `backend/realtime-server/.env.example`.

```sh
npm install
cd backend/realtime-server && bun install && cd ../..
npm run dev
# In another terminal:
npm run realtime:start
```

The unified realtime service defaults to `0.0.0.0:3003`. Set
`NEXT_PUBLIC_INTERNSHIP_BACKEND_URL` in the website's local environment if it
runs elsewhere. `INTERNSHIP_MONGODB_URI` must point to the service's MongoDB
database. `REALTIME_ALLOWED_ORIGINS` must list the website's exact browser
origins; `INTERNSHIP_SITE_ORIGIN` is the website origin used to check whether
applications are enabled. Restart the relevant process after changing
environment settings. For production configure a shared, random
`INTERNSHIP_JWT_SECRET` of at least 32 bytes and use HTTPS. On a local
development machine, an absent secret is generated in the ignored
`backend/realtime-server/.data/intern-jwt-secret` file.

The previous `NEXT_PUBLIC_INTERN_BACKEND_URL` and `INTERN_*` names remain
deprecated fallbacks for one compatibility cycle. Canonical names take
precedence, and using a deprecated name emits a clear warning.

The public catalog is shared with the website from
`backend/realtime-server/src/modules/programs/opportunities.mjs` and included as
`opportunities` in public and authenticated snapshots. New `application.submit`
commands require `programId` and `schedule` (`part_time` or `full_time`); a
stale `roleId` from old clients is accepted and ignored. The service stamps
`workMode: "remote"` and the configured duration; client values cannot override
these terms. Administrators can edit the duration as free text in General
settings, up to 120 characters. New applications keep the duration that was
active when they applied, while historical applications retain their original
data and display “Not provided” for missing choices. The choices appear in the
live internship dashboard, candidate portal and application CSV exports.

On first start the service also adds three Olentra Launchpad roles as closed drafts:
Business Development Intern, Social Media & Creative Content Intern and SEO & Organic
Growth Intern (`launchpad-roles.mjs`). Each comes with its content, a one-month part-time
length and fee and stipend of ₹0. They stay hidden until staff
review and publish them under Roles, then switch them open. This import runs once; a role
edited or deleted afterwards is never overwritten or re-created. On a role's Application
form tab, "Name of the link field" renames the GitHub/portfolio link for roles that want
something else (for example "Portfolio or work samples").

The service initializes only the Software Engineer Intern program as a published role and keeps it closed with
no fees or stipends configured. Staff must set the real amounts and enable the
track in `/intern/dashboard/settings` before applicants can submit. Website
feature switches must also allow internships and applications. No demo accounts
or applications are automatically added.

To explicitly create the first test internship admin, run the following from the project
root, entering a test email and password when prompted. Choose a password with
at least 12 characters; the command stores an Argon2id hash and does not print
the password. Use a test address that does not belong to a real person.

```sh
read "INTERNSHIP_TEST_STAFF_EMAIL?Test staff email: "
read -s "INTERNSHIP_TEST_STAFF_PASSWORD?Test staff password: "
export INTERNSHIP_TEST_STAFF_EMAIL INTERNSHIP_TEST_STAFF_PASSWORD
npm run internship:bootstrap
unset INTERNSHIP_TEST_STAFF_EMAIL INTERNSHIP_TEST_STAFF_PASSWORD
```

The bootstrap command is for an empty staff setup. When upgrading an existing
staff account instead, set `INTERNSHIP_INITIAL_ADMIN_EMAIL` to that account's
exact email and run `npm run internship:promote-admin`. Only that account is promoted;
other legacy staff accounts remain unassigned. The command does not change its
password. Once an admin exists, they manage staff from **Staff & Roles** in the
internship dashboard.

Admin has all internship permissions. The starter non-admin roles are manager,
recruiter, mentor, and viewer. Viewers see aggregate statistics and project
summaries without applicant profiles or private messages. An admin can adjust
limited permissions or create custom roles; final decisions and staff
management remain admin-only. Some permissions require related read access;
the role editor selects these dependencies automatically. Each person has one
staff role. Changing a role, disabling an account, resetting its password, or
editing its role's permissions signs affected staff out. Staff changes are
recorded in the internship audit log, and the last active admin cannot be
disabled or demoted.

These `read` commands use the default macOS zsh shell. Application receipts contain
reference IDs and a review estimate, without a portal link. Selection sends a
single-use activation link. Requested sign-in links require Selected/Joined status.
Application and workflow emails use a transactional outbox with retries. The realtime
service renders templates and calls email-server via `EMAIL_SERVER_URL` and
`EMAIL_DELIVERY_TOKEN`. Only email-server holds `SMTP_USER` and `SMTP_PASS`.
Missing configuration or failed delivery returns a failure, allowing queued jobs to
retry; no environment treats missing credentials as a successful send. An admin can also create an
account or reset an intern's password after verifying their identity; resetting
the password invalidates existing sessions.

## Internship roles

Each internship role is a document in `intern_programs` (its id is also its web
address, e.g. `sales-executive`). Its public text, lists and images live in
`intern_program_content` as a staff-only `draft` and a `published` copy;
every publish adds an immutable row to `intern_program_revisions`. The schema
and limits are in `modules/programs/role-content.mjs`, shared with the website.
The original Software Engineer Intern content is seeded once from
`modules/programs/default-content.mjs`, which the website also uses as a fallback.

- `program.*` commands: `list`, `get`, `create` (blank or a copy), `saveDraft`,
  `publish`, `discardDraft`, `restore` (a revision into the draft), `archive`,
  `unarchive`, `reorder`, `previewToken` and `delete` (never-published roles
  without applications only). Content writes take `expectedVersion`; a stale
  version is rejected with `CONFLICT`. Every change is in the staff audit log
  (area `programs`).
- `program.configure` (open to applicants, fee, stipend) applies immediately to
  any role that isn't archived; a draft role must be published first.
- Permissions: `programs.view`, `programs.edit`, `programs.publish` and
  `media.manage`, granted in **Staff & Roles**. Admins have all of them.
- Drafts and archived roles never reach visitors, insights or public intake. An
  admin's test application may target a draft role.
- Staff manage roles at `/intern/dashboard/roles`: a draft is edited and
  previewed with the same card components the careers page uses, then
  published. Fee, stipend and the applications switch save immediately. The
  careers page reads each published role's card from the catalog and falls back
  to the built-in Software Engineer content while it loads.
- **One role or several.** With one visible role the careers page shows its
  full card (`components/intern/RoleCard.jsx`: every detail and list). With two
  or more (and role pages switched on) it shows a heading and a grid of compact
  cards (`RoleSummaryCard.jsx`: name, summary, terms and the first four "what
  you'll work on" lines), each linking to the role's own page for the rest. The
  application form then offers the open roles as cards (up to six; a longer
  list uses a menu). The editor's Preview tab shows both cards.
- **Artwork.** A role's illustration is one of the two 3D pictures on the art
  sheet (Book, Trophy) or an icon on a glass tile in the role's colour
  (`RoleArt.jsx`; names in `ROLE_ART`). An uploaded cover image replaces it.
- Each published role has its own page, `/careers/intern/<id>`, rendered on
  the server from the catalog and refreshed at most once a minute. It shows:
  - the card details, the description (Markdown), prerequisites, the photo
    gallery and the role's FAQ;
  - schema.org `JobPosting` data while the role accepts applications, plus
    `FAQPage` and breadcrumb data. For a remote role, the posting's
    `applicantLocationRequirements` lists the countries set under the role's
    Search & sharing tab ("Where applicants can be", India by default), and
    the page shows the same countries ("Open to applicants in …"), as Google
    requires.

  Role pages follow the website switch "Careers (internships) › Intern
  roles". The sitemap lists every published role. The dashboard's
  **Page preview** opens the page with the saved draft through a 15-minute
  preview link that is not indexed.
- Each role's **Application form** tab makes LinkedIn, GitHub/portfolio and the
  introduction video required, optional or not asked. The careers form and
  `application.submit` both apply it (hidden fields are never stored).
  `/careers/intern?role=<id>` preselects an open role.
- `GET /intern/public/catalog` returns the published roles and the intake
  window (cached, with an `ETag`). `GET /intern/public/catalog/preview?token=`
  returns one draft for a 15-minute preview token from `program.previewToken`.

### Working with several roles

- Badges, the dashboard's role chart and Certificates show each role's name in
  its accent colour (stored on the role when it is published). Analytics can
  chart one role at a time; monthly counts carry a per-role breakdown.
- Projects store the role's id (`programId`) as well as its name; older projects
  get their id from the name once, at startup.
- Learning resources, announcements and handbooks can be aimed at any role that
  isn't a draft. A handbook's audience has `programIds` next to batches and
  schedules; none chosen means every role.
- An invitation campaign can be for one published role: the email names it and
  the link (`?invite=…&role=…`) opens the form with it chosen. Without a role
  the email speaks about the internship in general.
- Filters and pickers leave draft roles out, except the Applications tabs in
  Test mode, where test applications can use them.
- An unknown `/careers/intern/<role>` address answers 404 from the website's
  proxy, which keeps a one-minute list of published role ids (refreshed early
  for a role it hasn't seen).

### Per-role assignment, screening and terms

- **Assignments.** Candidates are tested before selection with public assignments
  (Public assignments page). The Day-1 assignment for interns who accepted an
  offer was removed on 2026-12-08; old rows stay in the `assessments` collection
  and are still erased with the person.
- **AI resume screening.** Applications to roles other than the original one are
  scored with a role-aware prompt (`ROLE_PROMPT_VERSION`): the role's work areas
  and skills, plus the role's optional "What we look for" notes. The same five
  criteria and fairness rules apply. The original role keeps the original
  prompt and `PROMPT_VERSION` unless notes are added.
- **Length and schedules** (`program.setTerms`, applied at once). A role can
  set its own internship length and offer only part-time or full-time. New
  applications record the role's length, offers use it, and an offer preview
  goes stale when it changes. Bulk offers can't mix roles of different lengths.
- **Offer letter terms.** Offers issued from 3 Dec 2026 use role-neutral
  terms: interns work under their mentor and team leads, and the
  intellectual-property clause covers all work product (software, designs,
  documents, presentations, research, and sales and marketing materials).
  Offers issued earlier keep the engineering wording they went out with, by
  their issue date, so a re-downloaded letter never changes. Both PDF builders
  (`offer-letter-layout.mjs` and the website's `offer-letter-pdf.js`) must stay
  identical.
  The application deadline stays shared; close one role early with its
  Accepting applications switch.

### One application per role

- **Applications.** A person can apply once for each role with the same email.
  Applications are unique on `{email, programId}`; the old `email_1` index is
  dropped at startup once the new one exists.
  - The "already applied" message names the role.
  - Duplicate detection (same LinkedIn) ignores the person's own applications
    to other roles.
  - Staff see the person's other applications on the applicant page.
- **One account per person.** An intern account holds all of their
  applications (`applicationIds`, with `applicationId` as the main one).
  - A sign-in link for a second role adds that application to the existing
    account.
  - "Create account" for a person who already has one links the application
    instead.
  - Each sign-in session works on one application (`sessions.applicationId`).
    `POST /intern/auth/switch-application` moves it, and the portal's profile
    menu lists the person's applications.
  - Selection emails sign in to the application they are about.
- **Invites.** A campaign for one role skips only people who applied for that
  role. Its link can't be used for another role.
- **Erasure.** Erasing an application removes the account only with its last
  application. Otherwise the application is taken off the account, and queued
  emails go only for that application. Everything recorded about the person
  goes, including attendance, AI reviews, handbook progress and team places,
  and they are taken off Zoom meetings and out of Quidlo first. Only the staff
  log stays. GitHub and Slack access records go once the next sync has used
  them to take the access away.
- **Rolling back below this change:** after anyone has applied for two roles,
  older code can't recreate the unique `email_1` index, and the service won't
  start. Drop that index line, or remove the second applications, before
  rolling back.

## Careers page text

The **Careers page** tab under Internship roles edits the text on
`/careers/intern` that isn't about one role. It is drafted, previewed and
published like a role (`program.careers.*`), with revisions and an audit trail
(area `programs`).
- **What it covers.** Content lives in `modules/programs/careers-content.mjs`,
  shared by the service and the website:
  - the top of the page: label, title and highlighted word, tagline,
    description, work mode, schedule, and an optional picture that replaces
    the illustration;
  - the heading above the role cards (label, title, introduction), shown once
    the page lists more than one role;
  - "Why choose Olentra" (up to 6 highlights);
  - the general prerequisites (each role's page keeps its own);
  - the general FAQ questions;
  - the contact email beside the FAQ and in the "applications closed" message.
- **Automatic answers.** FAQ questions answered from live data stay automatic:
  duration, stipend, fee, what interns work on, how to apply, the deadline and
  applying more than once. The general questions keep their place among them,
  and new questions appear at the end.
- **Storage.** The document is `intern_site_content/careers`; revisions are in
  `intern_site_content_revisions`. At startup, today's text is imported once as
  revision 1.
- **Reading it.** The catalog includes the published text as `page`. Any
  section it lacks uses the built-in text, so the page never shows blanks.
- **Preview.** `program.careers.previewToken` gives a 15-minute link,
  `/careers/intern?preview=<token>`, that shows the draft and is not indexed.
- **Permissions.** Viewing needs `programs.view`, editing `programs.edit`, and
  publishing `programs.publish`.

## Success story photos

Admins can add a photo to an intern's success story (Certificates › Success
stories, `story.setPhoto`).
- The picker offers only photos of people with consent recorded in the media
  library.
- The photo becomes public when the story is approved (or at once, for a story
  that is already live). The careers page shows it in place of the initials,
  which now use the role's colour.
- A reworded story keeps its photo and goes back for review.
- Erasing the applicant deletes a photo that only their story used. Its record
  is marked deleted (description and consent cleared), and its stored bytes are
  removed by the media service (`purgePending`, also run at startup). A photo
  also used by a role or the careers page is kept.

## Careers images

The **Media library** tab under Internship roles holds role cover images,
the careers page picture and photos of interns.
- **Upload.** The dashboard resizes each image in the browser to 480, 960 and
  1600 px (never enlarging it) and re-encodes it as WebP, or as JPEG in browsers
  that can't write WebP. This drops camera and GPS metadata before upload.
  `POST /intern/media` (staff with `media.manage`) then checks every size again
  (`modules/media/image-inspect.ts`): WebP or JPEG only, real dimensions read
  from the file, animation refused, EXIF/XMP and comments stripped.
- **Storage.** Bytes go to the clean OCI bucket when object storage is on,
  otherwise the GridFS bucket `intern_media_files`. Records are kept in
  `intern_media`, and every upload, edit and deletion is audited.
- **Visibility.** An image stays private, served only through signed one-hour
  links for staff previews, until a role or the careers page that uses it is
  published, or a story with it is approved. Publishing
  makes it public at `GET /intern/media/<id>/<width>`, cached for a year.
- **Photos of people.** Each one must record the person's name and how they
  gave consent before anything using it can be published. While it is public it
  can't be changed into an ordinary image.
- **Deleting.** An image in use by any role or the careers page (draft or
  published) or by a story can't be deleted. The library shows where each image
  is used.

## Workflow

1. The applicant submits their track, role, schedule and resume, opens the
   confirmation email's sign-in link, and follows their status in the portal.
2. An admin selects the applicant and sends an offer. The applicant accepts it and
   submits their onboarding details. An admin approves onboarding, making them an
   active intern.
3. Staff assign the intern to a project. New projects are submitted whole: each
   intern presses **Submit project** when the work is finished, with no tasks needed.
   Staff can choose **Task by task** instead, and create tasks. Authorized staff can
   request changes, and an admin approves the latest version. See
   [Submitting a project](#submitting-a-project).
4. An admin completes the internship after required tasks and projects are approved and issues
   the certificate. The certificate is created once and appears in the portal.
   While the internship runs, a daily work-standards check warns interns whose
   work stalls (three warnings, then the internship is paused); see
   [Intern work standards](intern-warnings.md).
5. Each side can use in-app messages and notifications. Configured email
   delivery sends sign-in links and workflow notices; unrelated third-party
   integrations remain unavailable.

Staff review real applications at `/intern/dashboard`. The separate company
workspace's `/dashboard/careers` sample screens do not manage these records;
its “Open live internship dashboard” action links to the real workflow.

Production website feature controls use the realtime service's shared store
when a backend URL is configured. Development defaults to the shared local
file; an explicit `OLENTRA_FEATURE_STORE_PATH` override is preserved.

Attachments are streamed through the internship service's small HTTP file
endpoints to GridFS. Internship commands use WebSockets. Session-cookie
endpoints support sign-in and refresh; the separate HTTP business-request
fallback is not implemented yet.

Sign-in, refresh, and logout use HTTP endpoints on the internship service. A
successful sign-in returns a short-lived access token and sets an HttpOnly
refresh cookie; the browser authenticates its WebSocket using the access token.
Internship actions and updates then use that WebSocket.

Temporary database failures are reported as service unavailability rather than
invalid credentials. If a refresh response is lost, the same browser request
can safely recover the rotated credential for 60 seconds; a lost response that
cannot be retried within that window may require another sign-in. The browser
limits each HTTP authentication request to 15 seconds; the service permits 30
seconds of HTTP idle time. These limits prevent indefinite waits or premature
connection resets; they cannot make an unavailable network or database fast.
If logout cannot reach the service, the browser prevents silent session
restoration and retries revocation before the next explicit login in that tab.
Until that retry succeeds, the server-side session may remain valid until it
expires.
Some browsers copy session storage when a tab is duplicated. Two tabs that
inherit the same session context can conflict if they refresh concurrently;
until per-tab coordination is added, use independently opened tabs for separate
test accounts. A refresh-token replay conflict requires signing in again.
On supported MongoDB 8 deployments, the service verifies transactional bulk
write support before batching settings changes; otherwise it uses the existing
sequential transaction path.

### Copying projects from another batch

**Copy from a batch** on the Projects page copies projects into the batch chosen in the top
bar (`project.copyMany`, up to 50 at a time, for staff who may manage projects; not mentors, who couldn't open a
project with none of their interns on it).

- Only the project is copied: name, description, plan, role, artwork and how interns submit
  it. Interns, teams, links, tasks and submissions stay with the original.
- Every copy gets the due date chosen in the window and starts "In progress" with nobody on
  it, so no one is emailed until interns are added.
- A project whose name the batch already has is skipped, so copying twice is safe.
- `copiedFrom` keeps the original's id. The two are separate after that.

### Submitting a project

`handIn` on a project says how its interns submit: `"project"` (the whole project,
the default) or `"tasks"`. On a whole project, `project-work.ts` keeps one task of
kind `"project"` for each active intern on it, so submissions, reviews, reminders,
warnings and the certificate rule work as they do for tasks.

- The name, due date and "required" follow the project. **Give more time** moves one
  intern's date only.
- Work can be replaced until it is reviewed; the older version is kept as
  "Replaced". Late work is accepted and marked.
- An intern who leaves before submitting takes nothing with them; submitted work is
  treated like a task.
- A project can't change to task by task once someone has submitted it.
- Interns are emailed each time their work is reviewed.
- Each row of the **Project submissions** list links to the intern's latest work: every
  link they sent and their file (`submission` on `task.list` rows with `kind: "project"`,
  for staff who may see submissions).
- Several submissions can be reviewed at once with `submission.reviewMany`: one decision
  and message, up to 100 at a time. Each goes through the single review with the version
  the reviewer saw, so newer versions are skipped, and only admins can approve.
- Projects from before this existed are set once, when the server starts: an
  unfinished project with no tasks is submitted whole, every other stays task by
  task. Nobody is notified.

In the preview, `__mock?candidate=active` has a whole project ("Supermarket
website"); `projectReview=changes` or `approved` reviews what you submit, and
`handbookLock=1` or `internPaused=1` holds submissions back.

## Verification

```sh
npm run internship:test
npm run presence:test
npm run internship:bench
npm run internship:bench:latency
npm run test:naming
npm run build
```

Internship integration tests and benchmarks require the explicitly isolated
`INTERNSHIP_TEST_MONGODB_URI` (the previous `INTERN_TEST_MONGODB_URI` remains a
deprecated fallback). They create unique, prefixed test collections and remove
only those collections; they never fall back to the runtime database URI. Use
a dedicated test database and do not run them against production data. The
`internship:test` command fails when that isolated URI is absent. The realtime
deployment workflow provisions a disposable replica set and must pass the full
integration suite before deployment. Tests use mocked or offline email delivery.
The benchmark creates synthetic applications and reports latency and process RSS;
it is a small baseline, not an enterprise capacity guarantee. The latency
benchmark uses a separate isolated database prefix and a local ephemeral
service to measure sign-in, WebSocket authentication, snapshot load, and
settings saves. It runs eight sequential samples by default; set
`INTERNSHIP_BENCH_SAMPLES` (2–50) to choose another sample count. Each run
removes only its own collections. Run it without competing Atlas tests for more
meaningful measurements.

On the development machine on 2026-11-08, a cold Atlas run took 4,024 ms for
the 50 reads, with p50 113 ms and p95 2,020 ms; the benchmark process RSS went
from 34 MiB to 42 MiB. This includes database network and connection-pool warmup
and is not a WebSocket end-to-end latency or multi-region load test. Measure
again in the intended deployment region before deciding on capacity.

Application, message and notification histories use paginated queries. Staff
directory queries also page interns, projects, tasks, submissions and
certificates; the intern portal still uses bounded per-account snapshots (500
projects and certificates, 1,000 tasks and submissions). Analytics share a
two-second cache and are invalidated by relevant database changes. At larger
scale, measure the joins and aggregation queries and consider denormalized
search indexes and incrementally maintained analytics. Announcements currently
enumerate recipients within one transaction; a durable fan-out queue or scoped
audience topics are needed before sending to very large audiences.

The browser keeps a command's retry key in memory after an ambiguous network
failure, including a manual retry of the same action. Reloading the tab clears
that retry cache; persisted retries across browser restarts are not implemented.

## Internship insights on the careers page

`/careers/intern` shows live public numbers from `insights.subscribe`
(`modules/insights/insights.service.ts`), covering the roles accepting
applications:
- headline numbers (applications, roles, shortlisted, onboarded);
- a selection pipeline (funnel and the last 12 months) for all roles or one
  role picked from a scrolling role filter;
- applications by role, ranked, with "Show all" past six roles;
- recent activity (first name and last initial only) and the top skills.

A role's stage counts (reviewed, shortlisted, …) are public only once it has
10 applications (`MIN_ROLE_STAGE_APPLICANTS`); below that the page shows its
application count and trend only, so no one applicant can be singled out.

## Previewing the careers pages without a database

`.env` points at the production database, so the internship service should not
be started locally just to look at a page. `scripts/dev/mock-intern-backend.mjs`
(Bun) stands in for it: it serves the role catalog and the anonymous snapshot
from the repo's own role content, stores nothing and reaches nothing. Start
`olentra-mock-backend` and `olentra-web-preview` from `.claude/launch.json`
(or run the script, then `npm run dev` with `INTERNSHIP_BACKEND_URL`,
`NEXT_PUBLIC_INTERNSHIP_BACKEND_URL` and `NEXT_PUBLIC_REALTIME_WS_URL` pointing
at it) and open `/careers/intern`. `http://127.0.0.1:3103/__mock?roles=1&open=0`
switches between one and four roles and between open and closed applications;
`__mock?insightsRoles=14` fills the insights panel with 14 sample roles.
Signing in, applying and the dashboard are not available against the mock.
