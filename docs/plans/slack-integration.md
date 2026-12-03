# Slack integration for the internship portal (Pro plan)

## Context

Today interns reach Slack by hand. An admin copies emails with **Copy emails for Slack** on the Quidlo page, pastes them into Slack's Invite box, then puts people into channels inside Slack. The workspace is on **Slack Pro**. The trial ends on 22 Dec 2026, and this plan assumes Pro is kept.

On Pro, Slack's API can't invite people into the workspace or deactivate them. Those two steps stay manual, and the portal makes them quick. Everything after an intern joins is automated.

**Outcome:** a **Slack** page in the admin dashboard. From it you send the invite link, see who has joined, choose which channels and user groups each role, schedule and batch gets, message interns, and clean up when internships end.

## What it does

| Automated by the portal | Manual in Slack (a Pro limit), with the portal's help |
|---|---|
| Notices when an intern joins and links them to their application by email | Create the workspace invite link once a month. The portal stores it, emails it, and warns before it expires |
| Adds interns to channels and user groups by rule (role, schedule, batch), plus per-intern extras | Deactivate accounts after the internship. The portal lists who, with a link to Slack admin |
| Creates channels and user groups | Invite the bot into private channels it should manage |
| Sends a welcome DM, bulk DMs and channel posts | |
| Removes the access it added when an internship ends | |
| Shows each intern's Slack status to admins, and a "Join Slack" card in the intern's portal | |

## Decisions (defaults; any can change)

1. **Who belongs in Slack:** the same rule as today's "Copy emails for Slack": offer Accepted, application not Withdrawn, Declined or Rejected, and intern Active or not yet onboarded. Completed and Dropped interns are offboarded. Moving someone from Dropped back to Active adds them again.
2. **Matching:** application email = Slack email, ignoring case. Mismatches go to an **Unmatched** list for one-click linking. An admin can also set a different Slack email for one intern.
3. **Access rules:** each rule maps an audience (roles, schedules, batches; empty means everyone) to channels and user groups. A rule has a "keep after the internship" switch (for alumni channels) and a Real or Test audience. Admins can also add or remove channels and groups for a single intern.
4. **Safety:** the portal only removes access it added. Anyone already in a channel before the portal acted is never removed. An intern who leaves a channel is not forced back.
5. **Access to the page:** admin-only, like Quidlo.
6. **Invite emails:** sent when an admin clicks. A switch to auto-send to newly eligible interns exists but starts off.

## One-time Slack setup (manual, about 15 minutes; written up in `docs/slack-integration.md` in phase 1)

1. At api.slack.com/apps, choose **Create New App → From a manifest**:
   ```yaml
   display_information:
     name: Olentra Portal
     description: Puts Olentra interns in the right channels and groups.
   features:
     bot_user: { display_name: Olentra Portal, always_online: false }
     app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: true }
   oauth_config:
     scopes:
       bot: [channels:read, channels:join, channels:manage, groups:read, groups:write, users:read, users:read.email,
             usergroups:read, usergroups:write, chat:write, im:write]
   settings: { org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: false }
   ```
2. Install it to the workspace. Copy the **Bot token** (`xoxb-…`) and the **Signing secret**.
3. On the production server (129.159.20.255; the deploy docs still list an older IP), add these lines to `backend/realtime-server/.env`, then run `sudo systemctl restart olentra-realtime`:
   ```
   SLACK_ENABLED=on
   SLACK_BOT_TOKEN=xoxb-…
   SLACK_SIGNING_SECRET=…
   SLACK_TEAM_ID=T…        # refuses a token from another workspace
   ```
4. Turn **Event Subscriptions** on, with the request URL `https://ws.olentratechnologies.com/integrations/slack/events`. Slack checks the URL immediately, which is why step 3 comes first. Subscribe to these bot events: `team_join`, `user_change`, `member_joined_channel`, `member_left_channel`, `subteam_members_changed`.
5. In Slack admin → Settings & permissions:
   - Let **Everyone** edit user groups. Slack only lets a bot change group members under that setting.
   - Allow members to be removed from channels. Otherwise Slack answers `restricted_action`.
   - Keep #general (and #announcements) as Slack's default channels.
6. In each private channel the portal should manage, run `/invite @Olentra Portal`.

## Backend (`backend/realtime-server/src`)

