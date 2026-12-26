# Intern work standards: warnings and pauses

Interns are expected to keep their work moving every working day. When an intern's
work stalls, the portal warns them three times, then formally pauses the
internship. Staff see everyone's standing on **Dashboard → Interns** and set the
policy in **Settings → Warnings**. Interns see the coming dates, and what moves
them, on their own **Performance** page ([intern-performance.md](intern-performance.md)).

Interns read "suspended" wherever staff read "paused". It is the same status
(`Paused`).

Code: `backend/realtime-server/src/modules/warnings/` (`policy.ts` is the pure
rule engine, `warnings.service.ts` the commands and the daily check). Portal:
`components/intern/portal/WorkStandards.jsx`. Dashboard:
`components/intern/dashboard/WorkStandards.jsx`.

## The ladder

| Step | When | What the intern gets | What staff get |
| --- | --- | --- | --- |
| First warning | 1st lapse | Email "First warning", a red/amber banner across every portal page, a notification | Notification; daily summary email (admins, and the intern's mentor) |
| Second warning | A lapse after the recovery time | Email "Second warning", banner | Same |
| Final warning | A third lapse | Email "Final warning: your internship will be suspended", banner | Same |
| Paused | A lapse after the final warning | Email "Your internship has been suspended", a "Your internship is suspended · Contact support" banner | Same |

- **Recovery time.** After each warning, nothing new counts for the same number
  of working days (2 by default). An intern who ignores everything is warned on
  day 2, 4 and 6 and paused on day 8.
- **The day before.** From 16:00 IST on a working day, an intern whom the next
  check would warn or suspend gets one email ("Act today to avoid …") and a portal
  notification: what to do today, and what the check finds if nothing changes. It
  is worked out again just before the email goes and dropped if they have acted.
  Nobody on leave, no test accounts, and nothing in Preview. Switch: Settings →
  Warnings → *Email interns the working day before* (on by default).
- **"Pause automatically" off.** The lapse after a final warning flags the
  intern as *Decide: pause?* for staff instead, and nothing is sent until
  someone pauses the internship.
- **Acknowledging.** The banner stays until the intern presses *I understand*. They
  can add a reply (for example "I was ill on Monday"), which reaches staff as a
  notification and shows in the intern's history.
- **Withdrawing.** Staff can withdraw a warning with a reason. It stops
  counting, its pending email is dropped, and the intern is told.

## What counts as a lapse

Checked every working day at 10:00 IST. Each rule can be switched off in
Settings; "N" is *working days without work* (2 by default, 1–10).

Use 2 or more. With N = 1, an intern who worked yesterday evening is already a
lapse at 10:00 the next morning, so even daily work brings warnings.

| Rule | A lapse when |
| --- | --- |
| Task not started | A task is still *To do* N working days after it became the intern's next task: when it was assigned, or when the earlier-due task before it in the same project was handed in. It doesn't count while an earlier-due task in that project is still open |
| No work reported | The intern has open tasks, but no task started, work submitted, daily update or weekly check-in for N working days |
| Task overdue | An open task is past its due date plus the grace days (1 by default) |
| Requested changes not made | Changes were requested and nothing was resubmitted for N working days |
| Weekly check-in missed | No check-in for last week (only for interns who interned that whole week) |
| Stand-up meetings missed | Marked *Absent* from N required Zoom stand-ups (2 by default) since the last warning. Only final Absent marks count (automatic decisions on, or an admin's correction) |

All lapses found on one day go into **one** warning that lists them.
Working days are Monday to Friday unless *Count weekends* is on.

**What never counts:** lapses before warnings were switched on, days of
approved leave, days before the internship's start date, and interns who have no
open tasks (they are listed for staff as *No open tasks* instead: give them work).

## The daily update

Once warnings are **On**, active interns see *Today's work update* on their
portal dashboard: what they did today, optionally the task, a link and hours.
One per day (IST), editable until midnight. Posting one counts as work, so an
intern on a long task is never warned while they report progress. Staff see the
last 21 updates in the intern's *Warnings & standing*.

## A paused internship

- The intern record's status becomes **Paused**. Tasks can't be started or
  submitted, and daily updates and check-ins are refused.
- GitHub repository access is removed by the next sync (within two minutes) and
  comes back when the internship resumes (they accept a new invite).
- Slack, Quidlo, Zoom registration and the handbook treat a paused intern as
  still interning, so they can still reach the team.
- A paused intern can't be completed or receive a certificate until resumed. It
  can be marked Dropped.
- **Resume** (Interns → *Resume or review standing*) needs a note. Staff choose
  whether to clear the earlier warnings; if not, the next lapse pauses again.
- Pausing and resuming only go through *Warnings & standing*, so the reason is
  recorded and the intern is told; the general status menu refuses them.

## For staff

- **Interns page.** The *Work standards* strip shows the mode, the next and last
  check, counts per level, who has lapsed now (and what the next check will do
  to them), and active interns with no open tasks. The *Standing* column and
  each row's menu open *Warnings & standing*: what the next check would do, the
  full history (with acknowledgements and replies), daily updates, and the
  actions *Warn* (manual warning, counts towards the three), *Pause*, *Resume*,
  *Record leave* (nothing counts up to that date) and *Issue now*.
- **Permissions.** Anyone with *View basic intern information* sees standings and
  daily updates (mentors only for their interns). *Warn interns, record leave,
  and pause or resume internships* (`warnings.manage`) is needed to act; admins
  always have it. Only admins change the policy.
- **Audit.** Every warning, withdrawal, pause, resume, leave and policy change is
  in *Staff & Roles → Activity* (filter *Warnings & pauses*).
- **Emails.** The six emails are editable in Settings → Templates (*Act today to
  avoid a warning*, *First warning*, *Second warning*, *Final warning*, *Internship paused*, *Internship
  resumed*). The reasons and next step are added below the text automatically.
- **Test accounts** are left out of the daily check. To try the flow, use Test
  mode, open a test account's *Warnings & standing* and use *Warn* or *Issue now*.

## Rolling it out

1. Deploy. Warnings start **Off**: nothing is checked, sent or shown to interns.
2. Settings → Warnings → **Preview** for a few working days. The Interns page
   shows who *would* be warned and why. Fix false positives (assign tasks,
   record leave, adjust the rules).
3. Tell interns: publish a handbook update (as an important update, so everyone
   acknowledges it) explaining the daily update, the rules and the ladder.
4. Try it on a test account (Test mode → *Warn* / *Issue now*) and check the
   email.
5. Switch **On**. Lapses count from that moment, so the first warnings can go out
   on the second working day after.

## Suggested next areas (not built)

- **Staff accountability.** Remind mentors when a submission waits for review
  more than 2 working days, so interns aren't blocked (and warned) by staff.
- **Company holidays.** A holiday list that the working-day count skips, instead
  of recording leave for everyone.
- **Onboarding and handbook.** Escalate offers accepted but onboarding not
  submitted after N days (today there are reminders only), and count an
  unacknowledged handbook as a lapse.
- **Quidlo timesheets.** Hours logged in Quidlo as another work signal.
- **GitHub commits** as a work signal. This reads more about interns than today
  (commit activity), so it should be added to the portal activity notice first.
- **Formal appeals.** Interns already reply on acknowledgement; a decision step
  (upheld / withdrawn) with its own email would complete it.
