# AI agents → project library → interns

AI agents in any MCP tool write reusable, real-world projects for interns. Staff approve each
project once, and it goes into the **project library**. Every month interns join and leave, and the
portal ranks the best library project for each intern (or team) without work, with the reasons.
Staff assign a whole batch in a few clicks, or let **automation** assign strong matches on its own.
Projects and tasks are then created by the same code staff use by hand, with one email per intern,
reminders, and dates that fit each intern's own internship.

```
AI tool (Paperclip, Claude Code, Cursor, …)
   │  HTTPS  Authorization: Bearer olk_…   (one key per program)
   ▼
mcp.olentratechnologies.com ── Cloudflare tunnel ──► olentra-mcp  (backend/mcp-server, 127.0.0.1:3004)
   │  same key, passed through
   ▼
olentra-realtime  /agent/v1/*  on its own loopback port (AGENT_API_PORT, 127.0.0.1:3013)
   │  key check · limits · validation · audit · no intern names
   ▼
project_library (pending) ──Review──► approved library ──matching──► Assign tab / automation sweep ──► project.create → team.assignProject → task.createMany

Staff "Request a project" ─► project_requests ─signed webhook─► Paperclip routine (Director → lead → Planner)
   ▲                                                             │ list_project_requests · update_project_request
   └──── Review: "Approve and assign" ◄── library project (requestId) ◄──┘ submit_library_projects
```

## What an agent can and can't do

| Can | Can't |
|---|---|
| Read its roles (and their length), the skill list, today's date and **demand**: interns without work, joiners in the next 30 days, idle interns' skills the library doesn't cover, library stock | See any individual intern, team, name or contact detail. Demand is counts only, and groups smaller than 3 are hidden |
| Read recent projects and its own library projects, to stay original | Assign projects, create tasks, or email anyone |
| Add up to 20 library projects at a time; check their status; withdraw a pending one | Add repository or environment links (those grant access) |
| Read **project requests** for its own Paperclip program: an anonymised brief per request (role, typed skills, schedule, days left, exact length) | See the requested intern's name, email, college, résumé or résumé skills |

## Library projects

Each project lists:
- roles;
- required and nice-to-have skills, from the skill list;
- level;
- solo or team (with team size);
- which schedules it suits;
- `durationDays`;
- the batch allowance (`maxPerBatch`, default 3);
- tasks with a **`dayOffset`**: days after the project starts, not a calendar date.

An approved project is reusable. Each assignment gets its own copy, never to the same intern twice,
and at most `maxPerBatch` times per batch, so interns' work stays varied. Editing an approved
project makes a new revision; projects already assigned keep their copy.

Statuses:
- `pending`, waiting for review. It expires after 21 days unreviewed.
- `approved`.
- `rejected`, with a reason the agent reads. The agent can resubmit with the same `externalRef`.
- `retired`, which can be restored.
- `withdrawn`.
- `expired`.

Staff can also write projects themselves in the **Library** tab. These are approved straight away.

## Skill list

A curated list of about 70 skills across the four roles (Dashboard → Project library → Skills;
admins edit it). Interns type skills freely. The portal maps what they typed (and, for staff
allowed to see resumes, what their resume review found) onto the list using each skill's other
names, so "ReactJS", "react.js" and "React" all match.

## Matching (Assign tab)

For every intern without a project (or with a light workload, or everyone), each approved project is
checked and scored. Everything is rule-based, so every number can be explained:

| Rule | Points |
|---|---|
| Required skills matched | 50 × the share matched (35 flat if a project needs none) |
| Nice-to-have skills matched | 15 × the share matched |
| Workload: 0 open tasks / 1–2 / more | 15 / 8 / 0 |
| Time: the full duration fits / shortened to fit / end date unknown | 10 / 4 / 8 |
| Variety: how little the project has been used this batch | up to 10 |

A pairing is left out when:
- the project isn't for the intern's role, or doesn't suit their schedule;
- they already had it, or it was marked "not a fit";
- the batch allowance is used up;
- they have less than 60% of the duration left.

When suggesting for a whole batch, interns with the fewest options pick first, so allowances spread
fairly. Teams qualify only if every active member is in the project's role.

**Dates.** A project starts on the later of today and the intern's start date. Tasks are due
`dayOffset` days later. When the internship ends sooner, everything is squeezed (in order) into the
days left. The internship end date is its last day.

## Assigning

- **Who:** staff with `projects.manage` + `tasks.manage` (managers and admins) tick suggestions,
  swap any for an alternative, and assign.
- **Before assigning:** the confirmation says how many projects and tasks it creates, for how many
  interns.
- **Where else:** the intern's own page has **Assign from library** for one intern.
- **"Never twice" and the batch allowance:** the database enforces both with claim records, so two
  people approving at once can't break them.