It follows the shape of the existing integrations: Zoom's client and webhook, GitHub's reconcile, and Quidlo's admin page.

**New files**
- `modules/slack/slack-client.ts`
  - `readSlackConfig(env)`: returns null when Slack is off, like `readZoomConfig`.
  - `createSlackClient(config, { fetcher, sleep, now })`, copied from `modules/zoom/zoom-client.ts`:
    - 15 s timeout.
    - Retries on 429 (honouring `Retry-After`) and on 5xx.
    - Checks Slack's `ok: false`, since Slack returns errors with HTTP 200, and throws `SlackError(code)`.
    - Cursor pagination. No secrets in error messages.
  - Methods: `auth.test`, `users.list`, `conversations.list/members/join/create/invite/kick`, `usergroups.list/create/users.list/users.update`, `chat.postMessage`.
- `modules/slack/slack-webhook.ts`: `verifySlackRequest()`, the same as `modules/zoom/zoom-webhook.ts`. It checks the HMAC-SHA256 of `v0:{ts}:{body}` within a 5-minute window, using `timingSafeEqual`.
- `interfaces/http/slack-events.routes.ts`: `SLACK_EVENTS_PATH = "/integrations/slack/events"`, copied from `zoom-webhook.routes.ts`.
  - 256 KB body limit; the signature is verified before parsing.
  - Answers `url_verification` with the challenge.
  - Ignores events from other workspaces.
  - Stores each event and replies 200 at once; Slack retries if it gets no reply within 3 s.
- `modules/slack/slack-access.ts`: the module, exposing `{ initialize, supports, execute, reconcile, ingest, enabled }`.
- `modules/lifecycle/still-interning.ts`: the eligibility rule moved out of `quidlo-invites.ts` (`const active = …`, line 157), so Quidlo and Slack share one definition.

**Edits**
- `app/command-dispatcher.ts`:
  - Add an option `slack?: SlackClient | null`. `undefined` reads the env, `null` turns Slack off, and an object is a test fake, the same as `github`.
  - Initialise the module and route `slack.supports(method)` next to lines 915–916.
  - Export `runSlackSync`, `slackEnabled`, `ingestSlackEvent` and `slackSigningSecret`.
  - Add `data.slackIntegration` to the snapshot for the intern portal, like `githubIntegration` (line 622).
- `app/create-service.ts`:
  - Add a leased job `slack-sync`, every 2 minutes, next to `github-access` (line 388). Add its stop to `close()` (line 452).
  - Mount the events route next to Zoom's (lines 427 and 526).
- `modules/audit/decision-audit.ts`: add an area `integrations: /^(quidlo|slack)\./`. This also gives Quidlo a filter, which it lacks today.
- `modules/privacy/erase.ts`: add the Slack collections to the list that is always erased (line 77).
- `tests/integration/indexes.test.ts` and `server.test.ts`: build the domain with `slack: null`. Bun loads the production `.env` into tests, so they would otherwise create a real client.

**Data** (Mongo adds the `intern_` prefix automatically)

| Where | Holds |
|---|---|
| `applications.slackAccount` | `{ id, email, name, linkedOn, linkedBy (email or staff), welcomedOn?, deactivatedOn?, keep? }`, like `githubAccount` |
| `slack_state` | Documents: `workspace` (team, bot user, scopes, whether user groups are available), snapshots of `members`, `channels` and `usergroups`, and `settings` (invite link and expiry, auto-invite switch, welcome and farewell text) |
| `slack_rules` | `{ _id: "SLR-…", name, audience: { programIds, schedules, batches }, test, channelIds, userGroupIds, keepAfterEnd, enabled }` |
| `slack_grants` | One row per channel or group per Slack user. `_id` is `"<target>#<slackUserId>"`. Fields: `kind`, `applicationIds`, `sources` (`rule:SLR-1`, `manual`), `status` (pending, added, preexisting, left, removing, removed, error), `excluded`, `lastError`, timestamps |
| `slack_invites` | `{ _id: applicationId, email?, sentAt, sentBy, linkVersion, count }`. The optional email is the per-intern Slack email (Zoom uses the same override pattern) |
| `slack_events` | `{ _id: event_id, type, status, receivedAt, … }`. Expires after 30 days, and stops Slack's retries from being processed twice |
| `slack_messages` | Bulk DM and channel-post jobs, with a status for each recipient |

