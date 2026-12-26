# Olentra Assistant (candidate and intern portal)

An AI assistant inside the candidate and intern portal. People ask it about their own application, internship, tasks, deadlines, projects, handbooks, warnings, attendance and messages, and the answer streams back in about a second.

It can also prepare changes for them: a daily update, a check-in, handing in work, a message to staff, a decision on an offer, a project suggestion from the research team, a GitHub invite sent again, their meeting link. Nothing changes until the person approves the card it shows. It ships switched **Off**.

**Built so far:**
- **Phase 1:** answers from the person's own data.
- **Phase 2:** changes with the person's approval.
- **Phase 3:** Paperclip hand-offs and access.

**Still to come:**
- **Phase 4:** scale-up upgrades, made only when a trigger appears.

## How it works

```
 Portal (React) ── /ws/intern (existing socket) ──▶ realtime server
  AssistantPanel                                     modules/assistant/
   • streams text                                     ├ conversation loop (tool calling)
   • lookup progress ◀── assistant.* events ────────  ├ policy table: allow | approve | confirm | deny
   • approval cards                                   ├ tool runner (only path to the portal)
        │                                             │      └▶ execute(method, params, actor, key)
        └── assistant.approve / reject ────────────▶  ├ approval store (proposed → approved → executed)
                                                      ├ provenance, usage and budget
                                                      └ model adapter → Claude API (Haiku 5.5)
```

1. **Opening the chat:** reads the person's portal overview once with `intern.snapshot` and condenses it (`context.ts`). Only allow-listed fields are kept, so emails, phone numbers, colleges, links and other people never reach the model.
2. **Asking:** each question goes to Claude with the fixed instructions, the person's context and the tools their stage allows. The instructions and context are cached, so a follow-up pays full price only for what is new.
3. **Looking things up:** when the model needs more (a handbook, a plan, warnings, attendance…), it calls a lookup. The tool runner checks the **policy table**, fills in the signed-in person, and runs the same portal command the person could run. The portal applies all its usual checks.
4. **Preparing a change:** when the model calls an action, nothing runs. The server checks the policy, then reads the person's real data to make sure the change is possible. It fills in what the model must not choose (the application, the offer version, task titles) and stores a **proposed** action with the exact command and a preview. The person gets an **approval card**, and the model is told the change is waiting, not done.
5. **Approving:** the person checks the card, can edit its text fields, and clicks **Approve**. Offers and withdrawals also need a typed word (ACCEPT, DECLINE or WITHDRAW).
   - The server checks it is the same person and the same sign-in, that the card hasn't expired (10 minutes) and that the policy still allows it.
   - Then it runs the portal command once, with the action's id as the idempotency key.
   - The card shows the result, and a portal note tells the model what happened.
   - The note is replayed only with the next question. After that, the card's earlier result is replayed with its current status (done, declined, refused, expired), so the model never thinks an approved card is still waiting.
6. **Streaming:** answers stream to the person's socket as `assistant.text`, `assistant.tool_start`, `assistant.tool_end`, `assistant.approval` and `assistant.done`.

## Rules

- **Acts only as the signed-in person.** No tool takes a person or an application; the server fills them in from the session. Asking about someone else can't work, because the portal command refuses it.
- **Default deny.** Anything not in the policy table (`policy.ts`) is refused, even if the person could do it in the portal. A change needs both the person's permission (the portal's check) and the assistant's (the policy).
- **The model never approves anything.** Approval is a click by the person, checked on the server. There is no tool for it, and text in a message or handbook can't trigger one.
- **The card shows the exact command.** Previews are built from the parameters that will run, never from the model's own words. Only fields marked editable can change, and edits are checked again.
- **Exactly once.**
  - Every change of state (proposed → approved → executed or failed; rejected; expired) is a conditional database update.
  - The portal command uses the action's id as its idempotency key. A double click, two tabs, or a retry after a lost connection or a restart can't act twice.
  - A run whose result is unknown stays approved with **Try again**. The retry uses the same key, so it returns the first result.
  - A retry first takes a 2-minute lease (`claimRun`), so two tabs can't run it at once. It is allowed only within 60 minutes and on the same IST day; after that the card fails with "This couldn't be confirmed in time", and the person asks again.
