# Architecture & Routes

Single source of truth for backend services, frontend routes, and environment variables.

---

## Backend Services

Four independent, dedicated servers. Each has its own directory, dependencies, settings and README (three run on Bun with a `package.json`; the admin MCP server is a Rust crate).

```
backend/
├── email-server/        Port 3001 — Central email HTTP REST (Elysia + Google SMTP)
├── realtime-server/     Port 3003 — Presence + internship WebSocket/HTTP (Bun native)
│                        Port 3013 — Private agent API, loopback only, off unless AGENT_API_PORT is set
│                        Port 3014 — Private staff API, loopback only, off unless STAFF_API_PORT is set
├── mcp-server/          Port 3004 — MCP server for AI agents (Bun, official MCP SDK), no secrets
└── admin-mcp-server/    Port 3005 — MCP server for staff lookups and prepared changes (Rust, official MCP SDK), loopback only, no secrets
```

### 1. Email Server (`backend/email-server` → `:3001`)

- **What**: Receives contact enquiries and authenticated internship email requests, and delivers both through Google SMTP.
- **Protocol**: HTTP REST only.
- **Storage**: None; the realtime service owns the internship outbox.
- **Key endpoints**: `POST /api/contact` and authenticated internal `POST /api/email`
- **Called by**: The Next.js contact proxy and the realtime internship mailer; SMTP credentials stay in email-server.

### 2. Realtime Server (`backend/realtime-server` → `:3003`)

- **What**: One Bun process for global visitor presence and the full internship platform.
- **Presence protocol**: WebSocket `/ws` and `/`, plus HTTP `/health` and `/stats`.
  - `?role=visitor&visitorId=<id>` — browser connection from every frontend route.
  - `?role=dashboard` — live-count dashboard subscriber.
  - Preserves legacy `ping`, JSON ping, `get_presence`, snapshots, and
    `metrics:presence`.
- **Internship protocol**: WebSocket `/ws/intern` for authenticated JSON-RPC,
  HTTP `/intern/auth/*` and `/intern/files*`, the public role catalog
  `/intern/public/catalog` (and `/catalog/preview` for staff previews), careers
  images `/intern/media` (staff upload) and `/intern/media/<id>/<width>`, and
  readiness `/intern/health`.
- **Storage**: Presence is in-memory; internship uses MongoDB Atlas replica-set
  transactions and GridFS. MongoDB initialization is asynchronous and does not
  prevent presence from binding.
- **Frontend consumers**:
  - [`VisitorTracker`](../packages/realtime/src/VisitorTracker.jsx)
    opens the anonymous presence socket globally.
  - [`LiveUserPill` / `LiveUsersStat`](../apps/admin/src/components/admin/live-user-count.jsx)
    subscribes to dashboard snapshots.
  - Candidate pages use `/intern/portal/*`; staff uses `/intern/dashboard/*`.
- **Agent API**: `/agent/v1/*` on its own loopback-only listener
  (`AGENT_API_PORT`, off by default), never on the public port. AI agents reach
  it only through the MCP server, with a per-program key. They read demand (no
  names) and add reusable projects to the project library; staff approve them and
  assign them to interns by skills in `/intern/dashboard/project-library`. See
  [agent-portal-connection.md](agent-portal-connection.md).
- **Staff API**: `/staff/v1/*` on its own loopback-only listener
  (`STAFF_API_PORT`, off by default), never on the public port. It takes
  fixed lists of reads and of changes to prepare, each with the settings it may
  take, and has no route that approves a change. Every request
  carries one staff member's own key (`osk_…`) and runs with that person's role
  and permissions. AI tools reach it only through the admin MCP server. See
  [admin-mcp-server.md](admin-mcp-server.md).

### 3. MCP Server (`backend/mcp-server` → `:3004`)

- **What**: A stateless Model Context Protocol server (Streamable HTTP, `POST /mcp`)
  that any AI tool (Paperclip, Claude Code, Cursor, …) connects to with a program
  key (`Authorization: Bearer olk_…`). It forwards each call to the private agent
  API and holds no secrets of its own.
