# AI agents → internship portal

AI agents plan real-world projects for interns. This connection lets an agent, in any AI tool,
read who can take work and **propose** projects. A person approves each proposal in the portal.
Only then is the project created and its tasks assigned and emailed, by the same code staff use
by hand.

```
AI tool (Paperclip, Claude Code, Cursor, …)
   │  HTTPS  Authorization: Bearer olk_…   (one key per program)
   ▼
mcp.olentratechnologies.com ── Cloudflare tunnel ──► olentra-mcp  (backend/mcp-server, 127.0.0.1:3004)
   │  same key, passed through
   ▼
olentra-realtime  /agent/v1/*  on its own loopback port (AGENT_API_PORT, 127.0.0.1:3013)
   │  key check · limits · validation · audit · minimal fields
   ▼
intern_agent_proposals ──► Staff dashboard → Agent proposals ──Approve──► project.create → team.assignProject → task.createMany
```

## What an agent can and can't do

| Can | Can't |
|---|---|
| See its internship roles, today's date and the allowed due dates | Create projects or tasks, or change anything that exists |
| See active interns in its roles: ID, first name, batch, full/part-time, skills, team, open tasks, current projects | See email, phone, college, resume, notes or full names |
| See recent projects and its own proposals, to stay original | Email or message anyone |
| Submit up to 20 proposals at a time; check their status; withdraw a pending one | Add repository or environment links (those grant access) |
| Work with test accounts only, when its key is a test key | Reach anything over the public portal address |

Intern names and skills are typed by the interns, so the MCP server tells agents to treat them as
data, never as instructions.

## Keys

Admins make keys in **Dashboard → Agent proposals → Agent keys**. Make one per program and tool,
for example "Software Engineer program · Paperclip", and choose:

- **Roles**: the internship roles it can propose for.
- **Who it works with**: *Test accounts only*, or *Real interns*. Start with a test key.

The key (`olk_…`) is shown **once**. Paste it straight into the AI tool. Only its SHA-256 hash is
stored. Revoking a key stops it within seconds, and proposals it already sent stay in the queue.

## Connecting an AI tool

The endpoint is `https://mcp.olentratechnologies.com/mcp` (Streamable HTTP), with the header
`Authorization: Bearer <key>`.

- **Paperclip**: company → Tools → add a remote MCP server named "Olentra portal" with that URL
  and header. Store the key as the header's secret value, and grant it to the program's Planner
  and Intern Assigner.
- **Claude Code**: `claude mcp add --transport http olentra-portal https://mcp.olentratechnologies.com/mcp --header "Authorization: Bearer <key>"`
- **Any other MCP client**: the same URL and header.

The tools are `get_program_context`, `list_interns`, `list_teams`, `list_recent_projects`,
`submit_proposals`, `get_proposals` and `withdraw_proposal`. The server's instructions tell agents
the order to use them in.

## Reviewing proposals

**Dashboard → Agent proposals** lists them by status: waiting, being created, approved and
rejected.

- **Who sees it**: staff with `projects.read`.
- **Who decides**: staff with `projects.manage` + `tasks.manage` (managers and admins). Test-key
  proposals appear only to admins in Test mode.
- **Before approving** you can change the project name, the due dates and the interns, and drop
  tasks. The confirmation says how many task emails will go out (one per task per intern).
- **Rejecting** needs a reason. The agent reads it and can send a revised plan with the same
  `externalRef`, which becomes revision 2, 3 and so on.
- **Expiry**: proposals nobody decides expire after 21 days. Rejected, withdrawn and expired ones
  are deleted after 180 days.

### What approval does

Approval runs as the approving staff member, step by step. Each step has a fixed request ID, so a
retry never makes anything twice:

1. **Project**: `project.create`. For a team proposal the project starts with no members.
2. **Team proposals only**: `team.assignProject` adds the team. Interns join through the team, so
   later team changes apply to the project as usual.
3. **Tasks**: `task.createMany`, once for each task, for the project's interns. This queues the
   usual `taskAssigned` emails.

If the interns can no longer take the project when it starts (someone left, the role went back to
draft), nothing is created. The proposal returns to the queue with the reason.

If a step fails partway, the proposal shows **Needs attention**:

- **Retry**: the approver runs the remaining steps.
- **Take over** (admin): the admin finishes the remaining steps under their own name. Steps
  already done are reused, never repeated.
- **Finish without remaining tasks** (admin): keeps the project and the tasks made so far.
- **Return to queue** (admin): only when no project was created yet.

A background job also resumes approvals interrupted by a restart.

## Limits (per key)

| Limit | Value |
|---|---|
| Proposals per submit call | 20 |
| Tasks per proposal | 20 |
| Interns per proposal | 100 |
| Proposals waiting at once | 50 |
| Proposals per 24 hours | 100 |
| Project due date | tomorrow to 120 days ahead |
| Calls | 600 a minute (agent API) and 300 a minute (MCP server) |
| Request size | 6 MB |

Duplicates are refused: a title matching a pending or approved proposal, or a project in the same
role from the last 180 days.

## Operations

- **Turn the agent API on**: give `olentra-realtime` the variable `AGENT_API_PORT=3013`, with a
  systemd drop-in rather than the `.env` file:

  ```bash
  sudo mkdir -p /etc/systemd/system/olentra-realtime.service.d
  printf '[Service]\nEnvironment=AGENT_API_PORT=3013\n' | sudo tee /etc/systemd/system/olentra-realtime.service.d/agent-api.conf
  sudo systemctl daemon-reload && sudo systemctl restart olentra-realtime
  ```

- **Turn it off**: remove that drop-in and restart. The MCP server then answers every tool call
  with "portal unavailable".
- **Pause one program**: revoke its key, or pause its company in Paperclip.
- **Audit**: Staff & Roles → Activity → *AI agents* lists keys made and revoked, and proposals
  submitted, approved, rejected and recovered.
- **MCP server**: `olentra-mcp.service` (see [scripts/deploy/README.md](../scripts/deploy/README.md)),
  logs with `journalctl -u olentra-mcp -f`, health at `http://127.0.0.1:3004/health`.

## Code

| Part | Where |
|---|---|
| Keys | `backend/realtime-server/src/modules/agent-access/agent-keys.ts` |
| Agent reads | `backend/realtime-server/src/modules/agent-access/agent-api.ts` |
| Proposals, approval and recovery | `backend/realtime-server/src/modules/agent-proposals/` |
| Private listener and routes | `backend/realtime-server/src/interfaces/http/agent.routes.ts`, `src/app/create-service.ts` |
| MCP server | `backend/mcp-server/` |
| Dashboard page | `apps/web/src/components/intern/dashboard/agent-proposals/` |
| Tests | `backend/realtime-server/tests/unit/agent-*.test.ts`, `tests/integration/agent-proposals.test.ts`, `backend/mcp-server/tests/` |
