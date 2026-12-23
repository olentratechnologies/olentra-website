# Slack: move to the Olentra Interns workspace, and create channels per batch

## Context

The portal's Slack integration is live and connected to the company workspace, **Olentra Technologies** (`T0CL95RE84B`). Interns now get their own permanent workspace, **Olentra Interns** (`T0CV4ECHZ7B`, `olentrainterns.slack.com`), created on 23 Dec 2026.

Each batch gets three channels there:

| Channel | Type | Who |
|---|---|---|
| `batchN-announcements-fulltime` | Private | Full-time interns of that batch |
| `batchN-announcements-parttime` | Private | Part-time interns of that batch |
| `batchN-help` | Public | Every intern of that batch |

`#general` and the private `mentors` channel are shared by all batches. Batch 2's three channels already exist; an admin made them by hand.

**Outcome:** when an admin creates a batch in the portal, its three channels appear in Slack. When an intern accepts an offer, they get the invite email and land in the right channels as soon as they join the workspace.

## What exists already (no new code)

- **Channel creation:** `createChannel` in `slack-channels.ts` creates public or private channels (`conversations.create`). The app is a member of what it creates.
- **Access rules:** a rule's audience is roles, schedules (`full_time`, `part_time`) and batches. The sync adds matching interns within seconds and removes them when the internship ends.
- **Who counts:** interns who accepted an offer and are still interning. That is exactly the "once they accept" trigger.
- **Invites:** automatic invite emails with the workspace invite link, and a "Join our Slack" card in the intern's portal.
- **`#general`:** it is the workspace's default channel, so Slack puts every new member in it. Rules can't use it and don't need to.

**A Slack limit that stays:** below the Business+ plan, no app can add a person to a workspace. So "automatically join" means: the portal emails the invite link on acceptance, the intern clicks it once, and everything after that is automatic.

## Decisions (defaults; any can change)

1. **One workspace:** the integration moves fully to Olentra Interns. It keeps state for one workspace, and supporting two would touch every Slack collection for a batch that is ending.
2. **Batch 1 stays out:** a new setting, **Slack starts with batch**, set to Batch 2. Earlier batches are not shown as "Not in Slack yet", get no invite email, and aren't linked by email. They finish in the company workspace, managed by hand. Someone an admin links by hand is still managed, so changing the setting never removes anyone.
3. **Trigger:** creating a batch (`program.createBatch`). A switch under Slack → Setup, **Create channels for new batches**, off until an admin switches it on (so nothing is made in the company workspace before the move). Each batch also has a **Create Slack channels** button, for batches made while the switch was off and for retries.
4. **Names:** the batch name in lower case without spaces or punctuation, then the suffix: "Batch 3" gives `batch3-help`. A long name is cut so the full channel name fits Slack's 80 characters.
5. **Staff in private channels:** Slack hides a private channel from everyone not in it, owners included. The app adds the workspace's owners and admins to every channel it makes. Mentors are added in Slack by hand.
6. **Leaving at the end:** interns are taken out of their batch channels when the internship ends, as rules do today. Channels are never archived or deleted by the portal.
7. **Plan:** nothing here needs a paid Slack plan. User groups are not used. When the Pro trial ends, history is limited to 90 days.

## Part A: connect the portal to Olentra Interns

Manual steps, in order. No code.

1. **Create the Slack app** in Olentra Interns from the manifest in `docs/slack-integration.md`, and install it. An owner does this in the browser.
2. **Event Subscriptions:** the same Request URL, with `team_join`, `user_change` and `subteam_members_changed`.
3. **Workspace settings:** allow members to be removed from channels. Keep `#general` as the only default channel.
4. **Add the app to the existing private channels:** `/invite @Olentra Portal` in both Batch 2 announcement channels.
5. **Invite link:** Invite people → Copy invite link, with its last day.

Steps 6 to 9 need the code in Part B deployed first:

6. **Switch the server:** `SLACK_TEAM_ID=T0CV4ECHZ7B scripts/deploy/slack-env.sh`, entering the new bot token and signing secret. The owner runs this; the values never go into Git or chat.
7. **Reset the old workspace's data** (see B1) with one admin action, after a database backup.
8. **Setup:** save the invite link, set **Slack starts with batch** to Batch 2, switch on **Create channels for new batches**, press **Sync now**, check there are no problems listed.
9. **Adopt Batch 2:** press **Create Slack channels** on Batch 2. The three channels exist, so they are adopted and only the rules are created.

## Part B: code

### B1. Changing workspace safely

Today nothing clears the old workspace's data when the token changes. Slack IDs from Olentra Technologies would stay on applications and never match.

- When the checked workspace ID differs from the stored one, the sync stops with a `workspace_changed` problem in Setup. It does nothing until an admin confirms.
- **Switch workspace** (admin only, typed confirmation) then:
  - copies `slackAccount` and `slackUnlinked` to `slackAccountPrevious` on each application, and removes them;
  - empties the member copy, channel and group copies, `slack_grants`, `slack_overrides` and `slack_invites`;
  - removes the invite link and turns automatic invites off;
  - disables every rule, since its channel IDs belong to the old workspace;
  - writes one audit entry, `slack.workspaceSwitched`.