- **How it runs:** as the approving staff member, one assignment at a time. Each step has a fixed
  request ID, so a retry never makes anything twice:
  1. `project.create` (empty for a team);
  2. `team.assignProject` (teams only);
  3. `task.createMany` for each task.
- **Late runs:** if a run starts late (a restart, a retry days later), dates are recomputed before
  anything is created, and no task is ever due in the past.
- **One project at a time:** while an assignment is being created, the intern holds an
  `intern:<applicationId>` claim. A second assignment for them (a stale click, or the sweep) is
  skipped until it finishes or is cancelled.
- **Emails:** each intern gets **one "New project" email** when the assignment finishes, listing the
  project's dates and every task with its due date, plus one portal notification. The tasks a
  library run creates send no per-task emails. The portal decides this itself: only the staff member
  running an assignment that is still being created gets it, never a request flag. The email is
  queued in the same transaction that marks the assignment done, and is dropped if the intern has
  left the project or stopped interning. Admins can edit it in Settings → Templates ("New project").
  Tasks added to the project later by hand send the usual task emails.
- **Reminders:** each library task reminds the intern once, about two days before it's due (if it
  hasn't been started): `reminderAfterDays = clamp(days until due − 2, 1, 30)`. A library task saved
  with `reminderAfterDays: null` has no reminder; any other stored number is replaced by this rule.

The **History** tab shows progress. If an assignment stops:
- **Retry:** the approver tries again.
- **Take over** (admin): finishes the remaining steps under the admin's name.
- **Finish without remaining tasks** (admin).
- **Cancel** (admin): only before a project exists. It frees the claims.

## Automation (Automation tab)

Interns join and leave every month, so the portal can assign library projects without anyone
clicking. **It ships switched off.**

- **The sweep:** a background job (`project-automation`, every 15 minutes) finds interns who **need
  work** and assigns the best approved solo project when the match is strong enough. "Run now" (admin)
  starts one immediately; a lock on the settings document keeps the job and "Run now" from
  overlapping.
- **Who needs work:** active, real interns (never test accounts) who have reached their start date,
  aren't on leave, don't have a final warning or a pending pause decision, and aren't busy. Busy
  means an unfinished project where they have no tasks yet (staff are still planning it) or any task
  not yet approved, or an assignment still being created. **When all their tasks on a project are
  approved, they're free**, so the next project follows without anyone marking the project done.
- **Rules per role:** a default (shipped as *Auto at 75+*) and optional overrides per role:

  | Rule | What happens |
  |---|---|
  | Off | Never assigned automatically |
  | Suggest only | Counted in the daily summary; staff decide in Assign |
  | Auto above a score | Assigned when the best match scores at least the threshold |
  | Auto for every match | Any suitable project is assigned |

  The score is the same one approval uses (without resume skills), counting the pairings already
  picked in the same sweep. At most *Most projects per sweep* (default 50) start per sweep; the rest
  wait for the next one. Team projects stay manual.
- **Run as:** automation approves under one staff member's name (an admin, or staff with
  `projects.read`, `projects.manage`, `tasks.read`, `tasks.manage`, `interns.read`; never a mentor or a
  test account). It's checked on every sweep: if that person can no longer assign (disabled, demoted,
  role deleted), the sweep assigns nothing and records why. The Automation tab, the daily summary and
  History show it; an admin picks someone else.
- **What staff see:** History marks automatic assignments **Automatic** ("automatically, as …"). The
  Assign tab says when automation is on and marks rows it will pick up. If an automatic assignment
  stops with an error, the run-as person can retry it and an admin can take over, as usual.
- **Daily summary:** on working days after 10:00 IST, once a day, an email to admins and staff who can
  manage projects and tasks (not test staff): projects assigned automatically since the last summary,
  who needs a decision, who has no suitable project and their most common skills, library projects
  waiting for review, automatic assignments that stopped, and a paused warning. It's skipped when
  there's nothing to say, sent even while automatic assignment is off, and can be turned off.
- **Settings:** `settings` document `projectLibrary` (`enabled`, `runAs`, `defaults`, `roles`,
  `summary`, `maxPerSweep`, `lastSweep`, `lastSummaryDay`). Commands: `automation.get`
  (`projects.read`), `automation.save`, `automation.runNow` and `automation.staffOptions` (admins).
  Every change is audited (Staff & Roles → Activity → *AI agents*).

## Requesting a project for one intern

When an active intern has no project and nothing in the library fits, staff can ask the agents for
one, on the intern's drawer (Interns) or profile (Projects card): **Request a project**.

