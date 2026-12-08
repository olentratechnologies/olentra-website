# AI agents → project library → interns

AI agents in any MCP tool write reusable, real-world projects for interns. Staff approve each
project once, and it goes into the **project library**. Every month interns join and leave, and the
portal ranks the best library project for each intern (or team) without work, with the reasons.
Staff assign a whole batch in a few clicks. Projects and tasks are then created by the same code
staff use by hand, with emails and reminders, and dates that fit each intern's own internship.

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
project_library (pending) ──Review──► approved library ──matching──► Assign tab ──► project.create → team.assignProject → task.createMany
```

## What an agent can and can't do

| Can | Can't |
|---|---|
| Read its roles (and their length), the skill list, today's date and **demand**: interns without work, joiners in the next 30 days, idle interns' skills the library doesn't cover, library stock | See any individual intern, team, name or contact detail. Demand is counts only, and groups smaller than 3 are hidden |
| Read recent projects and its own library projects, to stay original | Assign projects, create tasks, or email anyone |
| Add up to 20 library projects at a time; check their status; withdraw a pending one | Add repository or environment links (those grant access) |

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
- **Before assigning:** the confirmation says how many projects, tasks and task emails it creates
  (one email per task per intern).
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

The **History** tab shows progress. If an assignment stops:
- **Retry:** the approver tries again.
- **Take over** (admin): finishes the remaining steps under the admin's name.
- **Finish without remaining tasks** (admin).
- **Cancel** (admin): only before a project exists. It frees the claims.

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
- **Paperclip:** company → Tools → add a remote MCP server named "Olentra portal" with that URL and
  header. Store the key as the header's secret value, and grant it to the program's Planner and
  Director.
- **Claude Code:** `claude mcp add --transport http olentra-portal https://mcp.olentratechnologies.com/mcp --header "Authorization: Bearer <key>"`
- **Any other MCP client:** the same URL and header.

Tools: `get_program_context`, `list_library`, `list_recent_projects`, `submit_library_projects`,
`withdraw_library_project`.

## Operations

- **Agent API:** on when `olentra-realtime` has `AGENT_API_PORT=3013`, set by a systemd drop-in
  (`/etc/systemd/system/olentra-realtime.service.d/agent-api.conf`). Remove the drop-in and restart
  to turn it off.
- **Upkeep:** a background job (`project-library`, every 15 seconds) expires unreviewed projects and
  resumes interrupted assignments.
- **Audit:** Staff & Roles → Activity → *AI agents* lists keys, library decisions, assignments and
  skill edits.
- **MCP server:** `olentra-mcp.service` (see [scripts/deploy/README.md](../scripts/deploy/README.md)),
  health at `http://127.0.0.1:3004/health`.

## Code

| Part | Where |
|---|---|
| Skill list and matching of typed skills | `backend/realtime-server/src/modules/project-library/skill-catalog.ts` |
| Library | `.../project-library/library.service.ts`, `library-input.ts` |
| Matching (pure) | `.../project-library/matching.ts` |
| Suggestions, assigning, runner, demand | `.../project-library/assignments.service.ts` |
| Keys, agent API, routes | `backend/realtime-server/src/modules/agent-access/`, `src/interfaces/http/agent.routes.ts` |
| MCP server | `backend/mcp-server/` |
| Dashboard page | `apps/web/src/components/intern/dashboard/project-library/` |
| Tests | `backend/realtime-server/tests/unit/{project-library,agent-access}.test.ts`, `tests/integration/project-library.test.ts`, `backend/mcp-server/tests/` |