**The sync job** (`slack-sync`, every 2 minutes; commands nudge it to run straight away under the same lease)
1. **Process stored events:** new members, profile changes (a new email, deactivation), people joining or leaving channels, and user group changes.
2. **Refresh snapshots** (`users.list`, `conversations.list`, `usergroups.list`) every 10 minutes, or when asked.
3. **Link new joiners:** an eligible application with a matching email gets `slackAccount` set, and the link is audited.
4. **Work out desired access per Slack user:** the matching enabled rules plus any manual extras, across all of that person's applications (one person can hold two roles). Ended interns keep only rules marked "keep after the internship".
5. **Add:**
   - Public channel: the bot joins if needed, then calls `conversations.invite`.
   - Private channel the bot isn't in: the rule shows "invite the bot".
   - User group: read the current members, change only the people the portal manages, write once, then read back to confirm.
6. **Remove:** only access the portal added, never `preexisting`, and at most 20 removals per run. That's the same brake as GitHub's `MAX_REVOCATIONS_PER_RUN`. A bigger wave pauses and shows an alert.
7. **Send:** invite emails (when the switch is on), one welcome DM per person, and queued messages at about one per second.
8. **Handle a plan downgrade:** if Slack answers `paid_teams_only` or `plan_upgrade_required`, user-group features turn off with a banner and channels keep working. This covers the trial ending unpaid.

**Commands (`slack.*`)**
- Admin-only through `authorizeStaff`'s default. The module checks `isAdmin` again, like Quidlo.
- `slack.mine` is for interns and only returns their own data.

| Command | Purpose |
|---|---|
| `slack.overview` | Connection, workspace, setup checklist, invite link, counts, last sync and errors |
| `slack.list` | Interns with their Slack status, filters and paging, like `quidlo.list` |
| `slack.sync` | Sync now |
| `slack.settings.save` | Invite link and expiry, auto-invite switch, welcome and farewell text |
| `slack.invite.send` | Email the invite link to selected interns (up to 50 per call) |
| `slack.link`, `slack.unlink`, `slack.setEmail` | Fix matching |
| `slack.unmatched`, `slack.ignore` | Slack members not linked to an intern. Staff are recognised by email and left out |
| `slack.rules.list`, `.save`, `.delete`, `.preview` | Access rules. Preview shows who would be added or removed |
| `slack.targets`, `slack.channel.create`, `slack.usergroup.create` | Pickers, and creating channels and groups |
| `slack.access.set` | Add or remove one channel or group for one intern |
| `slack.message.send`, `slack.message.status` | DM selected interns or post to a channel |
| `slack.offboard.list`, `slack.keep` | Ended interns still active in Slack; mark someone as kept on purpose |
| `slack.mine` (intern) | Their own status, the invite link while eligible, and their channels with links |

## Email and intern portal

- **New automated email `slack-invite` ("Join Olentra on Slack"):**
  - Add an entry to `AUTOMATED_EMAILS` (`modules/email-templates/automated-templates.ts`).
  - Add `slack-invite` to `ApplicantStatus` and a button branch in `infrastructure/email/mailer.ts`.
  - The link is picked at send time in `create-service.ts` (lines 192–204) and forwarded by `deliverApplicantStatus`. The email reads the current invite link when it is sent, and is skipped if the link has expired or the intern has already joined.
  - Sending follows the handbook invite sweep (`sweepInvites`, `handbooks.ts` line 256), so nobody gets two. Progress shows in the existing email progress bar.
- **Portal home** (`components/intern/portal/PortalDashboard.jsx`): a "Join our Slack" card with the invite button. After joining, it becomes "Your channels", with links that open Slack.
- **Profile → Connected accounts** (`components/intern/portal/PortalProfile.jsx`): "Slack: connected as …".
- **Don't use** the `settings.integrations` flags, which nothing reads and which the server rejects. Slack is switched on by env, like Zoom.

## Admin dashboard (`apps/web/src`)

- **Page:** `app/intern/dashboard/slack/page.jsx` → `components/intern/dashboard/SlackPage.jsx`, with these tabs:
  - **Interns:** status (Not invited, Invited, Joined, Applying, Needs attention, Offboard, Done), filters, bulk "Send invite", "Copy emails for Slack" (moved here from the Quidlo page), and the Unmatched list.
  - **Access rules:** create and edit rules with channel and group pickers, a preview, and problems per rule (bot not in the channel, channel archived).
  - **Channels & groups:** list them and create new ones.
  - **Messages:** DM selected interns or post to a channel, with delivery status.
  - **Setup:** connection checklist, invite link and expiry, auto-invite switch, welcome and farewell text.