1. **Staff choose:** a research **category** from the intern's role, or "Let the Director choose",
   and a **length** (7 days up to the days left and the role's length). The dialog shows how many
   approved library projects already fit, and exactly what the agents will see.
2. **The portal wakes Paperclip:** a background job (`project-requests`, every 15 seconds) fires that
   program's routine webhook, "On-demand project for an intern", on Paperclip's local address
   (`PAPERCLIP_LOCAL_URL`, default `http://127.0.0.1:3100`). It is signed HMAC-SHA256
   (`X-Paperclip-Signature` over `<timestamp>.<body>`, `X-Paperclip-Timestamp`) and carries only
   `{ requestId }`. A refused send is retried after 1 and 5 minutes, then the request fails.
3. **The agents work:** the Program Director calls `list_project_requests`, hands the request to the
   chosen category's lead (or picks one), checks the lead's idea and gives it to the Planner. They
   report progress with `update_project_request` (`routed`, `researching`, `writing`, or `failed`
   with a reason). The Planner submits **one solo project** with `durationDays` equal to the
   request's length and `requestId` set. The portal files it under the chosen category.
4. **Staff review it:** it appears in Review as "Requested for <intern> · <category>", and the
   requester gets a notification and an email. **Approve and assign** (or "Edit, then approve")
   approves it and assigns it to that intern through the normal assignment path. It stays in the
   library for other interns afterwards.

**Interns can ask too:** an active intern with no project can ask through the portal assistant
(`projectRequest.ask`, origin `intern`; docs/portal-assistant.md). It's off until an admin turns on
"Interns with no project can ask the portal assistant for one" under Automatic requests, with its own
daily limit per role. The intern's request follows the same steps: same brief, same agents, same staff
review. Staff are told in the dashboard, not by the requester email. The intern gets a portal
notification and an update in their assistant chat at each step.

Statuses: `queued → sent → routed → researching → writing → ready → assigned`, or `stalled` (not
picked up in 2 hours, or no project in 24 hours: Retry or Cancel), `failed`, `rejected` (staff
rejected the project) and `cancelled` (staff cancelled, or the intern got a project another way or
left). One open request per intern; a daily cap per role (10 by default).

**Set-up (admins, Project library → Categories):**
- **Paperclip programs:** one per company, with its roles, Director and Planner names, and the
  routine's webhook trigger (URL and signing secret, pasted by an admin; the secret is sealed with
  AES-256-GCM under `PROJECT_REQUEST_SECRET_KEY` and never shown again).
- **Categories:** one per lead agent; seeded on first start with the 29 leads of the five programs.
  Add, rename or switch them off without a code change.
- **Keys:** link each program's agent key to its program (Agent keys), so the Social Media and
  Design programs never take each other's requests. A program is ready for a scope when it has a
  trigger and an active key of that scope linked.