- **Tools**: `get_program_context`, `list_library`, `list_recent_projects`,
  `submit_library_projects`, `withdraw_library_project`.
- **Exposure**: `https://mcp.olentratechnologies.com/mcp` through the Cloudflare tunnel; `GET /health`.

### 4. Admin MCP Server (`backend/admin-mcp-server` → `:3005`)

- **What**: A stateless Model Context Protocol server (Streamable HTTP, `POST /mcp`,
  plain JSON replies) in Rust. An AI tool on the same machine (Claude Code, Cursor,
  VS Code, Codex, Gemini CLI, …) connects with a staff member's own key
  (`Authorization: Bearer osk_…`) and looks things up in the internship portal with
  that person's role. It forwards each read to the private staff API and holds no
  secrets of its own. It can prepare a change only for the assistant in the dashboard, where a
  person approves it.
- **Tools** (21): `find_portal_actions`, `look_up_more`, `prepare_change`, `whoami`, `get_dashboard_overview`, `search_applications`,
  `get_applicant`, `search_emails`, `list_offers`, `list_followups`,
  `list_assignment_submissions`, `get_roles_and_setup`, `list_certificates`,
  `list_interns`, `get_intern_work`, `get_warnings_and_standing`,
  `find_interns_needing_work`, `list_intern_projects`, `list_tasks_and_handins`,
  `list_teams`, `get_attendance`.
- **Exposure**: `127.0.0.1` only, also in production (`olentra-admin-mcp.service`). `GET /healthz`. See
  [admin-mcp-server.md](admin-mcp-server.md).
- **Used by**: AI tools on this machine, and the staff assistant in the internship dashboard
  (`staffAssistant.*` on the realtime server, `ADMIN_MCP_URL`; off by default). See
  [staff-assistant.md](staff-assistant.md).

---

## Frontend Route Tree

