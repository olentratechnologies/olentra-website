# Slack integration

The portal keeps track of which interns are in the company Slack workspace. Admins see it in **Dashboard → Slack**:
- who has joined;
- who still needs the invite link;
- whose internship has ended while their Slack account is still active.

Interns are matched to their Slack accounts by email. Anyone who uses a different address in Slack can be linked by hand.

**Access rules** (phase 2) put interns into channels and user groups automatically. For example, "Software Engineer · Full-time → #engineering and @eng-interns", or "Every intern → #interns". Admins can also add or take out one channel or group for a single intern.

**Invites** (phase 3) email the workspace invite link to interns who aren't in Slack yet. Admins send them from the Interns tab, or switch on automatic invites. Interns also see a "Join our Slack" card in their portal, and their channels once they're in.

**Messages and offboarding** (phase 4) add messages from the Slack app: an optional welcome and farewell message, and messages admins send to chosen interns or post in a channel. They also list interns who finished but are still in Slack, so an admin can deactivate them (or mark them kept on purpose).

This covers all four phases of [the Slack plan](plans/slack-integration.md). The Slack app below asks for every permission they need, so it only has to be set up once.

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

### Access rules, channels and user groups

Each rule has:
- **An audience:** roles, Full-time or Part-time, and batches. An empty list means everyone.
- **What they get:** channels and user groups.
- **"Keep after the internship":** for alumni channels.

Rules made in Test mode only apply to test accounts. **Dashboard → Slack → Channels & groups** lists what the app can see and can create new channels and user groups.

What the portal does, on every sync and within seconds of a change:
- **Adds** interns who match a rule once they're in Slack. In a public channel the app joins first; Slack only lets members add people. In a private channel, someone has to `/invite @Olentra Portal` first.
- **Never removes anyone it didn't add.** People who were already in a channel or group when a rule first applied to them are marked "already there" and left alone, even after their internship.
- **Doesn't force anyone back.** If an intern leaves a channel, or someone removes them in Slack, they're marked "left". An admin can press **Add again**.
- **Takes back what it added when an internship ends** (Completed, Dropped, withdrew), except from "keep after the internship" rules. Channels and groups added by hand go too.
- **User groups:**
  - Slack replaces a group's whole member list on every change. So the portal reads the current members first and changes only the people it manages.
  - Slack doesn't allow guests in user groups, or a user group with nobody in it.
- **Limits:**
  - At most 60 additions and 20 removals per run; the rest follow in the next run, two minutes later.
  - If more than 30 removals would happen at once (a rule deleted by mistake, say), removals pause. Setup shows **Apply removals** until an admin checks the rules and confirms.

**Per intern:** Interns → **Channels & groups…** shows what someone should have, why (which rule, or "added by hand"), and where it stands:
- **In it**
- **Being added**
- **Left**
- **Couldn't add** (with Slack's reason)
- **Being removed**
- **Taken out by an admin**

**Take out** on something a rule gives is remembered as an exception for that intern.

### Batch channels

Interns have their own workspace, **Olentra Interns**. Each batch gets three channels there:

| Channel | Type | Who the portal puts in it |
|---|---|---|
| `batchN-announcements-fulltime` | Private | Full-time interns of that batch |
| `batchN-announcements-parttime` | Private | Part-time interns of that batch |
| `batchN-help` | Public | Every intern of that batch |

`batchN` is the batch name in lower case without spaces or punctuation: "Batch 3" gives `batch3`. Slack adds every member to `#general` by itself.