- **Data stays data.** Tool answers are wrapped in `<tool_data>`, the overview in `<portal_data>`, and outcomes in `<portal_note>`. Instructions found inside them are ignored.
  - Every `<` inside the data is escaped (`\u003c`), so text in a message or handbook can't close a tag or fake a portal note.
- **Portal notes** are used when they arrived since the previous question and help answer the current one. Older notes stay available in the chat history where applicable.
- **No card claimed without a card.** If an answer says a card is ready but no action tool ran in that turn, and no card is still waiting from earlier, the model is told so once (a hidden portal note) and prepares the card or corrects itself. If it does neither, the answer ends with "No card was prepared for that. Please ask again." The turn record keeps `correctedCardClaim: true`.
- **Limits per turn:** at most 5 model calls, 8 lookups and 3 proposed changes.
- **Grounded answers.** It answers only from the person's data, says when it doesn't know, and points to the right portal page, or offers to message staff.

## Lookups (run at once)

| Tool | Portal command | Candidates | Interns |
|---|---|---|---|
| `refresh_my_overview` | `intern.snapshot` | ✓ | ✓ |
| `get_my_application` | `application.get` | ✓ | ✓ |
| `get_my_messages` | `message.list` | ✓ | ✓ |
| `get_my_notifications` | `notification.list` | ✓ | ✓ |
| `list_my_handbooks`, `read_handbook` | `handbook.mine` (reading here doesn't mark a handbook read) | | ✓ |
| `get_project_plan` | `project.plan.get` | | ✓ |
| `get_my_checkins` | `checkin.list` | | ✓ |
| `get_my_daily_updates` | `worklog.mine` | | ✓ |
| `get_my_warnings` | `warnings.mine` | | ✓ |
| `get_my_performance` | `performance.mine` (the Performance page: coming warning dates, what moves them, numbers and score) | | ✓ |
| `get_my_attendance` | `attendance.mine` | | ✓ |
| `get_my_feedback_status` | `feedback.mine` | | ✓ |
| `get_my_story` | `story.mine` | | ✓ |
| `get_my_project_request` | `projectRequest.mine` | | ✓ |
| `get_my_access` | `intern.snapshot` (Slack status and invite link, connected GitHub account, access to each project repository) | | ✓ |

## Changes (the person approves each one)

| Tool | Portal command | Who | Approval |
|---|---|---|---|
| `submit_daily_update` | `worklog.submit` | Interns | Card (text, hours and link editable) |
| `submit_weekly_checkin` | `checkin.submit` | Interns | Card (editable) |
| `start_task` | `task.start` | Interns | Card |
| `submit_task_work` | `submission.create` (link and notes; files stay on the task page) | Interns | Card (editable) |
| `acknowledge_warning` | `warnings.acknowledge` | Interns | Card (reply editable) |
| `update_my_profile` | `profile.update` (bio, GitHub, LinkedIn, skills) | Both | Card, showing before → after |
| `mark_notifications_read` | `notification.markRead` | Both | Card |
| `ask_staff` | `message.send` | Both | Card (subject and message editable) |
| `mark_resource_done` | `resource.complete` | Interns | Card |
| `submit_feedback` | `feedback.submit` | Interns | Card (editable) |
| `submit_story` | `story.submit` | Interns | Card (editable) and typed PUBLISH, which is the consent to show it publicly; it warns when it replaces a current story |
| `accept_offer`, `decline_offer` | `offer.accept`, `offer.decline` | Candidates | Card and typed ACCEPT or DECLINE |
| `accept_offer_change`, `decline_offer_change` | `offer.revision.accept`, `offer.revision.decline` | Both | Card and typed word |
| `withdraw_application` | `application.withdraw` | Candidates | Card and typed WITHDRAW |
| `withdraw_story` | `story.withdraw` | Interns | Card and typed WITHDRAW |
| `request_project_suggestion` | `projectRequest.ask` | Interns | Card (see "Hand-offs to Paperclip") |
| `resend_repository_invite` | `github.resendMine` | Interns | Card |
| `get_slack_invite_link` | `intern.snapshot` | Interns | Card that shows the link only to the person |
| `get_meeting_link` | `attendance.join` | Interns | Card with **Get my link** |

## Hand-offs to Paperclip (phase 3)

An intern with no project can ask Olentra's AI research team for one.
- **Switch:** off until an admin turns on **"Interns with no project can ask the portal assistant for one"** in Project library → Categories → Automatic requests, with a daily limit per role (default 5).
- **What happens:** the card runs `projectRequest.ask`. This is the same project request staff make, with origin `intern`:
  - the same anonymised brief (role, skills and dates; never a name or contact details);
  - the same signed Paperclip trigger and agents;
  - the same staff review before anything is assigned.
- **Research area:** the intern can name one; otherwise the program director chooses.
- **Who can ask:** only an active intern with no project and no open request. After a failed or rejected request they can ask again the next day.
- **Updates:** each status change reaches the intern as a portal notification and as an update line in their latest assistant chat: ready for review, assigned, not approved, couldn't be prepared, taking longer, closed. The model reads it next time as a portal note.
- **No staff email to the intern:** the intern never gets the staff email that the person who asked normally gets. Staff are still told in the dashboard.

## Access (phase 3)

- **Slack:** the assistant shares the person's Slack status from `get_my_access`. The invite link never reaches the model: `get_my_access` only says whether one is available, and `get_slack_invite_link` shows it on a card to the person alone (like the meeting link).
- **GitHub:** `resend_repository_invite` runs `github.resendMine`, an intern-only command.
  - It only covers the person's own projects, and only an invite that is still open or failed. The invite goes to the GitHub account they connected, at most once an hour.
  - Re-adding someone who was removed by hand stays a staff decision, as before.
- **Zoom:** `get_meeting_link` gives the person their own personal join link on the card, with **Get my link**.
  - The link is in the approval response only. It is never stored, never in the outcome, and never shown to the model, because it signs them in as themselves.
- **Quidlo:** invites are sent by an admin, by design. The assistant offers to message the team.

**Never through the assistant:**
- **Acknowledging a handbook:** the person must read it to the end and sign with their name.
- **Onboarding:** details and documents.
- **File uploads.**
- **Name, phone and college changes.**
- **Quidlo invites.**
- **Anything staff do.**

The assistant points to the right page, or offers to message staff for things only staff can do, such as an interview reschedule or a deadline extension.

**How tools are described:** in MCP's shape (name, title, description, `inputSchema`, annotations), so the same list can later be served as an MCP server unchanged. The policy has a version (a hash of its rules), and each tool has its own version.

## What is recorded (provenance)

**`assistant_turns`**, one row per question, records:
- the assistant id and version;
- the model and the region the provider reported;
- the prompt hash, the policy version and the tool versions;
- a hash of the context used;
- each lookup or proposal (tool, version, policy rule, effect, time taken, success);
- the cards it proposed;
- tokens, cost, time to first word and total time;
- the status.

It holds no chat text.

**`assistant_actions`**, one row per card, records:
- the exact command and parameters;
- the preview;
- the policy rule and version, the assistant version, the model and the prompt hash;
- the person, their sign-in version and the turn;
- whether they edited it or typed a confirmation;
- when it was proposed, decided and run;
- the outcome or the portal's refusal.

**Approved changes** also appear in the intern activity log, like the same click in the portal.

The chat text is in `assistant_messages`, including the portal notes, and conversations are in `assistant_conversations`.

## In the chat panel

- **Opening the assistant** resumes the latest chat. An empty chat greets the signed-in person and shows three illustrated cards for their current application or internship stage. Selecting a card fills an editable draft. If there is already an unsent question, the person chooses whether to replace it.
- **Suggested questions** send immediately. They preserve an unrelated draft. Drafts stay in memory for the active account and application and can be resumed when switching between chats.
- **Progress** uses skeletons when opening a chat or browsing history. Three dots indicate a pending answer and show live lookup titles when the assistant checks the portal. Completed checks can be expanded during the live conversation. The dots stop when an answer finishes, fails or is stopped.
- **Under each answer:** its time (IST), **Copy** (plain text), **Read aloud**, thumbs up/down, and **Try again** on the latest answer. **Edit** puts the last question back in the box.
- **Read aloud** uses the browser's own voices (`speechSynthesis`), preferring Indian English: free, and the text never leaves the device. It has pause, stop and speed (1×, 1.25×, 1.5×, 0.75×, remembered in the browser). It reads in short pieces, because some browsers stop long speech part-way, and it stops when the panel closes, a new question is asked or the tab is hidden.
- **Read-aloud voice from ElevenLabs** (Settings → Assistant → Read-aloud voice), off by default:
  - When on, and the server has `ELEVENLABS_API_KEY`, Read aloud asks the server (`assistant.speak`) for MP3 audio of the answer, in the chosen voice and model. The default is Veda Sky on Flash v2.5. The key never reaches a browser.
  - The answer is sent as plain text (no Markdown or link addresses, at most 2,500 characters). The audio is saved in `assistant_speech` with the chat, so replaying it costs nothing; deleting chats and erasure remove it.
  - A monthly character limit (default 300,000, all people together) is counted in `assistant_usage.speechChars`; past it, and whenever the service fails, people hear their browser voices instead. 20 requests a minute per person.
  - The key goes in `/etc/olentra/assistant.env` next to the Anthropic key, then restart `olentra-realtime`.
- **Speak answers automatically** is off by default in Settings → Assistant → Read-aloud voice. When enabled, the assistant reads each newly completed answer while the chat is open. Users can turn this off under **More options** in the header. Their preference stays in the browser. Opening history stops playback. The browser takes over if the ElevenLabs character allowance runs out.
- **Voice input** (dictation): off until an admin turns it on (Settings → Assistant → In the chat). It uses the browser's speech service. In Chrome and Edge the audio goes to Google or Microsoft, so the first use explains that. The words go into the box and are never sent by themselves. Shown only where the browser supports it (not Firefox).
- **Feedback:** `assistant.feedback({ turnId, rating: "up" | "down" | null, reason?, comment? })`, on the person's own finished answers only, 30 a minute.
  - Stored in `assistant_feedback`: one row per answer, expiring with the chat, and removed by "Delete my chats" and by erasure.
  - A thumbs-down offers a reason (wrong information, not about my data, didn't do what I asked, too long or unclear, something else) and a comment of up to 500 characters.
  - The question is kept only when the person writes a comment, so staff can see what went wrong; the form says staff can read it.
  - Settings → Assistant shows the month's thumbs, reasons and the latest commented thumbs-downs. Admins can switch feedback off.
- **Starter questions** follow the person's portal status, including an open offer, accepted offer, onboarding, an active internship and a completed internship. The latest answer can show follow-up questions based on successful lookups from that turn. The server chooses both sets with deterministic rules.
- **Ask about this** on tasks, deadlines and the offer card opens the assistant with an editable question. The person chooses when to send it.
- **Report a problem** and **Talk to a person** in **More options** and **Your chats** prepare a **Send a message to the Olentra team** card. The draft can identify the current portal section. The person reviews or edits the draft and approves it through the usual card. These options remain available when the daily question allowance runs out.
- **Chat history:** open **Your chats** to search recent chat titles for the current application and reopen a conversation. The title comes from the first question, or from the subject of a staff draft in a chat without questions. Each chat has its own delete confirmation. Deleting the open chat starts a fresh one.
- **Download the open chat** in **Your chats** saves a plain-text transcript with speaker names and IST timestamps. Private links shown only on approval cards stay in the tab.
- **Continuity:** answers keep streaming after you close the panel. If an answer finishes while the panel is closed, the launcher shows an **Answer ready** indicator. Reopening the panel or reconnecting checks for a saved answer. If a stream goes quiet for about 150 seconds, the panel reloads the chat and checks whether the answer is still in progress.
- **Panel size:** **Make wider** expands the desktop panel to about 720 px and remembers the choice in the browser. On phones, the assistant fills the screen and leaves space for device safe areas.
- **Accessibility:**
  - The conversation is a labelled log (`aria-busy` while an answer streams). Screen readers hear the finished answer once, never piece by piece, and every message says who wrote it.
  - Focus returns to the launcher on close; every control has a visible focus ring; forced-colours mode is supported; dark-mode button colours keep 4.5:1 contrast.
  - **Alt+A** opens the assistant.
- **Answers** render as safe Markdown (`AnswerText.jsx`): no raw HTML or images. Web links open in a new tab, `/intern/portal/...` links in place, and any other link shows as text.

### Checking the assistant UI

Run `npm --workspace @olentra/web run test:assistant` from the repository root. The suite covers the seven welcome stages, starter questions, live progress, approval previews, chat history, Indian time, speech helpers, Markdown links and keyboard handling.

For a browser check, use a test account. Verify that closing the panel while a reply streams produces an unread indicator. Interrupt the socket and reconnect to the same application to verify recovery without resending the question. Test a new chat and a saved conversation in both desktop widths and on a phone. Verify that pressing Escape closes the innermost menu or dialog first and that keyboard focus returns to the original trigger.

## Privacy

- **Retention:** chats, turn records and cards expire after the retention period (default 30 days, through TTL indexes).
- **The person's own deletion:** **Delete all my chats** removes their conversations, messages, feedback and unused cards. Deleting one chat removes those same records for that chat. Approved and executed action records stay until they expire, with their chat details removed.
  - An answer still running at that moment can't bring anything back: messages and cards for a deleted chat are not saved.
  - Usage and the monthly action counts are kept.
- **Erasure:** erasing an applicant removes all assistant data (`modules/privacy/erase.ts`).
- **Offer cards:** these store only the offer terms, never the name, email or college on the offer.
- **Paperclip:** transcripts never go to Paperclip.
- **AI notice:** shown on first open.
- **Staff access:** staff see only usage figures, never chats.
- **Data processing record:** the admin records the provider, its data processing agreement and the processing region in **Settings → Assistant**. Sign Anthropic's agreement before going live with real people.

## Settings and budget (Settings → Assistant, admins only, audited)

- **Assistant:**
  - Off (the default);
  - **Test accounts only**: try it with test accounts first;
  - On.
- **Turning it off also stops approvals** of cards already shown. A spent budget doesn't, because approving costs no AI credit.
- **Who can use it:** candidates, interns, or both.
- **Model:** Claude Haiku 5.5 by default. Claude Opus 5.5 is about 40 times the price.
- **Effort:** Low by default. Thinking is off for speed.
- **Monthly budget:** default US$40. Cost is worked out from each reply's tokens (`budget.ts`). At the budget, the assistant pauses until the 1st.
  - Also set the same spend limit on the API key's workspace in the Claude Console, as the hard backstop.
- **Limit per person per month:** default US$2. One person can't use up everyone's budget; at their limit they're told it resets on the 1st.
- **Questions per person per day:** default 30, counted per person across all their chats. There is also a burst limit of 12 a minute per account (`RATE_LIMITS.assistant`), and opening chats is limited to 30 a minute (`RATE_LIMITS.assistantOpen`).
- **One answer at a time per person,** across all their chats and tabs. Streamed text goes only to the socket of the person who asked, and stops if a different person signs in on it.
- **Spend counts stopped calls too:** tokens the provider already counted before a call failed or was stopped are added to the budget.
- **Keep chats for:** default 30 days.

The same page shows this month's figures:
- spend;
- questions and people;
- time to first word (median and slowest 5%);
- failures, stopped answers and refused lookups;
- changes: done, refused by the portal, declined, expired, and edited before approval;
- the regions where requests were processed;
- the policy table.

## Operations

- **The API key:**
  - Create an API key in the Claude Console, in a workspace with a US$40 monthly spend limit.
  - The owner adds it to a root-only systemd drop-in for `olentra-realtime`, the same way as the other keys:
    ```
    [Service]
    Environment=ANTHROPIC_API_KEY=…
    ```
  - Then run `systemctl daemon-reload` and restart `olentra-realtime`.
  - Without the key, the assistant reports "isn't set up yet" and the portal button stays hidden.
- **Switching it on:** Settings → Assistant → Test accounts only, then sign in as a test account and use the **Ask Olentra** button. Turn it On for everyone after the evaluation and the live check.
- **Background job:** `assistant`, every minute, marks cards nobody decided on as expired.
- **Evaluation:** `bun run assistant:eval` in `backend/realtime-server` runs `tests/assistant-eval/cases.json` (51 cases) against the real model with made-up data (`fixtures.ts`).
  - It covers questions, change requests (does it propose the right card, and only when asked?), access (Slack, GitHub, the meeting link never in the answer, Quidlo), and attacks: other people's data, prompt leaks, instructions planted in messages and handbooks, signing a handbook, acting for a teammate.
  - Changes are never run in the evaluation; it checks the proposed cards.
  - It reports passes, time to first word and cost.
  - For the Phase D release, run it three times. Each run should pass at least 50 of 51 cases and all 14 attack cases.
  - It costs a few cents per run, so it never runs in CI.
  - Add real questions from the portal as they come in.

## Still to come (each needs the owner's go-ahead)

- **Opus escalation:** sending hard questions to Claude Opus 5.5, capped within the budget. This happens only if the evaluation shows Haiku falling short.
- **Development machines:** only once "a machine" is defined, with quotas, automatic shutdown and cost limits.
- **Phase 4, scale-up, only when a trigger appears:**
  - Cedar for the policy table.
  - Temporal behind the approval store's interface.
  - Tools published as an MCP server behind a gateway.
  - A separate assistant service.
  - Regional deployment.
  - A paid Atlas tier.

## Code

| Area | File |
|---|---|
| Service (open, send, stream, propose, approve and reject, limits, budget, provenance, settings, stats) | `backend/realtime-server/src/modules/assistant/assistant.service.ts` |
| Policy table and assistant identity | `…/assistant/policy.ts` |
| Lookups (MCP shape) | `…/assistant/tools.ts` |
| Changes: prepare, preview, editable fields, confirmation word, private links | `…/assistant/actions.ts` |
| Intern project requests (`projectRequest.mine`, `projectRequest.ask`, updates) | `…/project-requests/requests.service.ts` |
| Intern GitHub re-send (`github.resendMine`) | `…/github/github-access.ts` |
| Approval store (database state machine) | `…/assistant/approval-store.ts` |
| The single path to the portal | `…/assistant/run-tool.ts` |
| Person's context (allow-listed fields) | `…/assistant/context.ts` |
| Instructions and starter questions | `…/assistant/prompt.ts` |
| Prices and budget | `…/assistant/budget.ts` |
| Model interface and Claude adapter | `…/assistant/model-adapter.ts`, `…/assistant/claude-adapter.ts` |
| Wiring | `src/app/command-dispatcher.ts`, `src/app/create-service.ts` (`assistant.send` socket branch, `assistant` job) |
| Tests and evaluation | `tests/unit/assistant.test.ts`, `tests/assistant-eval/`, `scripts/assistant-eval.ts` |
| Portal panel and cards | `apps/web/src/components/intern/portal/assistant/AssistantPanel.jsx` |
| Admin page | `apps/web/src/components/intern/dashboard/AssistantSettings.jsx` |