```
/                              Public marketing homepage
/services                      Services listing
/services/[slug]               Service detail page
/products                      Products listing
/products/dailysupply          DailySupply product page (established slug)
/products/olenbot              OlenBot product page
/products/olentra-ai-studio    Olentra AI Studio page
/blogs                         Blog listing
/blogs/[slug]                  Blog post
/about                         About page
/careers/intern                ← PUBLIC MARKETING & APPLICATION INTAKE
                                 Calls realtime-server (:3003) to check if
                                 applications are open (feature-gated).
/careers/intern/[roleSlug]     One internship role: details, gallery, FAQ, JobPosting (server-rendered from the role catalog)
/contact-preview               Contact preview
/policies                      Policy Center (internship and website policies)
/policies/internship           Internship policy index (POL-INT-001 to 005)
/policies/internship/[slug]    Current text of one internship policy
/policies/internship/[slug]/versions/[version]
                               Permanent text of an edition (noindex; cited by offers)
                                 All /policies routes return 404 in production until the
                                 edition has an issuer and effective date. See
                                 docs/internship-policies.md.
/accessibility                 Accessibility statement
/privacy-policy                Privacy policy
/terms-of-service              Terms of service
/cookie-policy                 Cookie policy
/security                      Security policy
/robots.txt                    Generated crawler policy
/sitemap.xml                   Generated public sitemap
/manifest.webmanifest         Generated web app manifest

/intern                        Permanent redirect alias to /careers/intern
/intern/login                  Internship auth — login (password or magic link)
/intern/register               Internship auth — new applicant registration
/intern/verify                 Internship auth — verify magic link token
/intern/reset-password         Internship auth — reset password via token

/intern/portal                 ← CANDIDATE PORTAL (authenticated)
/intern/portal/application       Application submission status
/intern/portal/onboarding        Onboarding form & checklist
/intern/portal/profile           Candidate profile
/intern/portal/projects          Assigned projects
/intern/portal/projects/[projectId]  Project detail & task list
/intern/portal/github/callback   Return page after "Connect GitHub" sign-in
/intern/portal/submissions       Work submission history
/intern/portal/certificates      Earned certificates

/intern/dashboard              ← COMPANY STAFF DASHBOARD (authenticated, MongoDB live)
/intern/dashboard/analytics      Analytics overview
/intern/dashboard/applications   All candidate applications
/intern/dashboard/applications/[applicationId]  Application detail & review
/intern/dashboard/interns        Active intern management
/intern/dashboard/projects       Project & task management
/intern/dashboard/projects/[projectId]  Project page: overview, resources, team, tasks
/intern/dashboard/teams          Intern teams: build teams for a batch, unassigned interns
/intern/dashboard/project-library Project library: assign library projects to interns by skills, review agents' projects, manage the library; admins manage skills and agent keys
/intern/dashboard/teams/[teamId] Team page: overview, members, projects
/intern/dashboard/quidlo         Quidlo Timesheets invites for interns who accepted an offer (admin)
/intern/dashboard/certificates   Certificate issuance
/intern/dashboard/roles          Internship roles: create, edit drafts, preview, publish, archive; careers page text; media library
/intern/dashboard/roles/[roleId] Role editor: card text, lists, history, applications and pay
/intern/dashboard/settings       Program configuration, track settings
/intern/dashboard/staff          Staff accounts & RBAC roles

/dashboard                     ← COMPANY WORKSPACE / WEBSITE CONTROLS
                                 Shares staff sign-in with /intern/dashboard.
                                 Data comes from local JSON fixtures (browser-side demo)
                                 for most sections, EXCEPT website-controls which
                                 write to a real server-side JSON file via Next.js API routes.
/dashboard/analytics           Website analytics (fixture data)
/dashboard/careers             Career applications viewer (fixture data, read-only demo)
/dashboard/enquiries           Contact enquiry inbox (fixture data)
/dashboard/website-controls    ← LIVE feature switches (writes to .data/site-features.json)
/dashboard/approvals           Content approval workflow (fixture data)
/dashboard/content             Website content management (fixture data)
/dashboard/team                Staff account links and workspace role matrices
/dashboard/settings            Company settings (fixture data)
/dashboard/monitoring          System monitoring (fixture data)
/dashboard/account             Account settings
/dashboard/analytics/seo       SEO analytics
/dashboard/approvals/[changeId] Approval detail
/dashboard/audit               Audit log
/dashboard/careers/applications Fixture applications
/dashboard/careers/applications/[applicationId] Fixture application detail
/dashboard/careers/certificates Fixture certificate view
/dashboard/careers/interns     Fixture intern list
/dashboard/careers/interns/[internId] Fixture intern detail
/dashboard/careers/programs/[programId]/edit Fixture program editor
/dashboard/careers/projects/[projectId]/tasks/[taskId] Fixture task detail
/dashboard/content/media       Media management
/dashboard/content/pages/[pageId]/edit Page editor
/dashboard/enquiries/[enquiryId] Enquiry detail
/dashboard/integrations        Integration settings
/dashboard/integrations/[integrationId] Integration detail
/dashboard/localization        Localization management
/dashboard/localization/[locale]/[contentId] Localized content editor
/dashboard/login               Company workspace login
/dashboard/monitoring/alert-rules Monitoring alert rules
/dashboard/monitoring/incidents/[incidentId] Incident detail
/dashboard/notifications       Notifications
/dashboard/settings/backups    Backup settings
/dashboard/settings/company    Company profile settings
/dashboard/settings/security   Security settings
/dashboard/team/roles/[roleId] Role editor
/dashboard/reset-password      Company workspace password reset
/dashboard/website-controls/features/[featureId] Feature detail
/dashboard/website-controls/navigation Navigation controls
```

> [!NOTE]
> `/dashboard/careers` and `/intern/dashboard` are **completely different systems**:
> - `/dashboard/careers` is a static fixture demo inside the company workspace, showing mock applicant data stored in browser memory.
> - `/intern/dashboard` is the **live** MongoDB-backed internship staff portal, with real RBAC, real candidate data, and real-time WebSocket updates.