- **Automatic requests (off):** per role, request a project automatically for a real intern who
  needs work, has no approved library match at the automation threshold, and has had no work for the
  Warnings "days without work" setting. One a time per intern, a 7-day cool-down after a failed,
  rejected or cancelled request, a daily cap, and a default category (or Director's choice) and
  length. Staff still review every project.

**Permissions:** requesting, cancelling and retrying need `projects.manage` + `interns.read`;
approving and assigning also needs `tasks.manage`. Set-up is admin-only. Test-scope requests are for
admins in Test mode and go only to test keys.

## Fair warnings for multi-task projects

The daily work check's "not started" rule takes a project's tasks in order: a task doesn't count
while an earlier-due task in the same project is still open, and its working days count from when the
task before it was handed in (or from its creation, if later). This applies to all projects.

**Permissions:**
- Seeing suggestions needs `projects.read` + `interns.read`. Mentors see only their own interns.
- Resume skills are used and shown only to staff with `applications.read`.
- Test-scope projects and assignments are for admins in Test mode.

## Keys

Admins make keys in **Project library → Agent keys**. Make one per program and tool, for test
accounts or real interns. The key (`olk_…`) is shown once; only its SHA-256 hash is stored. Per key:
- 20 projects per call and 20 tasks per project;
- 50 waiting for review and 100 a day;
- a project can run at most 120 days;
- 600 API calls a minute.

## Connecting an AI tool

The endpoint is `https://mcp.olentratechnologies.com/mcp` (Streamable HTTP), with the header
`Authorization: Bearer <key>`.
- **Paperclip:** in the program's company, open **Apps → Connect your own MCP server**:
  - URL as above, name "Olentra portal", authentication **Bearer**;
  - paste the key only, without the word "Bearer" (Paperclip adds it, and stores the key as an
    encrypted company secret);
  - set all seven tools to **allowed**, not "Ask first", or every call waits for a click in Paperclip;
  - give access to the **Program Director** and the **Project Planner** (Project Architect in Software
    Engineer) only.

  Paperclip refuses private or loopback MCP addresses in public mode, which is why the server has a
  public hostname. Agents reach it through Paperclip's own MCP gateway.
- **Claude Code:** `claude mcp add --transport http olentra-portal https://mcp.olentratechnologies.com/mcp --header "Authorization: Bearer <key>"`
- **Any other MCP client:** the same URL and header.

Tools: `get_program_context`, `list_library`, `list_recent_projects`, `submit_library_projects`,
`withdraw_library_project`, `list_project_requests`, `update_project_request`.

## The Paperclip programs

Five Paperclip companies, one per internship program, write library projects. Each needs its own
key:

| Paperclip company | Portal role on its key |
|---|---|
| Software Engineer Interns (OLE) | Software Engineer |
| Business Development Executive Interns (BUS) | Business Development |
| Marketing Interns (MAR) | SEO & Organic Growth (the portal has no Marketing role) |
| Social Media Interns (SOC) | Social Media & Creative Content |
| Design & Creative Interns (DES) | Social Media & Creative Content (shared with Social Media) |

How the agents work (their instructions are in Paperclip, under each agent's `AGENTS.md`):
- **Weekly run:** a routine runs the Trend Scout at 09:00 IST: Software Engineer on Monday, Business
  Development Tuesday, Marketing Wednesday, Social Media Thursday, Design Friday. The Scout sends
  findings to the category leads, and the leads send ideas to the Program Director.
- **Program Director:** starts every run with `get_program_context` and `list_library`, and notes the
  demand on its register task so the Scout and the leads aim at it. It picks at most 5 ideas a week
  (none when 10 approved projects for the role are still unused), and sends each to the Planner as a
  "Library: …" task. It follows up on staff decisions: a rejection goes back as "Revise: …" with the
  reviewer's reason.
- **Project Planner / Architect:** writes each project in the library format and submits it with
  `submit_library_projects`. It records the library ID on the task and in the register.
- **On-demand requests:** a second routine, "On-demand project for an intern", is assigned to the
  Program Director with a webhook trigger (signing mode HMAC SHA-256). It runs whenever staff request
  a project, independent of the weekly run (which can stay paused). The Director routes each request
  to the chosen lead; the lead researches; the Planner writes and submits one project with the
  `requestId`.
- **Nothing else:** no one in Paperclip approves projects or picks interns. The Intern Assigners are
  retired and paused. If the portal tools aren't connected, the Planner leaves the finished project
  as a comment and marks the task blocked.

## Operations

- **Agent API:** on when `olentra-realtime` has `AGENT_API_PORT=3013`, set by a systemd drop-in
  (`/etc/systemd/system/olentra-realtime.service.d/agent-api.conf`). Remove the drop-in and restart
  to turn it off.
- **Upkeep:** a background job (`project-library`, every 15 seconds) expires unreviewed projects and
  resumes interrupted assignments.
- **Automation:** a background job (`project-automation`, every 15 minutes) runs the sweep when it's
  on, and the daily summary. To stop it at once, switch it off in the Automation tab.
- **Project requests:** a background job (`project-requests`, every 15 seconds) sends queued
  requests, marks stalled ones, closes requests whose intern got work or left, and (every 15 minutes,
  only for roles switched on) raises automatic requests. Off until `PROJECT_REQUEST_SECRET_KEY` (32
  bytes, base64 or hex) is set for `olentra-realtime` by a systemd drop-in and an admin saves a
  program's trigger.
- **Audit:** Staff & Roles → Activity → *AI agents* lists keys, library decisions, assignments,
  project requests and skill edits.
- **MCP server:** `olentra-mcp.service` (see [scripts/deploy/README.md](../scripts/deploy/README.md)),
  health at `http://127.0.0.1:3004/health`.

## Code

| Part | Where |
|---|---|
| Skill list and matching of typed skills | `backend/realtime-server/src/modules/project-library/skill-catalog.ts` |
| Library | `.../project-library/library.service.ts`, `library-input.ts` |
| Matching (pure) | `.../project-library/matching.ts` |
| Suggestions, assigning, runner, demand | `.../project-library/assignments.service.ts` |
| Automation settings, sweep, daily summary | `.../project-library/automation.service.ts` |
| Keys, agent API, routes | `backend/realtime-server/src/modules/agent-access/`, `src/interfaces/http/agent.routes.ts` |
| Project requests, categories, Paperclip trigger, brief | `backend/realtime-server/src/modules/project-requests/` |
| MCP server | `backend/mcp-server/` |
| Dashboard page | `apps/web/src/components/intern/dashboard/project-library/` (requests: `RequestProject.jsx`, `RequestSetupPanel.jsx`) |
| Tests | `backend/realtime-server/tests/unit/{project-library,project-requests,agent-access}.test.ts`, `tests/integration/project-library.test.ts`, `backend/mcp-server/tests/` |
