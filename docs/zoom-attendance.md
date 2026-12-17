# Zoom attendance

Interns' attendance at the daily Zoom meeting is recorded automatically: when each intern joined and left, how long they were connected, and whether they were Present, Late, Partial or Absent. Admins manage it in **Dashboard → Attendance**. Mentors can run a standup for their own team (see Team standups). Interns see their meeting, a personal **Join meeting** button and their own history in **Portal → Attendance**.

Only Zoom connection times are recorded. There is no camera, screen or activity tracking, and the portal tells interns this.

## How it works

1. **Registration.** The Zoom meeting is set to "register once and choose dates". Every eligible intern (accepted offer or joined, by batch and Full-time / Part-time) is registered only for the meetings between their internship **start and end dates** from their accepted offer, so Zoom's confirmation email lists just their dates.
   - Zoom returns a **registrant ID** and a **personal join link**. The link is stored encrypted (AES-256-GCM, `ATTENDANCE_LINK_KEY`).
   - New interns are registered every hour, and an intern who clicks Join before that is registered on the spot. Interns whose internship has ended aren't registered.
   - Someone already registered for other dates (their dates were revised, their Zoom email changed, the meeting was extended, or they were registered before per-intern dates) shows **Needs re-registration**. They are only redone when an admin clicks **Re-register** on them, because Zoom then emails them a new link and the old one stops working.
   - Interns are also only *expected* on days inside their dates, so nobody is marked after their internship ends.
2. **The day's session.** Two hours before the meeting, the day's session is created with a snapshot of who is expected. The snapshot is topped up when the meeting starts, then never changes, so interns who join or leave the programme later don't rewrite history. The attendance policy is copied onto the session too.
3. **During the meeting.** Zoom's webhook sends joins and leaves. They are verified, stored and acknowledged at once, then applied every minute in the background. Admins see live, provisional attendance (refreshed every 20 seconds).
4. **After the meeting.** Zoom's participant list (`GET /past_meetings/{uuid}/participants`, or the report API if that isn't allowed) is fetched 2, 5, 10, 20, 30, 60, 120 and 180 minutes after the end. The result is final only when Zoom's list is complete: every row has a leave time, and everyone seen live is in it. After the last try, the session shows **Requires review**. An admin can then retry, or finalize with the data available.
5. **Records.** One record per intern per session. Admin corrections need a reason, go to the audit log, and are never overwritten by a later sync.

### Identity

Personal Zoom accounts don't reliably expose emails or account IDs, so a participant is matched in this order. A display name is never enough.

1. **Registrant ID**, from the intern's personal link.
2. A **Zoom account ID** already proven to be theirs. It is learned from a registrant-ID match, or from an admin's decision.
3. An exact match with the **email they registered with**. An admin can set a different Zoom email per intern, with a reason.
4. An **admin's decision** for that meeting: this participant is intern X, or not an intern.

5. **Staff**: the email Zoom reports is a staff account's, or the team standup's host. They are set aside as staff, so the host never counts as an unidentified person.

Anyone else is listed under **Not identified** with name-based suggestions. They are kept, never dropped. While anyone is unidentified, interns with no connection show **Requires review** instead of Absent.

### Calculation

- Connections are merged into their union, so reconnects add up and two devices at once count once.
- Only time inside the **attendance window** counts:
  - The window starts at the scheduled time, or when the host actually started if that was later.
  - It lasts the scheduled length, or until the meeting actually ended if that was sooner.
- **Present:** at least the minimum % (and minimum minutes, if set), first credited moment within the grace period.
- **Late:** meets the minimum, but arrived after the grace period.
- **Partial:** connected, but below the minimum.
- **Absent:** expected, the sync succeeded, and no connection was found.
- **Excused:** set by an admin.
- **Pending:** not final yet.
- **Requires review:** an identity or data problem needs an admin.
- **Attendance %** = (Present + Late) ÷ (Present + Late + Partial + Absent), over required meetings only. Excused, cancelled and pending meetings are left out.

Defaults (editable per meeting): 30 minutes, late after 5 minutes, present at 80%.