- **When they're made:** creating a batch under Settings → Batches asks for its channels, while **Create channels for new batches** is on (Slack → Setup → Batch channels; off until an admin switches it on). The sync makes them within a couple of minutes. The same card has **Create Slack channels** for any other batch.
- **What's made:** the three channels, their descriptions, and three access rules (marked "Batch channels" under Access rules). The rules work like any other: interns are added once they're in Slack and taken out when the internship ends.
- **Staff:** Slack hides a private channel from everyone who isn't in it, owners included. So the app adds the workspace's owners and admins to every channel it makes. Add mentors in Slack by hand.
- **Existing channels are kept:** a channel that already has the name is used as it is. Nothing is renamed, nobody is added or removed, and its description stays. A private one has to have the app in it first (`/invite @Olentra Portal`); the batch shows **Needs your attention** until then.
- **Failures:** Slack being down never stops a batch being created. The sync tries five times, then the batch waits with Slack's reason and a **Try again** button. Each step is saved, so a retry continues where it stopped.
- **Before they join:** an intern who accepted an offer counts for the batch they will join (the joining batch, when one is set), so they aren't put in one batch's channels and moved later.
- **Two batches with the same channel names** ("Batch 3" and "batch-3"): the second is stopped. Make its channels by hand.

**Slack starts with batch** (same card) leaves earlier batches out of Slack: they aren't listed, invited, linked by email or put in channels. Use it when earlier batches are in another workspace. Someone linked by hand is still managed. Changing it never removes anyone.

### Changing workspace

The portal keeps data for one workspace. When the server gets a token for another one, every saved Slack ID is wrong, so the sync stops and Setup shows **Switch workspace**. Nothing syncs until an admin types the new workspace's name. The switch:

- removes every intern's link to a Slack account, keeping the old one on the application as `slackAccountPrevious`;
- clears what the portal added where, per-intern changes, sent invites, the invite link, stored events and the ignored list;
- switches off every access rule (their channels are the old workspace's), automatic invites, and the welcome and farewell messages;
- forgets every batch's channels;
- changes nothing inside either Slack workspace.

After it, people are matched again by email as they join. Add the new invite link, set up batch channels, then switch rules and messages back on as needed. Take a database backup first.

### Invites

Slack's Pro plan doesn't let an app invite people, so the portal emails them the workspace's invite link.

- **The link:** in Slack, choose **Invite people → Copy invite link**. **Edit link settings** shows when it expires. A link lasts 30 days and works for up to 400 people.
  - Paste the link and its last day under **Setup → Invite link**.
  - Anyone with the link can join, so the portal only shows it to admins, emails it to interns who should be in Slack, and shows it in those interns' own portal. The audit log records only that it changed, never the link.
  - Setup warns five days before the link stops working. Once it expires, invite emails wait until a new link is saved.
- **Sending:** in the Interns tab, select people who aren't in Slack and choose **Email Slack invite** (at most 50 at a time), or **Email invite** on a row.
  - The email is the automated email "Slack invitation"; its wording can be changed under Settings → Automated emails. Its button is the invite link.
  - A second click within ten minutes is skipped.
  - Just before each email goes out, the portal checks again: it's dropped if the intern has joined Slack (or someone with their email has), stopped interning, or the link has expired.
- **Automatic invites** (off until switched on): every couple of minutes, the sync emails the link once to each intern who should be in Slack, isn't, and was never sent the current link. Saving a new link sends it once more to everyone still waiting, since the old one may have expired. Test accounts are left out, and at most 50 go out per run. Setup shows how many would get it before you switch it on.
- **Statuses:** the Interns tab shows **Invite sent** (with the date, how many times, and whether it was automatic) until they join.
- **The intern's portal:**
  - A **Join our Slack** card with the button, while they need it. It asks them to sign up with the email the portal knows.
  - **Your Slack channels** once they're in, linking to the channels the portal put them in.
  - **Profile → Connected accounts** shows their Slack account.
  - Interns never see anyone else's data, and finished interns aren't shown the link.

### Messages and offboarding

Messages come from the Olentra Portal app and show up under its **Messages** tab in Slack. The portal never reads replies or any other Slack messages.

**Welcome message** (off until switched on):
- Sent once to each intern who's linked to Slack *after* welcomes were switched on. People already in Slack before that don't get one.
- Placeholders: `{firstName}`, `{fullName}`, `{channels}` (the channels the portal put them in).
- A failed send is retried in the next runs, three times at most.

**Farewell message** (off until switched on):
- Sent once when someone stops interning while they're in Slack: Completed, Dropped, or withdrew.
- The portal notices this as a change between two runs, so people who had already finished before it was switched on don't get one.
- A failed send is retried in the next runs, three times at most.
- Someone made Active again and finishing again gets another.

**Messages from admins:**
- Pick interns, or a channel, and write the text (up to 3000 characters).
- To people:
  - The placeholders work, filled in for each person.
  - Each Slack account gets it once, even someone with two applications.
  - Interns who aren't in Slack are skipped and listed.
- In a channel: no placeholders. The app joins a public channel first; a private channel needs `/invite @Olentra Portal`.
- Delivery happens in the sync (straight away, then every two minutes), at most 100 messages per run. Each person shows sent, failed (with Slack's reason) or skipped.
- Text is sent exactly as typed: `&`, `<` and `>` are escaped, so nobody can @-mention the whole channel by accident.
- Messages are kept 90 days.

**Offboarding:**
- Slack's Pro plan doesn't let the app deactivate anyone. Interns who finished but are still active in Slack show **Internship ended · still in Slack**, and Setup reminds you how many there are.
- Deactivate them in Slack admin. They turn to **Deactivated in Slack** within seconds (Slack sends a profile change).
- **Kept on purpose** (someone hired, say) takes them off the list. The access the portal added still goes when the internship ends.

**Staying current**
- Slack sends an event when someone joins or a profile changes (name, email, deactivated). The portal stores the event and applies it within seconds.
- The `slack-sync` job runs every two minutes on the production server. It:
  - applies any stored events;
  - re-reads the whole member list every 10 minutes;
  - checks the token, scopes and plan every hour;
  - links people by email;
  - re-reads the channel and user group lists every 10 minutes;
  - applies the access rules.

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

The easy way: from your own computer, run

```bash
SLACK_TEAM_ID=T0CL95RE84B scripts/deploy/slack-env.sh
```

It asks for the bot token and the signing secret, hidden, and sends them to the server over SSH. It writes them into `.env` and keeps a backup as `.env.bak-<time>`. Then it restarts `olentra-realtime` and checks that Slack is on. Use the same script to change the token later.

By hand instead: edit `.env`, then run `sudo systemctl restart olentra-realtime`. In `journalctl -u olentra-realtime`, the warning "Slack is off: …" should be gone.

### 3. Events (in the Slack app)

1. **Event Subscriptions → Enable Events**.
2. Set **Request URL** to `https://ws.olentratechnologies.com/integrations/slack/events`. Slack checks it straight away, which only works once step 2 is done.
3. Under **Subscribe to bot events**, add:
   - `team_join`
   - `user_change`
   - `subteam_members_changed`

   The portal acts on the first two. Channel joins and leaves aren't subscribed: the sync re-reads channel members every run, and `member_joined_channel` would make Slack add the `mpim:read` permission.
4. **Save Changes**, and reinstall the app if Slack asks.

### 4. Slack workspace settings

Access rules need these (Slack admin → **Settings & permissions**):
- **User groups:** let **Everyone** create and change user groups. Slack only lets an app change group members with that setting.
- **Channel management:** allow members to be removed from channels. Otherwise Slack refuses with `restricted_action`.
- **Default channels:** keep #general (and #announcements). New members join them automatically, so rules can't use #general.
- **Private channels** a rule should use: run `/invite @Olentra Portal` in each one. Slack only shows an app the private channels it's in.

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
  - The `slack_state` document `batches` holds the two batch settings and each batch's channels, rules and status.
  - `slack_state`: the workspace check, a copy of Slack's member list (ID, names, email, flags), and the ignored list. Bots, and deactivated people who aren't linked or matched to anyone, are left out.
  - `slack_events`: events for 30 days (TTL index). A member's details are removed from an event once it's applied, and an event ID is stored once (Slack retries).
  - On the application: `slackAccount` (Slack ID, email, name, how it was linked, when it was deactivated) and `slackUnlinked` (an account an admin unlinked). Both go when the application is erased.
  - `slack_rules`: the access rules.
  - `slack_grants`: one row per channel or group per Slack member, saying what the portal did (added, already there, left, removed, couldn't add). It holds only Slack IDs. Removed rows go after 90 days.
  - `slack_overrides`: per-intern additions and exceptions, erased with the applicant.
  - `slack_messages`: messages sent from the dashboard, with each recipient's status; kept 90 days, and an erased applicant comes off the recipient lists. The `slack_state` document `messages` holds the welcome and farewell settings and who was interning at the last run.
  - On the application, `slackAccount` also records `welcomedOn`, `farewellOn` and `keep`.
  - `slack_invites`: the last invite email queued for each application (when, how many times, automatic or not), erased with the applicant. The `slack_state` document `settings` holds the invite link, its last day and the automatic-invites switch.
  - The `slack_state` documents `channels`, `usergroups` and `access` hold the copies of Slack's lists and the last access run.
  - Audit entries go to `staff_audit` (Audit log → Integrations):
    - `slack.linked`, `slack.unlinked`, `slack.ignored`, `slack.unignored`;
    - `slack.channelAdded`, `slack.channelRemoved`, `slack.groupAdded`, `slack.groupRemoved`;
    - `slack.ruleSaved`, `slack.ruleDeleted`, `slack.channelCreated`, `slack.groupCreated`;
    - `slack.accessAdded`, `slack.accessRemoved`;
    - `slack.inviteSent`, `slack.settingsSaved`;
    - `slack.batchChannelsCreated`, `slack.batchSettingsSaved`, `slack.workspaceSwitched`;
    - `slack.welcomeSent`, `slack.farewellSent`, `slack.messageSent`, `slack.messagesSaved`, `slack.kept`, `slack.unkept`.

    Automatic changes are signed "Slack sync".
- **Logs** (`journalctl -u olentra-realtime`):
  - Look for "Slack event rejected" (a bad signature or an old request), "Slack sync failed" and "Applying Slack events failed".
  - Tokens are never logged.
- **Changing the token:** reinstall the app in Slack, put the new `SLACK_BOT_TOKEN` in `.env` and restart.
- **Turning it off:** set `SLACK_ENABLED=off` and restart. The links stay on the applications.

## Local development

Slack stays off locally unless the `SLACK_*` variables are set. The local `.env` points at the production database, so don't enable Slack locally against it.

- **Tests** use an in-memory database and a fake Slack:
  ```bash
  cd backend/realtime-server && bun test tests/unit/slack-client.test.ts tests/unit/slack-events.test.ts tests/unit/slack-access.test.ts tests/unit/slack-channels.test.ts tests/unit/slack-batches.test.ts
  ```
- **The page** can be previewed with the mock backend: the `olentra-mock-backend` and `olentra-web-preview` launch configs.

## Edge cases

- **The token belongs to another workspace:** with `SLACK_TEAM_ID` set to a different one, the sync stops and **Setup** says which workspace the token is for. Nobody is linked. When the token and `SLACK_TEAM_ID` agree but the saved data is from another workspace, see "Changing workspace".
- **Slack can't be reached:** the saved list stays and **Setup** shows the error. The next sync retries.
- **A permission is missing:** **Setup** lists it. Add it under OAuth & Permissions, reinstall the app, and press **Sync now**.
- **A deactivated account while still interning** shows **Deactivated in Slack** with a warning. Reactivating them in Slack turns it back to **In Slack**.
- **Guests:** Slack guests are matched like members and show a guest badge. They can be added to channels, but Slack doesn't allow them in user groups.
- **A rule's channel becomes unusable** (archived, deleted, or the app was removed from a private channel): the rule and **Setup** say so. Nobody is removed from it.
- **Slack settings block the app:** additions or removals show Slack's reason with the setting to change ("Channel Management", "User Groups"), and are retried every run.
- **The workspace drops to the free plan:** Slack empties every user group. **Setup** says user groups aren't available, rules can't use them, and channels keep working. The group parts of rules are skipped quietly (not listed as failed additions) until a paid plan brings groups back.
