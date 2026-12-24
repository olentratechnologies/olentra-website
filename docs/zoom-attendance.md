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
5. **Records.** One record per intern per session. Admins change or excuse a result with **Correct / Excuse** at the end of the intern's row. Corrections need a reason, go to the audit log, and are never overwritten by a later sync.

### Identity

Personal Zoom accounts don't reliably expose emails or account IDs, so a participant is matched in this order. A display name is never enough.

1. **Registrant ID**, from the intern's personal link.
2. A **Zoom account ID** already proven to be theirs. It is learned from a registrant-ID match, or from an admin's decision.
3. An exact match with the **email they registered with**. An admin can set a different Zoom email per intern, with a reason.
4. An **admin's decision** for that meeting: this participant is intern X, or not an intern.

5. **Staff**: the mentor's own link, or an email that is a staff account's or the team standup's host. They are set aside as staff, so the host never counts as an unidentified person.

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

Team standups turn it on themselves (see below). For a batch meeting, turn it on (a reason is required, and the change is audited) only after a test meeting proves that interns are matched by registrant ID. See the go-live checklist below.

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

### Team standups

A team can have its own standup, separate from the batch's meeting. Each team has at most one. The portal runs it: nobody creates a Zoom meeting, shares an ID or hosts.

**Once, before the first one:** an admin chooses the **Zoom account that hosts standups** in **Attendance → Team standups**. It must be a licensed user in the company's Zoom account, and the Zoom app needs the three extra scopes under Setup. Keep the account for the portal: it can't see meetings scheduled there by hand, and one at the same time could stop a standup from opening.

**Setting them up**

- **A whole batch:** **Teams → Build teams**, then *Next: mentors and standups*. One screen sets each team's mentor, project and standup. Interns working alone each get a team of one, so they have a mentor and a standup too. Everything is saved together, or nothing is.
- **Teams that already exist:** **Attendance → Team standups → Set up all**.
- **One team:** its **Standup** tab, by its mentor or an admin.

In each case you pick days, length and a time. The portal offers times that are free and refuses ones that aren't.

**When it starts.** A standup is planned first (`standup_plans`). It's created in Zoom within a minute or two of the team having members, a mentor and a project. An intern alone can have a project of their own instead of one given to their team of one. If Zoom refuses, the reason shows on the team and the portal keeps trying.

**What the portal makes:** a weekly Zoom meeting on those days, ending with the team's last internship date. It has no host and no waiting room. Each member and the mentor gets their own link, and the portal is the only place to get it: **Join** works from 5 minutes before (interns on their Attendance page, the mentor in the Standup tab), and Zoom doesn't email the link. Zoom allows about 50 dates per meeting, so a longer internship is extended automatically when 10 dates are left (everyone then gets a new link).

**Rules**

- Up to 30 minutes, at least 3 days a week (2 for a team of one), between 08:00 and 21:00 IST.
- One Zoom account runs one meeting at a time, so standups on it are at least 15 minutes apart: 26 fifteen-minute standups fit in a day, and more on alternate days. Paused standups keep their time; an archived team's doesn't, and nor does a batch meeting whose Meetings switch is off.
- Zoom itself lets people into these rooms at any hour (it ignores the "5 minutes before" setting), and while one is open every other team sees "The host has another meeting in progress". That's why links are only given out in time. A room still open 10 minutes after its end is closed, and so is one opened early with a kept link once another meeting needs the account.
- A mentor can only open the standup of a team they're the mentor of. A new mentor gets a new link and the old one stops working.
- Who attends is always the team's current members. Someone who joins is registered within the hour (or when they click Join). Someone who leaves stops seeing it at once, and their Zoom link is removed within the hour.
- **Change days or time** updates Zoom, links and calendars. Planned days move to the new time. There is one standup a day: if today's has already started, ended or been cancelled, the new time starts on the next standup day, and the form says so.
- Pausing works like the Meetings switch above. Archiving a team deletes its Zoom meeting once the last attendance is in; restoring the team makes a new one at the same time.

**With nobody hosting,** attendance is judged a little differently, so dropping in isn't enough to be Present:

- Only time from the scheduled start counts. The team has the 5-minute grace period to gather; then the clock runs.
- Present also needs at least a third of the length, and 5 minutes or more.
- Nothing is final before the scheduled end, because someone can join early, leave and so end the meeting before the team arrives.
- Nobody in the room can mute others, remove people or record. A mentor who needs that uses their own Zoom meeting.

**A mentor's own Zoom meeting.** A mentor with a Zoom licence can choose **Use your own Zoom meeting** and enter the ID of a recurring meeting they host (or are an alternative host of, with the same email as their staff account). The days, time and length then come from Zoom: the portal picks up changes every hour, or at once with **Update from Zoom**. Connecting it turns on registration, which removes anyone already registered in it. They start it in Zoom as usual. Admins can connect a meeting anyone hosts, and go outside the limits above.