### Automatic decisions switch

Each meeting has **Automatic Present / Late / Absent**, which is **off** by default. While it's off:

- Everything is still recorded and calculated.
- Admins see the calculated result.
- Interns see **Pending**.

Turn it on (a reason is required, and the change is audited) only after a test meeting proves that interns are matched by registrant ID. See the go-live checklist below.

### Meetings switch (on / off)

Each meeting has a **Meetings** switch under its title on the Attendance page. Use it to stop meetings for a while (for example a week without stand-ups).

**Off** means nothing is scheduled until an admin turns it on again:

- Interns don't see the meeting card, its join link or the Attendance menu (the menu stays if they already have attendance history).
- No meeting day is created, no attendance is taken, and nobody is marked absent. Joins in Zoom while it's off are kept but ignored.
- New interns aren't registered with Zoom.
- Today's meeting is cancelled if nobody has joined it yet. One already running finishes and counts.
- **The Zoom meeting isn't changed.** It still exists in Zoom and in interns' calendar invites. To remove days in Zoom too, delete those occurrences in Zoom (the matching days show as cancelled).

**On** again:

- Only meetings that start from that moment count. The days it was off are never looked back at, so they can't turn into absences.
- If the switch cancelled today's meeting and it hasn't started yet, it comes back.
- New interns are registered within the hour.

Every change is in the activity log (Attendance), with an optional note. The meeting's **Edit** form no longer has an Active box; this switch replaces it.

### Team standups (set up by mentors)

A team can have its own standup, separate from the batch's meeting. The team's mentor sets it up in **Dashboard → Teams → the team → Standup**; an admin can do it for any team. Each team has at most one.

**Before it can start:** the team is active, has members, has a project and has a mentor (or an admin does it). An intern working alone can be put in a team of one.

**Setting it up**

1. In Zoom, the mentor schedules a *recurring* meeting with a set time, just for this team, hosted by a licensed user in the company's Zoom account.
2. In the Standup tab, they enter its meeting ID. The portal reads the days, time and length from Zoom (they're never typed, so the two can't disagree), and the mentor confirms.
3. The portal turns on registration for that Zoom meeting (this removes anyone already registered in it), registers each member with their own link, and tells them in the portal.

**Rules**

- A mentor can only open the standup of a team they're the mentor of, and can only connect a Zoom meeting where they are the host or an alternative host. The Zoom email must be the same as their staff email. If someone else hosts it, an admin connects it.
- For mentors: up to 30 minutes, at least 3 days a week (2 for a team of one), between 08:00 and 21:00 IST. Admins can go outside these.
- Who attends is always the team's current members. Someone who joins is registered within the hour (or when they click Join). Someone who leaves stops seeing it at once, and their Zoom link is removed within the hour.
- After changing the days or time in Zoom, choose **Update from Zoom**. Planned days move to the new time, and everyone gets a new link by email.
- Pausing works like the Meetings switch above.
- When a team gets a new mentor, the old mentor loses access at once. The Zoom meeting still belongs to its old host, so the new mentor creates their own and chooses **Change meeting**.

**Calendar.** Each member is emailed a repeating calendar invite for their standup, within about a minute. It ends on the last Zoom date or their internship's end date, whichever is first.

- A new time updates the same event. Pausing, archiving the team or leaving it cancels the event; resuming or joining another team sends a new one.
- An intern is in one team at a time, so a team standup and an individual one (a team of one) are separate events, and nobody has both.
- The event links to the portal's Attendance page, not to the personal Zoom link. Whether it appears by itself or after choosing Yes depends on the person's calendar settings.
- Invites show in the Email log as *Standup calendar invite*. What each person was last sent is in `standup_invites`.
- Pause a test standup before deleting its test accounts, so their events are cancelled first.

**Attendance.** The same policy as the defaults (late after 5 minutes, present at 80%, required). Mentors see each day's results but can't correct them. **Automatic decisions start off** for every new standup: the mentor sees the calculated results, interns see Pending, and absences don't count towards warnings until an admin turns it on for that standup.

