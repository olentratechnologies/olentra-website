# Slack integration

The portal keeps track of which interns are in the company Slack workspace. Admins see it in **Dashboard → Slack**:
- who has joined;
- who still needs the invite link;
- whose internship has ended while their Slack account is still active.

Interns are matched to their Slack accounts by email. Anyone who uses a different address in Slack can be linked by hand.

This is phase 1 of [the Slack plan](plans/slack-integration.md). Channels and user groups, invite emails, and messages come in later phases. The Slack app below already asks for the permissions those phases need, so it only has to be set up once.

**What Slack's Pro plan doesn't allow:** no Slack plan below Business+ lets an app invite people into the workspace or deactivate them. Inviting (by email or invite link) and deactivating stay manual in Slack; the portal tells you who needs it.

The portal never reads Slack messages.

## How it works

**Who should be in Slack:** interns who accepted an offer and are still interning. This is the same rule as Quidlo and the old "Copy emails for Slack" button:
- Someone who accepted a formal offer counts before onboarding is approved.
- Completed and Dropped interns don't count, and neither does anyone who withdrew.

**Matching**
- A Slack member is linked to an application when the Slack email equals the application email (case doesn't matter).
- One person with applications for two roles shares one Slack account.
- An account linked to one person is never matched to anyone else.
- Members Slack can't match show under **Unmatched**:
  - **Unknown:** with suggestions from people whose names are similar. Names are only ever suggestions; linking needs an admin's click.
  - **Staff:** the email belongs to a staff account, or the member is a Slack owner or admin.
  - **Ignored:** an admin marked them as not an intern.
- **Unlink** removes a link and stops the portal matching that same account by email again. Linking by hand clears that.

**Status of each intern**

| Status | Meaning | What to do |
|---|---|---|
| Internship ended · still in Slack | Completed, dropped or withdrew, and the Slack account is active | Deactivate them in Slack admin |
| Not in Slack yet | Should be in Slack; no Slack account found | Send them the invite link, or link their account if it uses another email |
| Deactivated in Slack | The Slack account is deactivated | Nothing, unless they're still interning (shown as a warning) |
| In Slack | Should be in Slack, and is | — |

**Staying current**
- Slack sends an event when someone joins or a profile changes (name, email, deactivated). The portal stores the event and applies it within seconds.
- The `slack-sync` job runs every two minutes on the production server. It:
  - applies any stored events;
  - re-reads the whole member list every 10 minutes;
  - checks the token, scopes and plan every hour;
  - links people by email.

## Setup

### 1. Slack app (as a workspace owner or admin)

1. Open https://api.slack.com/apps and choose **Create New App → From a manifest**. Pick the Olentra workspace and paste:
   ```yaml
   display_information:
     name: Olentra Portal
     description: Keeps Olentra interns' Slack access in step with the internship portal.
   features:
     bot_user:
       display_name: Olentra Portal
       always_online: false
     app_home:
       home_tab_enabled: false
       messages_tab_enabled: true
       messages_tab_read_only_enabled: true
   oauth_config:
     scopes:
       bot:
         - users:read
         - users:read.email
         - channels:read
         - channels:join
         - channels:manage
         - groups:read
         - groups:write
         - usergroups:read
         - usergroups:write
         - chat:write
         - im:write
   settings:
     org_deploy_enabled: false
     socket_mode_enabled: false
     token_rotation_enabled: false
   ```
   Phase 1 uses `users:read` and `users:read.email`. The others are for channels, user groups and messages in later phases.
2. **Install to Workspace** and allow it.
3. Copy two values:
   - **OAuth & Permissions → Bot User OAuth Token** (starts with `xoxb-`).
   - **Basic Information → App Credentials → Signing Secret**.
4. Find the workspace ID: open Slack in a browser. The address is `https://app.slack.com/client/T…/…`, and the part starting with `T` is the ID.

### 2. Server settings

The settings go in `backend/realtime-server/.env` on the production server (129.159.20.255). Never put them in Git or chat.

```
SLACK_ENABLED=on
SLACK_BOT_TOKEN=xoxb-…
SLACK_SIGNING_SECRET=…
SLACK_TEAM_ID=T…          # optional: refuses a token or events from any other workspace
```

Then run `sudo systemctl restart olentra-realtime`. In `journalctl -u olentra-realtime`, the warning "Slack is off: …" should be gone.

### 3. Events (in the Slack app)

1. **Event Subscriptions → Enable Events**.
2. Set **Request URL** to `https://ws.olentratechnologies.com/integrations/slack/events`. Slack checks it straight away, which only works once step 2 is done.
3. Under **Subscribe to bot events**, add:
   - `team_join`
   - `user_change`
   - `member_joined_channel`
   - `member_left_channel`
   - `subteam_members_changed`

   Phase 1 acts on the first two; the rest are for later phases.
4. **Save Changes**, and reinstall the app if Slack asks.

### 4. Slack workspace settings

These are not needed for phase 1, but set them now (Slack admin → **Settings & permissions**):
- **User groups:** let **Everyone** create and change user groups. Slack only lets an app change group members with that setting.
- **Channel management:** allow members to be removed from channels. Otherwise Slack refuses with `restricted_action`.
- **Default channels:** keep #general (and #announcements). New members join them automatically.

### 5. Check it

1. Open **Dashboard → Slack → Setup**. It should show the workspace and the bot, with no problems listed. Right after setup, "No events from Slack yet" is normal.
2. Press **Sync now**.

## Go-live checklist

1. **Setup** shows the workspace and bot, no missing permissions, and "User groups: available" while the workspace is on Pro.
2. **Interns:** people already in Slack show **In Slack**. Spot-check a few, and Test mode only shows test accounts.
3. **Unmatched:** link interns whose Slack email differs, and ignore members who aren't interns. Staff should already be under **Staff**.
4. **Events:** have one person join Slack with the invite link. Within seconds they should show **In Slack**, and **Setup** shows the time of the last event.
5. Work through **Internship ended · still in Slack**: deactivate them in Slack admin. They turn to **Deactivated in Slack** within seconds.

## Operations

- **Background job:** `slack-sync`, every two minutes. It runs only on the production server; `job_leases` keeps it to one instance.
- **Rate limits:**
  - The member list is read 200 at a time.
  - 429 answers wait for Slack's `Retry-After`.
  - 5xx answers and network errors are retried three times with backoff.
- **Data kept:**
  - `slack_state`: the workspace check, a copy of Slack's member list (ID, names, email, flags), and the ignored list. Bots, and deactivated people who aren't linked or matched to anyone, are left out.
  - `slack_events`: events for 30 days (TTL index). A member's details are removed from an event once it's applied, and an event ID is stored once (Slack retries).
  - On the application: `slackAccount` (Slack ID, email, name, how it was linked, when it was deactivated) and `slackUnlinked` (an account an admin unlinked). Both go when the application is erased.
  - Audit entries go to `staff_audit` (Audit log → Integrations): `slack.linked`, `slack.unlinked`, `slack.ignored`, `slack.unignored`. Automatic links are signed "Slack sync".
- **Logs** (`journalctl -u olentra-realtime`):
  - Look for "Slack event rejected" (a bad signature or an old request), "Slack sync failed" and "Applying Slack events failed".
  - Tokens are never logged.
- **Changing the token:** reinstall the app in Slack, put the new `SLACK_BOT_TOKEN` in `.env` and restart.
- **Turning it off:** set `SLACK_ENABLED=off` and restart. The links stay on the applications.

## Local development

Slack stays off locally unless the `SLACK_*` variables are set. The local `.env` points at the production database, so don't enable Slack locally against it.

- **Tests** use an in-memory database and a fake Slack:
  ```bash
  cd backend/realtime-server && bun test tests/unit/slack-client.test.ts tests/unit/slack-events.test.ts tests/unit/slack-access.test.ts
  ```
- **The page** can be previewed with the mock backend: the `olentra-mock-backend` and `olentra-web-preview` launch configs.

## Edge cases

- **The token belongs to another workspace:** with `SLACK_TEAM_ID` set, the sync stops and **Setup** says which workspace the token is for. Nobody is linked.
- **Slack can't be reached:** the saved list stays and **Setup** shows the error. The next sync retries.
- **A permission is missing:** **Setup** lists it. Add it under OAuth & Permissions, reinstall the app, and press **Sync now**.
- **A deactivated account while still interning** shows **Deactivated in Slack** with a warning. Reactivating them in Slack turns it back to **In Slack**.
- **Guests:** Slack guests are matched like members and show a guest badge.
- **The workspace drops to the free plan:** **Setup** says user groups aren't available. Phase 1 doesn't use them; later phases switch them off and keep channels working.