---

## Environment Variables (`apps/*/.env.local` and service-local `.env` files)

The website template is [`apps/web/.env.example`](../apps/web/.env.example); the company workspace template is [`apps/admin/.env.example`](../apps/admin/.env.example).
Each Bun service keeps its own `.env.example` beside its local runtime `.env`.

```bash
# apps/web: contact proxy to backend/email-server (port 3001)
CONTACT_BACKEND_URL=http://127.0.0.1:3001
CONTACT_BACKEND_TOKEN=<same shared secret as the email server>
CONTACT_SITE_ORIGIN=http://localhost:3000

# apps/web: browser endpoints of backend/realtime-server (port 3003)
NEXT_PUBLIC_REALTIME_WS_URL=ws://127.0.0.1:3003/ws
NEXT_PUBLIC_INTERNSHIP_BACKEND_URL=http://localhost:3003

# apps/admin (port 3002)
NEXT_PUBLIC_SITE_URL=http://localhost:3000
NEXT_PUBLIC_REALTIME_WS_URL=ws://127.0.0.1:3003/ws
NEXT_PUBLIC_INTERNSHIP_BACKEND_URL=http://localhost:3003
# Optional private server address: INTERNSHIP_BACKEND_URL=http://127.0.0.1:3003
# OLENTRA_FEATURE_SITE_ORIGIN once the admin domain is attached.
```

`NEXT_PUBLIC_INTERN_BACKEND_URL` remains the deprecated HTTP fallback. The
canonical realtime WebSocket variable is `NEXT_PUBLIC_REALTIME_WS_URL`.
Deprecated use emits a warning. Server-side realtime settings use the
`REALTIME_*` and `INTERNSHIP_*` names in
[`backend/realtime-server/.env.example`](../backend/realtime-server/.env.example).

The internship service's canonical server and operations variables are:

```bash
REALTIME_PORT=3003
REALTIME_HOST=0.0.0.0
REALTIME_ALLOWED_ORIGINS=http://localhost:3000,http://127.0.0.1:3000,http://localhost:3002,http://127.0.0.1:3002
PRESENCE_BROADCAST_INTERVAL_MS=100
PRESENCE_LOG=false
INTERNSHIP_MONGODB_URI=<runtime database>
INTERNSHIP_JWT_SECRET=<production secret>
INTERNSHIP_SENDER_EMAIL=<verified sender>
INTERNSHIP_SITE_ORIGIN=http://localhost:3000
INTERNSHIP_WORKSPACE_ORIGIN=http://localhost:3002
INTERNSHIP_TEST_MONGODB_URI=<isolated test database>
INTERNSHIP_TEST_STAFF_EMAIL=staff@example.test
INTERNSHIP_TEST_STAFF_PASSWORD=<test password>
INTERNSHIP_INITIAL_ADMIN_EMAIL=staff@example.test
INTERNSHIP_BENCH_SAMPLES=8
# Quidlo Timesheets invites (dashboard → Quidlo). Off until both are set. Quidlo's API only accepts a
# signed-in session, so this is a dedicated Quidlo account with the Administrator role.
QUIDLO_EMAIL=<dedicated Quidlo admin account>
QUIDLO_PASSWORD=<its password>
QUIDLO_WORKSPACE=olentra-technologies
QUIDLO_PROJECT_IDS=<optional comma-separated Quidlo project IDs for new interns>
# Slack (dashboard → Slack). Off until SLACK_ENABLED=on and both values are set (docs/slack-integration.md).
SLACK_ENABLED=on
SLACK_BOT_TOKEN=<the Slack app's bot token, xoxb-…>
SLACK_SIGNING_SECRET=<the Slack app's signing secret>
SLACK_TEAM_ID=<optional workspace ID, T…>
# AI agent API (docs/agent-portal-connection.md): a loopback-only port; unset keeps it off.
AGENT_API_PORT=3013
# Staff API for the admin MCP server (docs/admin-mcp-server.md): a loopback-only port; unset keeps it off.
STAFF_API_PORT=3014
```