- Welcome and farewell switches are turned off, so nobody gets a message by surprise after the reset.

### B2. Slack starts with batch

- `slack_state.settings.fromBatch` (a batch name, or empty for all).
- `people()` in `slack-access.ts` leaves out anyone in an earlier batch who isn't linked to a Slack account, using `compareBatches`. That one place feeds statuses, invites, linking, rules and messages.
- Setup shows the setting with the number of interns it leaves out.

### B3. Channels for a batch

New file `slack-batches.ts`, used by `slack-channels.ts`.

- **State:** `slack_state` document `batches`: the two switches' settings, and per batch `{ batch, slug, channels: { fulltime, parttime, help }, ruleIds, status, error, requestedBy, at }`. Status is `pending`, `ready` or `needs_attention`.
- **Request:** `program.createBatch` commits first. Then it calls `slack.batchRequested(name)`, which writes a `pending` row and nudges the sync. Slack being down never blocks creating a batch.
- **Sync step `ensureBatchChannels`**, before access rules are applied. For each pending batch, each step is safe to repeat:
  1. For each of the three names: use the saved ID; else find a channel with that name in the copy of Slack's list; else create it (private for the two announcement channels).
  2. `name_taken` with no visible channel means a private channel the app isn't in: `needs_attention`, "Invite @Olentra Portal to #name".
  3. Set the description ("Official announcements for Batch 3 full-time interns." and so on). This uses `conversations.setPurpose`, covered by the scopes the app has.
  4. Add the staff from decision 5.
  5. Create three rules, named "Batch 3 · Full-time announcements" and so on:
     - batch + `full_time` → the full-time channel;
     - batch + `part_time` → the part-time channel;
     - batch → the help channel.
  6. Mark `ready`, audit `slack.batchChannelsCreated`.
- **Limits:** three channels per batch, at most two batches per run. A failure keeps the row `pending` and retries next run; after five tries it becomes `needs_attention` with Slack's reason.
- **Client:** `setPurpose(channelId, text)` in `slack-client.ts`.

### B4. Interns join on acceptance

Mostly settings, plus one check.

- With the invite link saved and **Automatic invites** on, accepting an offer makes the intern eligible, and the next sync (two minutes at most) emails the link.
- On joining with the portal's email, `team_join` links them within seconds, and the three rules put them in their batch's channels. Slack adds `#general`.
- **Check:** `batchOf` gives the batch someone applied in until they join, then the intern's batch. With `joiningBatch` set, a person could be put in one batch's channels and moved on joining. The rule audience must use the batch they will join (`joiningBatchFor`) while they have no intern record.
- An intern moved to another batch, or switched between full-time and part-time, leaves the old channels and joins the new ones. This already works for anything the portal added.

### B5. Admin screens

- **Slack → Setup → Batch channels** (`SlackBatchChannels.jsx`): the switch, **Slack starts with batch**, and every batch with its channels, "Channels ready", "Creating…" or the problem, and **Create Slack channels** / **Try again**.
- **Slack → Setup:** the **Switch workspace** card when B1 applies.
- **Settings → Batches:** creating a batch says its Slack channels are being made.
- **Slack → Access rules:** rules made for a batch carry a "Batch channels" badge.

### B6. Documentation

Update `docs/slack-integration.md`: the Interns workspace, per-batch channels, the new settings, the workspace switch, and the new audit entries.

**Status (23 Dec 2026):** Part B is built and tested. Part A is still to do.

## Tests

In-memory database and the fake Slack, as the other Slack tests:

- Creating a batch queues it; the sync creates three channels with the right names and privacy, three rules, and adds staff.
- Running the sync twice creates nothing twice. A crash between steps continues where it stopped.
- Existing channels with the same names are adopted, not duplicated.
- A private channel the app isn't in gives `needs_attention` with the invite advice.
- Slack errors (`restricted_action`, rate limit, unreachable) retry, then surface.
- A full-time intern lands in full-time and help only; part-time likewise. A schedule or batch change moves them.
- `fromBatch` leaves Batch 1 out of statuses, invites and rules.
- The workspace switch: nothing syncs before confirmation; after it, old links are archived and rules disabled.
- Odd batch names: long, with punctuation, two names giving the same slug.

Then on the real workspace with test accounts: create "Batch 99", check Slack, accept an offer for a test intern, join with the link, check the channels, and remove the test channels by hand.

## Order of work

1. B1 and B2, with tests. Deploy.
2. Part A steps 1 to 8. The portal now runs on Olentra Interns.
3. B3 and B5, with tests. Deploy. Part A step 9 adopts Batch 2.
4. B4's check, automatic invites on. Batch 2 interns are invited.
5. B6.

## Risks

- **The invite link** lasts 30 days and 400 people. Setup already warns five days before. A lapsed link pauses invites, nothing else.
- **A different email in Slack:** the intern shows under Unmatched until an admin links them. The invite email already asks for the portal's email.
- **The switch is the one risky step.** It changes live data for every intern with a Slack link, so it runs after a backup and behind a typed confirmation, and keeps the old links.
- **Free plan after the trial:** channels, rules, invites and messages keep working. Only history shortens.
