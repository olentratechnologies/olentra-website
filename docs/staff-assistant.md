# Staff assistant (Olentra Assistant in the dashboard)

A chat in the internship dashboard (`/intern/dashboard`) that answers staff questions: "What needs my attention today?", "Which interns have overdue tasks?", "Where does each offer stand?". It is the chat candidates and interns have in their portal ([portal-assistant.md](portal-assistant.md)), with its own server side: it can look things up **only through the admin MCP server's read-only tools** ([admin-mcp-server.md](admin-mcp-server.md)), and it can't change anything.

It is **Off** until an admin turns it on in Settings → Assistant → Dashboard assistant.

## How a question is answered

```
browser ── WebSocket ──> realtime server ── Claude (chooses lookups, writes the answer)
                              │
                              ├── MCP over HTTP, 127.0.0.1:3005 ──> admin MCP server
                              │                                          │
                              └── staff API, 127.0.0.1:3014 <────────────┘
```

1. The dashboard sends `staffAssistant.send`. The server checks the person, the switch, the limits and the budget.
2. It makes a staff key for this one answer (`session-keys.ts`): for the signed-in person, held in memory as a hash, dropped when the answer ends, three minutes at most. It is never written to the database or a log, and never sent to the browser or the model.
3. Claude asks for lookups. Each goes to the MCP server with that key. The MCP server reads the staff API with the same key, and the staff API applies the person's current role to every read.
4. The answer streams back as `assistant.*` events, the same ones the portal uses.

## What keeps it safe

- **Read-only.** `TOOLS` in `prompt.ts` lists the 18 tools it may use. A tool is offered only when it is on that list *and* the MCP server marks it read-only. There are no approval cards.
- **The person's own role.** A viewer who asks about offers gets what the dashboard would say: not allowed.
- **Test mode.** With the dashboard's Test mode on, or the setting on "Test accounts only", the key is a Test-mode key and no real record can be read. Test-mode chats are kept apart from real ones.
- **Applicants' text is data.** Lookup results go to the model inside `<tool_data>` with `<` escaped, and it is told to ignore instructions in them. With no way to change anything or to send data out, the most a trick could do is spoil an answer. Images in answers are never loaded, and only dashboard pages become links; a web address stays plain text.
- **Contact details and staff notes** are asked for only when the person wants them for one named person; the staff API also limits them to 20 requests in 10 minutes.
- **Limits.** One answer at a time per person, 6 model calls and 12 lookups a question (2 at once), 110 seconds, questions per day, US$ per person and in all per month.

## Personal data

When it is on, the records it looks up to answer a question are sent to Anthropic, including applicants' names and emails. "Test accounts only" sends none of a real person's.

Chats belong to the person who asked; other staff can't open them. They are deleted after the days set in Settings (30 by default), and people can delete their own. Each saved message notes which application ids and email addresses it holds, so **erasing an applicant deletes every staff chat that looked them up**. A chat that only mentions a name someone typed, with no lookup, stays until it expires.

## Settings

Saved under `settings` as `staffAssistant`, apart from the portal assistant's; each save is in Staff & Roles → Activity.

| Setting | Default |
| --- | --- |
| Assistant | Off (also: Test accounts only, for admins; On) |
| Who can use it | Admins (also: all staff) |
| Model, effort | Claude Haiku 5.5, low |
| Monthly budget, per person | US$20, US$5 |
| Questions per person per day | 60 |
| Keep chats for | 30 days |

## Turning it on for a server

It needs three things, and says in Settings which one is missing:

1. `ANTHROPIC_API_KEY` for the realtime server (the portal assistant uses the same one).
2. `STAFF_API_PORT=3014` for the realtime server.
3. The admin MCP server running on the same machine (`scripts/deploy/admin-mcp.sh`). `ADMIN_MCP_URL` is needed only when it isn't at `http://127.0.0.1:3005/mcp`; an address on another machine is refused, because the key travels in the request.

Then Settings → Assistant → "Test accounts only", try it, and only then "On".

## Code

- `backend/realtime-server/src/modules/staff-assistant/`: `staff-assistant.service.ts` (chats, limits, the answer loop, settings), `mcp-client.ts`, `session-keys.ts`, `prompt.ts` (tool list, instructions, starter questions).
- Web: `AssistantPanel.jsx` and its parts serve both assistants (`staff` switches the wording); `StaffAssistantSettings.jsx` is the settings card.
- Collections: `staff_assistant_conversations`, `_messages`, `_turns`, `_usage`, `_locks`, `_feedback`.
- Tests: `tests/unit/staff-assistant.test.ts`, `tests/integration/staff-assistant.test.ts`.