**Calendar.** Each member, and the mentor of a standup the portal runs, is emailed a repeating calendar invite within about a minute. It ends on the last Zoom date or their internship's end date, whichever is first.

- A new time updates the same event. Pausing, archiving the team or leaving it cancels the event; resuming or joining another team sends a new one.
- An intern is in one team at a time, so a team standup and an individual one (a team of one) are separate events, and nobody has both.
- The event links to the portal (the Attendance page, or the Standup tab for a mentor), not to the personal Zoom link. Whether it appears by itself or after choosing Yes depends on the person's calendar settings.
- Invites show in the Email log as *Standup calendar invite*. What each person was last sent is in `standup_invites`.
- Pause a test standup before deleting its test accounts, so their events are cancelled first.

**Attendance.** The same policy as the defaults (late after 5 minutes, present at 80%, required). Mentors see each day's results but can't correct them. **Automatic decisions turn on by themselves** after the first standup where everyone was identified and each intern joined with their own link; that day's results are released too. Until then the mentor sees the calculated results, interns see Pending, and absences don't count towards warnings. If something is in the way, the standup says what; matching the person is enough. Once an admin turns automatic decisions on or off, that choice stays.

**Admins** see every team in **Attendance → Team standups**, including teams without one. *Attendance* opens the same corrections, reports and registrations as a batch meeting.

**Not being expected twice.** A batch meeting leaves out interns whose team has its own standup, unless an admin unticks that in **Edit**. While a team's standup is on, its members aren't expected at that batch meeting. It applies from the next meeting. People already registered keep the batch meeting in their own calendar.

## Setup

### 1. Zoom app (Zoom App Marketplace, as the account owner or an admin)

1. **Develop → Build App → Server-to-Server OAuth.** Name it "Olentra Attendance".
2. **Scopes** (nothing broader):
   - `meeting:read:meeting:admin`
   - `meeting:update:meeting:admin` (turn registration on; change a team standup's days or time)
   - `meeting:write:meeting:admin` (create team standups)
   - `meeting:delete:meeting:admin` (delete an archived team's standup)
   - `meeting:update:status:admin` (close a standup room that's in another team's way)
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

`ZOOM_HOST_USER_ID` from the original brief isn't needed: the account that hosts team standups is chosen on the Attendance page.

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
  - `zoom-attendance`, every minute: creates and deletes team standups in Zoom, applies events, closes rooms in another team's way, creates sessions, recovers missed meetings, runs due syncs, sends calendar invites.
  - `zoom-registrations`, hourly. It also extends team standups and reads mentors' own meetings again.
- **Recovery:**
  - A meeting whose end event never arrived is found in Zoom's past instances 30 minutes after its scheduled end.
  - A day with no Zoom record turns to **Requires review** 3 hours after its scheduled end: cancel it, or retry.
  - A sync interrupted by a crash is retried after 5 minutes.
- **Rate limits:** Zoom lets one account create or change about 100 meetings a day. The portal sets up 5 standups a minute and retries what Zoom refuses, so a very large batch can take until the next day. Calls are sequential, there are at most 10 syncs per pass, 429/5xx are retried with backoff, and a 401 refreshes the token once.
- **Data kept:**
  - Raw webhook events are kept for 30 days (TTL index).
  - Connections (`attendance_intervals`) and records are kept for the attendance history.
  - Emails of unidentified participants are shown masked.
- **Collections:**
  - `attendance_series`, `attendance_registrations`, `attendance_sessions`.
  - `attendance_instances` (Zoom meeting UUID → session).
  - `attendance_intervals`, `attendance_records`, `attendance_resolutions`.
  - `zoom_webhook_events`.
  - `standup_plans` (each team's chosen days and time, and whether Zoom has them yet).
  - `standup_invites` (the calendar event each team member was last sent).
  - Audit entries go to `staff_audit` (Audit log → Attendance).
- **Logs:**
  - `journalctl -u olentra-realtime`.
  - Look for "Zoom webhook rejected", "Attendance sync failed" and "Zoom event processing failed".
  - Tokens and join links are never logged.

## Local development

Zoom stays off locally unless the `ZOOM_*` variables are set. The local `.env` points at the production database, so don't enable Zoom locally against it. Tests use an in-memory database and a fake Zoom:

```bash
cd backend/realtime-server && bun test tests/unit/zoom-attendance.test.ts tests/unit/zoom-attendance-records.test.ts tests/unit/team-standups.test.ts tests/unit/portal-standups.test.ts tests/unit/standup-scheduler.test.ts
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
- Creating batch meetings from the portal (team standups are) and an "early departure" rule beyond the minimum % are not built.
- Reports cover interns only. Staff aren't tracked.
