# Admin MCP server: ask the internship portal from an AI tool

Staff run the internship program in the dashboard at `/intern/dashboard`. The admin MCP server
lets an AI tool (Claude Code, Cursor, VS Code, Codex, Gemini CLI and others) look things up there
on a staff member's behalf: who is waiting for a review, what one applicant was sent, which
interns have no project, what is overdue.

The assistant in the dashboard can also **prepare changes**, and a person approves each one there
([staff-assistant.md](staff-assistant.md)). A key made on the command line is **read-only**, unless
it is made with `--prepare-changes`: then that tool can prepare changes too, and every one waits in
the dashboard's assistant until the key's owner approves it. No key can approve anything. The server runs on the same machine as the realtime backend, and only programs on
that machine can reach it. In production that is the dashboard's assistant; how it gets there is
in [scripts/deploy/README.md](../scripts/deploy/README.md).

```
AI tool (Claude Code, Cursor, MCP Inspector, …)
   │  POST /mcp   Authorization: Bearer osk_…          one key per staff member
   ▼
olentra-admin-mcp   backend/admin-mcp-server (Rust)   127.0.0.1:3005
   │  checks the key's shape and the limits, offers 20 lookup tools and prepare_change,
   │  shapes each answer and removes what must never leave
   │  same key, passed through
   ▼
staff API   inside backend/realtime-server, own listener on 127.0.0.1:3014
   │  off unless STAFF_API_PORT is set · key → staff member → that person's role, checked on
   │  every request · fixed lists of reads and of changes, each with the settings it may take
   ▼
the same code the dashboard uses
```

The Rust server holds no secrets and no business rules. The staff API is the security boundary:
it decides who the key belongs to, what that role may see, and which reads exist at all.

## What it can and can't do

| Can | Can't |
|---|---|
| Answer with the same data, roles and permissions the staff member has in the dashboard | Change anything with a read-only key, or approve a change with any key |
| Search applications, open one applicant, list interns, offers, projects, teams, tasks, hand-ins, certificates and attendance | Show IP addresses, file or attachment ids, meeting and invite links, sign-in links or resume text, whatever is asked |
| Show phone, location and staff notes for **one named person** when asked for them | Show phone, location or notes in lists |
| Work with a **Test mode key**, which sees Test mode accounts only | Be reached from the internet, from a web page, or without a staff key |

## Dashboard page → tool

Every tool says in its own description what it returns and what it needs; an AI tool reads those
descriptions and picks. `whoami` lists what each tool can do for the role behind the key.

| Dashboard page | Tool | What it answers | Who can use it |
|---|---|---|---|
| (any) | `whoami` | Which staff member and role the key belongs to, and what each tool can do for that role | Any staff member |
| Dashboard | `get_dashboard_overview` | The key numbers, what needs attention, what is coming up, the pipeline | Overview permission; each part by its own permission |
| Applications | `search_applications` | Applications by status, role, batch, text; counts; who waits for review | Applications permission |
| Applications | `get_applicant` | One applicant: profile, status, timeline, reviews, AI review, assignment, offer, onboarding; on request emails, resume file, contact, notes | Applications permission; offer and onboarding: admins |
| Email log | `search_emails` | What one person was sent, and what failed to send (the text of an email is not stored) | Applications permission; the full log: admins |
| Offers | `list_offers` | Offers and their status | Admins |
| Offers, Handbook, Applications | `list_followups` | Who is still waiting on something: unanswered offers, expired offers nobody was told about, onboarding not sent in or not approved, handbook not acknowledged, applications not processed, selected people without an offer | Admins |
| Public assignments | `list_assignment_submissions` | Public assignment hand-ins and their reviews | Applications permission; assignment definitions: admins |
| Internship roles | `get_roles_and_setup` | Roles, application windows, batches with counts, handbooks, resources, templates | Programs permission; handbooks: admins; templates: a messages permission |
| Certificates | `list_certificates` | Certificates, and whether a certificate number is valid | Certificates permission; checking a number: any staff member |
| Interns | `list_interns` | Interns by status, batch, schedule, role, mentor, text; who can get a certificate | Interns permission |
| Interns | `get_intern_work` | One intern's tasks, hand-ins, daily updates, check-ins and standing | Interns, tasks and hand-ins permissions, part by part |
| Interns | `get_warnings_and_standing` | Who has warnings, who is about to be warned, who is paused | Interns permission |
| Project library | `find_interns_needing_work` | Interns with no active project, little work or no open tasks, with the best match from the project library | Projects and interns permissions; no open tasks: interns permission alone |
| Projects | `list_intern_projects` | Projects, their members and progress, and an excerpt of one project's plan | Projects permission |
| Projects | `list_tasks_and_handins` | What is overdue and what waits for review | Tasks and hand-ins permissions |
| Teams | `list_teams` | Teams, their members and projects, and who is in no team | Teams or projects permission |
| Attendance | `get_attendance` | Attendance by intern, day, team or meeting | Admins; a mentor only their own team's standup |
| Every other page | `find_portal_actions`, `look_up_more` | Finds further lookups (messages, staff, activity log, settings, Slack and so on) and runs one by its name | Each by its own permission |
| Any | `prepare_change` | Prepares one change that `find_portal_actions` listed | The dashboard's assistant, and a key made with `--prepare-changes` |