The MCP server (`backend/mcp-server`) reads `MCP_PORT` (3004), `MCP_HOST`
(127.0.0.1), `AGENT_API_URL` (http://127.0.0.1:3013) and `MCP_ALLOWED_HOSTS`;
see [`backend/mcp-server/.env.example`](../backend/mcp-server/.env.example). It needs no secrets.

The admin MCP server (`backend/admin-mcp-server`) reads `ADMIN_MCP_PORT` (3005),
`ADMIN_MCP_HOST` (127.0.0.1), `ADMIN_MCP_STAFF_API_URL` (http://127.0.0.1:3014),
`ADMIN_MCP_ALLOWED_HOSTS`, `ADMIN_MCP_ALLOWED_ORIGINS` and two limits per staff key;
see [`backend/admin-mcp-server/.env.example`](../backend/admin-mcp-server/.env.example). It needs no secrets.

`INTERNSHIP_PORT`, `INTERNSHIP_HOST`, `INTERNSHIP_ALLOWED_ORIGINS`, generic
`PORT`, `HOST`, `ALLOWED_ORIGINS`, `MONGODB_URI`, `MONGODB`, and the previous
`INTERN_*` variables remain deprecated fallbacks for one compatibility cycle.
The integration and benchmark commands use only the explicitly isolated test
URI; they never fall back to the runtime database.

---

## Running All Servers (Local Development)

Start everything in one terminal:

```sh
npm run dev:all
```

Or run each service in its own terminal tab:

```sh
# Tab 1 — Website (port 3000)
npm run dev

# Tab 2 — Company workspace (port 3002)
npm run dev:admin

# Tab 3 — Contact Form Backend (port 3001)
npm run email:dev

# Tab 4 — Unified Realtime Backend (port 3003)
npm run realtime:dev
```

**Health checks**:
```sh
curl http://127.0.0.1:3001/health        # {"ok":true}
curl http://127.0.0.1:3003/health        # {"status":"healthy",...}
curl http://127.0.0.1:3003/stats         # presence counters
curl http://127.0.0.1:3003/intern/health # {"ok":true} or controlled 503 while Mongo initializes
curl http://localhost:3000/health        # Next.js health
```

The other Next.js operational checks are `/health/live`, `/health/ready`,
`/health/errors`, `/health/simple`, and `/health/stats`. The realtime server's
presence HTTP routes are `/health` and `/stats`; its WebSocket endpoints are
`/ws?role=visitor&visitorId=<id>` or `/ws?role=dashboard`. Internship uses
`/ws/intern` for authenticated JSON-RPC.

## HTTP and API route inventory

| Service | Method | Path | Purpose |
| :--- | :--- | :--- | :--- |
| Next.js | `POST` | `/api/contact` | Authenticated proxy to the contact server |
| Next.js | `GET`/`PUT` | `/api/site-features` | Read or update live website feature switches |
| Next.js | `GET` | `/api/site-features/stream` | Server-sent feature updates |
| Contact | `GET` | `/health` | Contact service liveness |
| Email | `POST` | `/api/contact` | Send a contact enquiry through Google SMTP |
| Email | `POST` | `/api/email` | Authenticated internal delivery of rendered internship emails |
| Realtime | `GET` | `/health` | Presence/process health |
| Realtime | `GET` | `/stats` | Presence counters and runtime stats |
| Realtime | WebSocket | `/ws` or `/` | Presence visitor/dashboard protocol |
| Realtime | WebSocket | `/ws/intern` | Authenticated internship JSON-RPC |
| Realtime | `GET` | `/intern/health` | Internship module readiness |
| Realtime | `POST` | `/intern/auth/login` | Password sign-in |
| Realtime | `POST` | `/intern/auth/magic-link` | Request magic-link sign-in |
| Realtime | `POST` | `/intern/auth/verify-magic-link` | Verify magic-link token |
| Realtime | `POST` | `/intern/auth/request-password-reset` | Request password reset |
| Realtime | `POST` | `/intern/auth/reset-password` | Apply password reset |
| Realtime | `POST` | `/intern/auth/refresh` | Rotate refresh token |
| Realtime | `POST` | `/intern/auth/logout` | Revoke session |
| Realtime | `GET` | `/intern/auth/session` | Verify current bearer session against the database |
| Realtime | `POST` | `/intern/auth/change-password` | Change password and revoke all sessions |
| Realtime | `POST` | `/intern/files` | Upload a resume or work attachment |
| Realtime | `GET` | `/intern/files/:id` | Download an authorized file |
| Realtime | `POST` | `/integrations/zoom/webhook` | Zoom meeting events (signed), for attendance |
| Realtime | `POST` | `/integrations/slack/events` | Slack Events API (signed): new members and profile changes |
| Agent API (loopback `:3013`) | `GET` | `/agent/v1/context` | The key's roles and their length, the skill list, limits, rules and demand (counts only, no names) |
| Agent API | `GET` | `/agent/v1/projects` | Recent projects in the key's roles |
| Agent API | `GET`/`POST` | `/agent/v1/library` | This key's library projects and their status / add 1–20 projects for staff review |
| Agent API | `POST` | `/agent/v1/library/:id/withdraw` | Withdraw a pending library project |
| MCP | `POST` | `/mcp` | MCP Streamable HTTP endpoint for AI tools (program key required) |
| MCP | `GET` | `/health` | MCP server liveness and whether the agent API answers |
| Staff API (loopback `:3014`) | `GET` | `/staff/v1/whoami` | The key, the staff member behind it, and which reads that role can use |
| Staff API | `POST` | `/staff/v1/call` | One read from the fixed list, with that staff member's role (read-only) |
| Staff API | `POST` | `/staff/v1/batch` | Up to 16 reads in one request, one sign-in check for all |
| Staff API | `POST` | `/staff/v1/changes/find`, `/lookup`, `/prepare` | Search the further lookups and changes / run a further lookup / prepare a change (only a key of the dashboard's assistant) |
| Admin MCP (loopback `:3005`) | `POST` | `/mcp` | MCP Streamable HTTP endpoint for staff lookups and prepared changes (staff key required) |
| Admin MCP | `GET` | `/healthz` | Admin MCP server liveness |

Internship portal and staff operations are JSON-RPC methods over `/ws/intern`;
this cleanup does not rename methods, event topics, or the WebSocket path.
The project library adds `library.list|get|approve|reject|save|retire|restore`,
`assignment.suggest|approve|list|dismiss|retry` and `skill.list` (staff with
project rights), and `assignment.takeOver|finishWithout|cancel`,
`skill.save|archive` and `agentKey.list|create|revoke` (admins). Automation adds
`automation.get` (`projects.read`) and `automation.save|runNow|staffOptions` (admins).

---

## Test Commands

```sh
npm run email:test       # Bun tests for email-server
npm run presence:test    # Presence client and backend tests
npm run internship:test  # Isolated internship integration tests; skips without a test URI
npm run realtime:typecheck # Unified realtime TypeScript check
npm run mcp:test         # MCP server tests (real MCP client against a stand-in agent API)
npm run mcp:typecheck    # MCP server TypeScript check
npm run test:admin       # Company dashboard regression tests
npm run test:naming      # Repository naming, route, and documentation consistency
npm run test:all         # Run the configured repository test suite
```

`intern:*` remains an alias family for the canonical `internship:*` scripts.
The internship integration suite runs only when
`INTERNSHIP_TEST_MONGODB_URI` is explicitly configured for an isolated test
database.

The admin MCP server is a Rust crate and has no `npm` script: in
`backend/admin-mcp-server` run `cargo test --locked` (the real router against a
stand-in staff API; no database and no network), `cargo fmt --check` and
`cargo clippy --all-targets --locked -- -D warnings`.
