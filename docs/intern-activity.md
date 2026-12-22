# Intern portal activity

Staff can see who is in the intern portal right now, what they are doing there, and how the
portal was used over time: **Internship dashboard → Live activity** (`/intern/dashboard/activity`),
plus a **Portal activity** panel on each intern's applicant page (Activity tab).

## What is recorded

Only use of the intern portal (`/intern/portal/…`), and only after the intern has acknowledged the
activity notice:

| Recorded | Not recorded |
| --- | --- |
| Sign-ins (password or email link) and sign-outs | Keystrokes, mouse movements, scrolling detail |
| When they are in the portal: online, idle, offline | Screenshots, camera, microphone |
| Which portal page they are on, and since when | Message text, form contents |
| Portal actions: task started, work submitted, onboarding steps, offer decisions, handbook, check-ins, feedback, success story, “sent a message”, profile, learning resources, stand-up link, password change, GitHub connection | Device, browser, IP address |
| Time in the portal per IST day (active and idle) | Anything outside the portal |

**States.** *Online*: a portal tab is open and used in the last 5 minutes. *Idle*: no mouse,
keyboard, scroll or touch for 5 minutes, or the tab is hidden (a tab that stops reporting for
2½ minutes also counts as idle). *Offline*: 90 seconds after the last portal tab closed or lost its
connection, so a page reload doesn't end the session.

**Opened pages.** A page counts as opened when a tab moves to it or the intern switches to a tab
showing it. The once-a-minute reports of open tabs, and tabs closing or reconnecting, never count.
(Before 22 December 2026 two background tabs logged a page every minute, so older page counts are
too high.)

## Interns are told

On their next visit, every intern sees a notice over the portal explaining the above (what, why,
who sees it, how long). They must acknowledge it to continue. **Nothing about them is stored before
they acknowledge**; until then they only count as “connected” on the live page, without their page.
Their Profile page has **Activity & privacy**: the notice again and their own last 14 days.

## Who can see it

- Admins always.
- Any staff role with the permission **“View and export intern portal activity”** (`activity.read`,
  which needs `interns.read`). Grant it in Staff & Roles. Built-in roles don't have it.
- Mentors with the permission see only the interns they mentor.
- Test accounts appear only in Test mode, and real interns never appear there.

Every time staff open the page, open an intern's timeline or export, a row is written to the staff
audit log (Staff & Roles → Activity → “Intern activity access”). Reopening the same view within ten
minutes doesn't add another row.

## How long it is kept

90 days by default. Admins change it in **Settings → Intern activity** (7–365 days; each change is
audited). A job deletes older activity every hour; shortening the period deletes the older records
for good. Erasing an applicant (or deleting a test account) also erases their activity.

## How it works

- Portal tabs send `{ "type": "presence", "state": "active" | "idle", "path": "/intern/portal/…" }`
  over the existing `/ws/intern` WebSocket when something changes and once a minute. Only sockets
  signed in as interns are counted. (`apps/web/src/lib/intern/activity.mjs`,
  `apps/web/src/components/intern/portal/usePortalPresence.js`)
- The realtime server keeps live presence in memory (one process owns its sockets, like visitor
  presence) and saves events, sessions and per-day totals to MongoDB:
  `intern_activity_events`, `intern_activity_sessions`, `intern_activity_days`,
  `intern_activity_notices`. (`backend/realtime-server/src/modules/activity/`)
- Staff pages subscribe with `activity.subscribe` and receive `intern.presence` and
  `intern.activity` pushes for the interns they may see; nothing is sent to other sockets. Rows carry
  each person's batch and schedule: the page's filters narrow its lists, the counts cover everyone.
- Allow-listed portal actions are logged after they succeed; anything else is ignored.
- A server restart doesn't split sessions: an open session seen in the last 2 minutes continues,
  with its start time, state and page, and nothing is logged again.
  Sessions left open by a stopped server are closed at the moment they were last seen.
- Background jobs (`activity-retention` hourly, `activity-sessions` every 2 minutes) run only on
  the production server.