Batches work as in the dashboard. Browsing shows the current batch; a search by name, email or id
with no batch named looks in every batch. Every answer says which batch it covers, and when the
current batch holds nothing it lists the other batches and their counts.

A mentor's key covers their own interns, as in the dashboard. Where an answer covers only them, or
more than them, it says so. An answer also says when the portal itself sends only part of a long
list, so that a cut list is never read as the whole.

## Personal data

These rules were chosen by the owner. The staff API enforces them, and the Rust server enforces
them a second time on what it returns.

- **By default:** names, emails, status, scores and work details.
- **Only for one named person, and only when asked:** phone, location, staff notes and reviewer
  comments. These lookups have their own small budget: 20 in 10 minutes per key.
- **Only in tools about one person:** profile links, and people's own reasons (why they declined,
  withdrew, paused or took leave; check-in mood and blockers).
- **Never:** IP address, browser details and typed name from an offer acceptance or handbook
  acknowledgement; skills the portal knows only from a resume; file and attachment ids; images and signed image links; Zoom meeting ids, join
  and host links and the host's email; account ids; key and sign-in hashes; resume text; the names
  of meeting guests who could not be matched to an intern; the other applicant named in an AI
  "possible copy" note.
- **Long text** (handbooks, project plans, templates, announcements): a short excerpt, on request.

Free text that staff or applicants typed can hold a link or a phone number. Every answer is
checked for them, and what is taken out leaves a mark:

| Mark | What was there |
|---|---|
| `[link removed]` | A meeting or invite link, or a link that carries a sign-in or access code. A link a person gave to their own work keeps its site: `[link removed: drive.example.com]` |
| `[access detail removed]` | A meeting id or passcode written out in words |
| `[phone removed]` | A phone number. The one number an answer may show is the contact number of the person asked about |
| `… [cut]` | A long text that was shortened |

## Keys

Each staff member gets their own key. It starts with `osk_`, and requests made with it run with
that person's role and permissions, read fresh on every request: disabling the account, changing
the role or revoking the key works at once.

An operator manages keys on the server, in `backend/realtime-server`, with the same database
settings as the backend itself:

```bash
bun run staff-keys -- list
bun run staff-keys -- create --email EMAIL --label "LABEL" --scope real --days 30 --out FILE --yes
bun run staff-keys -- revoke --id KEY_ID --yes
```

- `--email` is the staff member's sign-in email. The account must be active staff with a role.
- `--scope real` sees what the person sees in the dashboard. `--scope test` sees **Test mode
  accounts only** and is for trying things out; only an admin's account can have one.
- `--days` is how long the key lasts: 1 to 365, 30 when left out.
- `--prepare-changes` lets the tool prepare changes as that person, within their role and the switches
  in Settings → Assistant. Nothing it asks for runs by itself, not even what the dashboard's
  assistant may do at once. Its cards wait up to 24 hours in a chat called "From LABEL", at most 10
  at a time; the assistant's button shows a dot while any wait. Text in a record can mislead an AI
  tool, so read the card, not the tool's words. Revoking the key also drops its waiting cards.
- `--out FILE` writes the key to a file only you can read instead of printing it. The key is shown
  once. The database stores only a hash of it and its last four characters.
- Without `--yes`, `create` and `revoke` only show what they would do, including the database name.
- One account can hold at most 5 active keys.

Creating and revoking a key each add one line to **Staff & Roles → Activity**. Lookups are not
written to the activity log, as in the dashboard; the server's own log records each request with
the key's id and the name of the read, never the key itself or the values that were asked for.

## Run it on this machine

1. **Staff API.** In `backend/realtime-server/.env` set `STAFF_API_PORT=3014` and restart the
   realtime backend. It then also listens on `127.0.0.1:3014` under `/staff/v1`. Without the
   setting the staff API stays off, and so does every tool here.
2. **MCP server.** In `backend/admin-mcp-server`:

   ```bash
   cargo run --release --locked
   ```

   It listens on `127.0.0.1:3005`. Settings are in
   [`backend/admin-mcp-server/.env.example`](../backend/admin-mcp-server/.env.example); the
   defaults fit a local run. `GET /healthz` answers `{"ok":true}` when it is up.
3. **A key.** Create one as shown above, for example with `--out ~/.olentra/staff-key`.

## Connect an AI tool

The address is `http://127.0.0.1:3005/mcp`, and the key goes in the `Authorization` header as
`Bearer osk_…`. Most tools store that header in a settings file in plain text, so prefer the forms
below that read the key from an environment variable (`OLENTRA_STAFF_KEY`).

**Claude Code**

```bash
claude mcp add --transport http olentra-admin http://127.0.0.1:3005/mcp --header "Authorization: Bearer $OLENTRA_STAFF_KEY"
```

`claude mcp list` shows whether it connected, and `claude mcp remove olentra-admin` removes it.
This form stores the key itself in `~/.claude.json`.

