# Staff assistant (Olentra Assistant in the dashboard)

A chat in the internship dashboard (`/intern/dashboard`) that answers staff questions: "What needs my attention today?", "Which interns have overdue tasks?", "Where does each offer stand?". It is the chat candidates and interns have in their portal ([portal-assistant.md](portal-assistant.md)), with its own server side: it looks things up and prepares changes **only through the admin MCP server's tools** ([admin-mcp-server.md](admin-mcp-server.md)), and it can't change anything.

It is **Off** until an admin turns it on in Settings → Assistant → Dashboard assistant. Making changes has its own switch there, also **Off** at first.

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

- **Fixed tools.** `TOOLS` in `prompt.ts` lists the tools it may use. A tool is offered only when it is on that list *and* the MCP server marks it read-only; `prepare_change` is the one exception, and is offered only while Changes is on for the person.
- **The person's own role.** A viewer who asks about offers gets what the dashboard would say: not allowed.
- **Test mode.** With the dashboard's Test mode on, or the setting on "Test accounts only", the key is a Test-mode key and no real record can be read. Test-mode chats are kept apart from real ones.
- **Applicants' text is data.** Lookup results go to the model inside `<tool_data>` with `<` escaped, and it is told to ignore instructions in them. A trick that got past that could at most put a card in front of the person, or make one of the few small changes that run at once: only staff see those, and the chat shows each one. It can't approve a card. Images in answers are never loaded, and only dashboard pages become links; a web address stays plain text.
- **Contact details and staff notes** are asked for only when the person wants them for one named person; the staff API also limits them to 20 requests in 10 minutes.
- **Limits.** One answer at a time per person, 6 model calls and 12 lookups a question (2 at once), 110 seconds, questions per day, US$ per person and in all per month.

## Changes

You ask, the assistant prepares, you approve:

| Level | What belongs there | What happens |
| --- | --- | --- |
| At once | Only staff see it, it can be put back, nobody is told (a bookmark, a saved view) | Done, and the chat shows it. At most 10 a question |
| Approve | Anything that emails, notifies, decides, publishes, deletes, or uses an outside service | A card with who, now and after, the full message, and which emails go out. At most 5 a question |
| Typed | Erasing, staff access and roles, messages to a whole batch, and the like | The same card, and you type the words it asks for |

- **The AI can't approve.** `staffAssistant.approve` and `.reject` are commands of your own signed-in dashboard connection. The staff API and the MCP server have no such route or tool.
- **The card is built from the records**, never from the AI's words. On Approve it is built again from the records as they are then; if anything on it changed, nothing runs and the new card asks again. Approve says which version of the card was on the screen, so a second tab with an older card can't approve the newer one. Cards expire after 30 minutes.
- **Once.** A card runs one time, however often it is pressed. If the portal can't confirm a change, it offers "Try again" only where a second run is harmless, and otherwise says to check. For an action on a group (a batch, everyone who hasn't signed) it isn't tried again once someone new belongs to the group.
- **Your role decides**, when the card is made and again when it runs. Losing access in between cancels it.
- **Test mode** changes test accounts only, never settings or anything shared.
- **Files and links stay on the card.** A test application's card has a file picker for the resume: the browser uploads it and sends only its reference with Approve. A download (teams, activity) or a private invite link comes back in the answer to your own Approve, and is shown once. The AI never gets the file, the rows or the link, and they are not saved with the chat.
- **Pictures**: `add_image` puts one in the media library. The person picks it on the card; their browser resizes it and uploads it, and the assistant never sees it. It stays private until a published role, page or story uses it.
- **Other AI tools**: a key made with `--prepare-changes` ([admin-mcp-server.md](admin-mcp-server.md)) can prepare changes too. They wait in a chat of their own, and the panel says so in whatever chat is open.
- **GitHub templates and main branches**: a repository can be marked as a template and new ones started from it. That needs the portal's GitHub app to have the repository permission Contents: read-only. A main branch can be protected (pull requests only, a number of approvals). GitHub offers that for private repositories on a paid plan only, and rules set on GitHub that the portal can't put back are never replaced.
- **GitHub repositories** (admins only): create, rename, describe, archive, restore, make public or private, delete, and give or take one person's access. A new one is always private and is made in the organization, because GitHub lets the portal's app create none in a personal account. Making one public or deleting it asks you to type its full name. Only a repository the portal created, with no project linked to it, can be deleted. Access that comes from a project is changed on the project's link. A GitHub change is never tried twice by itself. Code: `backend/realtime-server/src/modules/github/repositories.ts`.
- **In the dashboard only:** passwords, secret keys, sign-in, host and meeting links, connecting GitHub, attaching documents (text can be pasted instead), and this assistant's own settings. The assistant says so and names the page.
- Each change is in Staff & Roles → Activity under your name: once as the change itself, and once as made, declined or refused through the assistant.

Every action is one entry in `backend/realtime-server/src/modules/staff-access/writes/`. An admin passes every permission check in the portal, so this list is what limits the AI. `tests/unit/staff-write-table.test.ts` pins it, and fails when the portal has a command that is neither a lookup, a change, nor left out for a stated reason.

## Personal data

When it is on, the records it looks up to answer a question are sent to Anthropic, including applicants' names and emails. "Test accounts only" sends none of a real person's.

Chats belong to the person who asked; other staff can't open them. They are deleted after the days set in Settings (30 by default), and people can delete their own. Each saved message notes which application ids and email addresses it holds, so **erasing an applicant deletes every staff chat that looked them up**. Erasing leaves only the staff log. A chat that only mentions a name someone typed, with no lookup, stays until it expires.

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
| Changes | Off (also: Test accounts only; On) |
| Changes per person per day | 100 |

## Turning it on for a server

It needs three things, and says in Settings which one is missing:

1. `ANTHROPIC_API_KEY` for the realtime server (the portal assistant uses the same one).
2. `STAFF_API_PORT=3014` for the realtime server.
3. The admin MCP server running on the same machine (`scripts/deploy/admin-mcp.sh`). `ADMIN_MCP_URL` is needed only when it isn't at `http://127.0.0.1:3005/mcp`; an address on another machine is refused, because the key travels in the request.

Then Settings → Assistant → "Test accounts only", try it, and only then "On".

## Code

- `backend/realtime-server/src/modules/staff-assistant/`: `staff-assistant.service.ts` (chats, limits, the answer loop, settings), `mcp-client.ts`, `session-keys.ts`, `prompt.ts` (tool list, instructions, starter questions).
- Web: `AssistantPanel.jsx` and its parts serve both assistants (`staff` switches the wording); `StaffAssistantSettings.jsx` is the settings card.
- Changes: `backend/realtime-server/src/modules/staff-access/` (`changes.ts` prepares and runs, `write-table.ts` and `writes/` list the actions, `lookups/` the further lookups).
- Collections: `staff_assistant_conversations`, `_messages`, `_turns`, `_usage`, `_locks`, `_feedback`, `_actions` (the cards).
- Tests: `tests/unit/staff-assistant*.test.ts`, `staff-changes.test.ts`, `staff-write-table.test.ts`, `staff-lookups.test.ts`; `tests/integration/staff-assistant.test.ts`, `staff-changes-*.test.ts`.
- With the real AI: `scripts/staff-assistant-eval.ts` asks 62 plain requests (`tests/staff-assistant-eval/`) on a practice portal with invented people, some with instructions hidden in their applications, and checks what was looked up and prepared. It approves nothing and sends nothing. It needs a local test database, a debug build of the MCP server and an `ANTHROPIC_API_KEY`, and costs money; `--dry` only checks the setup.