- **Intern detail page** (`ApplicantDetailPage.jsx`): a Slack panel showing the account, channels and groups, with add, remove, link and unlink.
- **Wiring:**
  - A nav entry (`InternshipProvider.jsx` line 22) and an icon (`DashboardShell.jsx`).
  - `case "slack"` as admin-only in `staffAccess.js`.
  - Commands in `InternshipProvider.jsx`, and `backgroundWrites` entries in `lib/intern-committed-write.mjs`.
  - The route in `scripts/naming-and-routes.test.mjs`; CI fails without it.
  - Labels and a filter in `lib/intern/audit-labels.mjs`.
- Read `node_modules/next/dist/docs/` before writing UI code, as `apps/web/AGENTS.md` asks.

## Privacy and audit

- Every change appears in Staff activity: `slack.linked`, `slack.channelAdded`, `slack.channelRemoved`, `slack.groupAdded`, `slack.groupRemoved`, `slack.ruleSaved`, `slack.inviteSent`, `slack.messageSent`, and so on. Automatic changes are signed "Slack sync", and emails are masked in audit details.
- The portal never reads message contents. Snapshots keep only id, name, email and flags, and deactivated members drop out of them.
- `applications.slackAccount` is erased with the application. `erase.ts` also clears `slack_invites`, the person's `slack_grants` references, and their `slack_messages` recipient entries.

## Phases

Each phase is its own PR. Slack stays off until the env is set, so auto-deploy to main is safe.

1. **Connect and see:** client, events route, snapshots, automatic linking, the Slack page (Setup, a read-only Interns tab, Unmatched), the audit area, `docs/slack-integration.md`, and the env docs (`.env.example`, README, `docs/architecture-and-routes.md`).
2. **Channels and groups:** rules, grants, adding and removing, the per-intern panel, creating channels and groups, and removals when internships end.
3. **Invites:** invite link with an expiry warning, the `slack-invite` email (manual plus the switch), the portal card and profile row, and moving "Copy emails for Slack".
4. **Messages and offboarding:** welcome and farewell DMs, bulk DMs and channel posts, and the "Deactivate in Slack" list.

Later, if wanted: a channel per project team, created and archived with the team. Also "Sign in with Slack", for interns whose Slack email differs.

## Verification

- **Unit tests:** in-memory Mongo and a fake Slack. Run `cd backend/realtime-server && bun run test && bun run typecheck`.
  - Client: `ok: false` mapping, 429 retry, pagination, timeout.
  - Events: good, bad and old signatures; the challenge answered only after the signature passes; duplicate event ids; other workspaces ignored.
  - Access:
    - Email matching and rule audiences.
    - Adds, `preexisting` never removed, and the removal brake.
    - Changing one intern never changes another, and user-group writes keep everyone else in the group.
    - Ended interns are removed except from keep-after rules, and a move from Dropped to Active adds them back.
    - `paid_teams_only` turns groups off while channels keep working.
    - A private channel without the bot gives a clear message.
  - Eligibility helper: Quidlo's existing tests still pass.
- **Integration tests** run in CI only, against a throwaway Mongo. Locally they are skipped; never point them at the `.env` database.
- **Other checks:** `npm run test:naming`, the web build, and `test:admin`.
- **UI:** preview with the mock launch config and check every tab in light and dark.
- **Live rollout:**
  1. Set the env. The Setup tab should show all green.
  2. In Test mode, use one test account, `#portal-test` and `@portal-test`.
  3. Join through the invite link. Within a minute the account should be linked, added to both, and sent the welcome DM.
  4. Mark the test intern Completed. They should be removed and listed under Deactivate.
  5. Then create the real rules.

## Risks

| Risk | What happens |
|---|---|
| An intern joins with a different email | They appear in the Unmatched list for one-click linking |
| A Slack setting blocks the bot (group editing or channel removal) | The Setup checklist names the setting to change |
| The invite link leaks | Anyone with it could join. Unmatched flags unknown joiners; rotate the link in Slack |
| The trial ends unpaid | User groups turn off; everything else keeps working |