**Cursor** (`~/.cursor/mcp.json`, or `.cursor/mcp.json` in a project)

```json
{ "mcpServers": { "olentra-admin": {
  "url": "http://127.0.0.1:3005/mcp",
  "headers": { "Authorization": "Bearer ${env:OLENTRA_STAFF_KEY}" }
} } }
```

**VS Code** (`.vscode/mcp.json`; it asks for the key the first time)

```json
{
  "inputs": [{ "type": "promptString", "id": "olentra-staff-key", "description": "Olentra staff key", "password": true }],
  "servers": { "olentra-admin": {
    "type": "http",
    "url": "http://127.0.0.1:3005/mcp",
    "headers": { "Authorization": "Bearer ${input:olentra-staff-key}" }
  } }
}
```

**Codex** (`~/.codex/config.toml`)

```toml
[mcp_servers.olentra-admin]
url = "http://127.0.0.1:3005/mcp"
bearer_token_env_var = "OLENTRA_STAFF_KEY"
```

**Gemini CLI**

```bash
gemini mcp add --transport http --header "Authorization: Bearer $OLENTRA_STAFF_KEY" olentra-admin http://127.0.0.1:3005/mcp
```

**MCP Inspector** (to see the tools without an AI model)

```bash
npx @modelcontextprotocol/inspector --cli http://127.0.0.1:3005/mcp --transport http --header "Authorization: Bearer $OLENTRA_STAFF_KEY" --method tools/list
```

Not possible yet:

- **claude.ai and the Claude desktop chat**, and other tools that run in the cloud: they need a
  public HTTPS address, and this server listens on this machine only.
- **ChatGPT's own app:** it signs in with OAuth and has no place for a key.

## Limits

| What | Limit |
|---|---|
| Tool calls per key | 60 a minute. Over it the AI tool gets an answer it can read: `RATE_LIMITED: …` |
| Requests per key (handshake, tool list, tool calls) | 600 a minute, then `429` |
| Reads per key at the staff API | 300 a minute, 6 at the same moment |
| Contact and notes lookups per key | 20 in 10 minutes |
| One tool call | 27 seconds for everything it reads; a slow backend ends as `UPSTREAM_TIMEOUT` |
| One answer | About 24 KB, never over 48 KB. A longer one is cut, says `"truncated": true` and how to narrow the question |

A failed call is an answer that starts with a code, in the portal's own words: `FORBIDDEN: …`,
`NOT_FOUND: …`, `INVALID_REQUEST: …`, `TEST_SCOPE: …`.

## How it is kept safe

- **Fixed lists.** The staff API accepts named reads (`read-table.ts` and `lookups/`) and, for each,
  a fixed list of settings. Anything else is refused before the backend is asked, and tests prove
  that calling the listed reads changes nothing in the database. A further lookup answers only
  with the fields its entry names.
- **Changes can be prepared, never approved.** `POST /staff/v1/changes/prepare` takes only the
  actions in `write-table.ts`, and only from a key the dashboard's assistant made for one answer.
  No route, tool or key approves a card. How approval works is in
  [staff-assistant.md](staff-assistant.md#changes).
- **Never on the internet.** The staff API and the MCP server both listen on `127.0.0.1` only. The
  staff API is off unless `STAFF_API_PORT` is set, and is never served on the public port.
- **Not from a web page.** A request that carries a browser's `Origin` header is refused.
- **The role is the staff member's own**, read again on every request. A change to the account
  while a request runs means nothing is returned.
- **Test mode keys are walled in.** Each read has its own rule; a result that holds even one real
  person is dropped. Reads that cannot be limited to Test mode (the email log) are refused.
- **Two layers of removal.** The staff API removes the never-shown fields from every answer. The
  Rust server reads only the fields it names, checks every text for links and phone numbers, and
  fails the call if a forbidden field name survives.

## Not in version 1

- Changes from any AI tool other than the dashboard's assistant, and a dashboard page for keys.
- OAuth sign-in, and a public HTTPS address (so: no claude.ai, Claude desktop chat or ChatGPT).
- Resume text, file uploads and exports.

## For developers

The crate is `backend/admin-mcp-server` (library plus binary, Rust 1.88 or newer, the official
`rmcp` SDK). Its tests start the real router and a stand-in staff API on a free port; nothing
touches a database, a real key or the network.

```bash
cargo fmt --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
cargo test --locked --features spike   # also the probe tools that test the protocol and the panic guard
```

The staff API is in `backend/realtime-server`: `src/modules/staff-access` (keys, the list of
reads, removal of fields), `src/interfaces/http/staff.routes.ts` and `scripts/staff-keys.ts`.
Adding a read means adding it to `read-table.ts` with its settings and its Test mode rule; the
unit tests pin the whole table. A further lookup goes in `lookups/<area>.ts` and a change in
`writes/<area>.ts`; both are pinned in `tests/unit/staff-pins` and run for real by
`tests/integration/staff-changes-<area>.test.ts`. Neither needs a new version of this server. How to add a tool is described at the top of
`backend/admin-mcp-server/src/tools/mod.rs`.