**Admins** see every team in **Attendance → Team standups**, including teams without one. *Attendance* opens the same corrections, reports and registrations as a batch meeting.

**Not being expected twice.** A batch meeting has a **Leave out interns whose team has its own standup** option (Edit, off by default). While a team's standup is on, its members aren't expected at that batch meeting. It applies from the next meeting. People already registered keep the batch meeting in their own calendar.

**Zoom licences.** One host can't run two meetings at the same time on most plans, so stagger the times or give mentors their own licences.

## Setup

### 1. Zoom app (Zoom App Marketplace, as the account owner or an admin)

1. **Develop → Build App → Server-to-Server OAuth.** Name it "Olentra Attendance".
2. **Scopes** (nothing broader):
   - `meeting:read:meeting:admin`
   - `meeting:update:meeting:admin` (only used to turn registration on)
   - `meeting:write:registrant:admin`
   - `meeting:read:list_registrants:admin`
   - `meeting:delete:registrant:admin` (to replace a registration when an intern's dates change)
   - `meeting:read:list_past_instances:admin`
   - `meeting:read:list_past_participants:admin`
   - `report:read:list_meeting_participants:admin`
3. **Feature → Event Subscriptions:**
   - Endpoint URL: `https://ws.olentratechnologies.com/integrations/zoom/webhook`.
   - Events:
     - `meeting.started`
     - `meeting.ended`
     - `meeting.participant_joined`
     - `meeting.participant_jbh_joined` (joined before the host; Zoom sends this instead of "joined" while nobody is hosting)
     - `meeting.participant_left`
     - `meeting.participant_joined_waiting_room`
     - `meeting.participant_left_waiting_room`
   - Click **Validate** only after the secret token is on the server (step 2).
4. Fill in **Information** (contact name and email), then **Activate**.

### 2. Server settings

The settings go in `backend/realtime-server/.env` on the server. Never put them in Git or chat.

```
ZOOM_ENABLED=on
ZOOM_ACCOUNT_ID=…
ZOOM_CLIENT_ID=…
ZOOM_CLIENT_SECRET=…
ZOOM_WEBHOOK_SECRET_TOKEN=…   # Feature page → Secret Token
ATTENDANCE_LINK_KEY=…         # openssl rand -base64 32 (never change it once links are stored)
```

On the production box, `~/olentra-zoom-setup.sh` asks for the four Zoom values without showing the secrets. It keeps or creates the link key, backs up `.env` and restarts `olentra-realtime`.

`ZOOM_HOST_USER_ID` from the original brief isn't needed: attendance uses an existing recurring meeting, and creating meetings from the portal is a later step.

### 3. The meeting (Dashboard → Attendance)

1. **Add meeting:**
   - Zoom meeting ID.
   - Start time (IST), length and days.
   - Batches and schedule.
   - Policy.
2. **Check Zoom meeting.**
   - It must be a recurring meeting with a fixed time (type 8), hosted by a licensed user.
   - **Turn on registration** sets auto-approval and "register once and choose dates". **Changing the registration mode makes Zoom delete every existing registration of the meeting** (all join links stop working); the system records this and registers everyone again, each with a new email. Set the mode before registering anyone.
3. **Register interns now** (afterwards it runs hourly).
4. Optional, after the test: in Zoom, turn on "Only authenticated users can join". Don't restrict it to a domain, because interns use personal accounts.

## Go-live checklist

1. Run a test meeting with at least three interns on personal Zoom accounts:
   - Each joins through **their own Join button** in the portal.
   - Use desktop and phone.
   - Each leaves and rejoins once.
   - Also let one person join with the plain meeting link.
2. Check **Identity check**: every join should be matched **by registrant ID**, and the plain-link joiner should be unmatched.
3. After the meeting, open **Attendance**. The session should become **Final** within minutes. Check the durations against what happened.
4. If all of that holds, turn **Automatic Present / Late / Absent** on, with a reason such as the test's date and result.
5. If joins are not matched by registrant ID, keep it off and report what the Identity check shows.

## Operations

- **Background jobs** (all in MongoDB, safe across restarts and multiple instances through `job_leases`):
  - `zoom-attendance`, every minute: applies events, creates sessions, recovers missed meetings, runs due syncs.
  - `zoom-registrations`, hourly.
- **Recovery:**
  - A meeting whose end event never arrived is found in Zoom's past instances 30 minutes after its scheduled end.
  - A day with no Zoom record turns to **Requires review** 3 hours after its scheduled end: cancel it, or retry.
  - A sync interrupted by a crash is retried after 5 minutes.
- **Rate limits:** calls are sequential, there are at most 10 syncs per pass, 429/5xx are retried with backoff, and a 401 refreshes the token once.
- **Data kept:**
  - Raw webhook events are kept for 30 days (TTL index).
  - Connections (`attendance_intervals`) and records are kept for the attendance history.
  - Emails of unidentified participants are shown masked.
- **Collections:**
  - `attendance_series`, `attendance_registrations`, `attendance_sessions`.
  - `attendance_instances` (Zoom meeting UUID → session).
  - `attendance_intervals`, `attendance_records`, `attendance_resolutions`.
  - `zoom_webhook_events`.
  - `standup_invites` (the calendar event each team member was last sent).
  - Audit entries go to `staff_audit` (Audit log → Attendance).
- **Logs:**
  - `journalctl -u olentra-realtime`.
  - Look for "Zoom webhook rejected", "Attendance sync failed" and "Zoom event processing failed".
  - Tokens and join links are never logged.

## Local development

Zoom stays off locally unless the `ZOOM_*` variables are set. The local `.env` points at the production database, so don't enable Zoom locally against it. Tests use an in-memory database and a fake Zoom:

```bash
cd backend/realtime-server && bun test tests/unit/zoom-attendance.test.ts tests/unit/zoom-attendance-records.test.ts
```

## Edge cases

| Case | Handling |
| --- | --- |
| Personal Gmail account | The intern registers with their application email, or an admin-approved Zoom email. The match is by registrant ID. |
| Zoom email differs from the portal email | Admin sets it per intern with a reason (audited). The intern is re-registered. |
| Display name changed, or two interns with the same name | Names are never used to match automatically. |
| Disconnects and rejoins, or several devices | The union of connections is used. No double counting. |
| Joined before the start | Only the window counts. Not late. |
| Joined late, or left early | Late after the grace period. Partial below the minimum. Early-leave time is recorded. |
| Only in the waiting room | Not counted. |
| Unrecognised account, or external guest | Listed as not identified. An admin assigns them or marks them as not an intern. |
| Personal link forwarded | Two names on one link at the same time are flagged on the record. |
| No email, or no registrant ID in Zoom's data | Falls back to a known Zoom account ID, then the email, then an admin. Otherwise unresolved. |
| Leave event missing | Zoom's final list supplies it. A connection with no leave time is never given an invented end. |
| Out-of-order or duplicate events | Ordered by Zoom's timestamps. Duplicates are dropped by a key. |
| Backend restart during the meeting | Events are already stored. Jobs resume from MongoDB. |
| Expired token, rate limits | Refresh on 401. Backoff on 429/5xx. |
| Zoom report delayed | Retries for 3 hours, then admin review. Never marked absent. |
| Host cancels the occurrence | The day is cancelled (from Zoom, or by an admin with a reason). It doesn't count. |
| Host starts the meeting twice | Both instances belong to the same day's session. One result. |
| Meeting runs over | Only the scheduled length counts towards %. Total online time is still shown. |
| Intern joins or leaves the programme after a meeting | The expected snapshot is fixed when the meeting starts. |
| Finalized record changed later | Corrections are audited and never overwritten by a sync. |
| Intern opens someone else's data | Interns only ever get their own records and link (enforced on the server). |

## Known limitations and next steps

- Automatic decisions depend on the live identity test (above). Zoom's documentation doesn't promise a registrant ID on every join.
- "Starting" on the intern card only means the start time has come. The meeting may not have started yet.
- Creating meetings from the portal (`ZOOM_HOST_USER_ID`) and an "early departure" rule beyond the minimum % are not built.
- Reports cover interns only. Staff aren't tracked.
