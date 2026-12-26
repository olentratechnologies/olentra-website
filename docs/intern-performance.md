# The Performance page in the intern portal

`/intern/portal/performance` shows an intern, in this order: the date they would be
suspended if nothing changes and every step before it, what they can do today to
move it, and all their numbers. It is read only, shows only their own data, and
never compares them with anyone else.

It opens with the internship (status Active, Paused or Completed); applicants don't
see the menu item. Admins see the same page through *View as candidate*.

Code: `backend/realtime-server/src/modules/warnings/forecast.ts` (the dates),
`backend/realtime-server/src/modules/performance/` (the numbers and the one read,
`performance.mine`), `apps/web/src/lib/intern/performance-model.mjs` (every word and
state) and `apps/web/src/components/intern/portal/performance/` (the page, and the
card and strip on the portal home).

## The dates

`forecastStanding` asks the daily check's own rule engine (`evaluateIntern` in
`warnings/policy.ts`) what it would do on each coming check day, and carries every
answer forward as a real warning would. There is no second set of rules, so the
page and the check can't disagree: `tests/unit/standing-forecast.test.ts` runs the
real daily check day by day on 400 generated interns and compares every date.

- **"If nothing changes"** means no work at all from now on. Any work moves the
  dates, and the page updates straight away.
- **Missed stand-ups** are counted, never predicted. A missed one can bring the
  date forward, and staff can always warn or suspend by hand. The page says both.
- **What moves these dates** runs the same forecast after one action on a copy of
  the facts, so it also says when an action isn't enough on its own.
- It looks 40 check days ahead, and stops at the internship's last day.

| Situation | What the page says |
| --- | --- |
| Warnings Off or Preview | Nothing about standing (Preview is for staff only). The numbers still show |
| Just warned, or on leave | "Nothing counts before *date*" |
| *Pause automatically* off | The last step reads "The team decides", with no suspension date |
| Suspended | Why, since when, and Contact support |
| Completed | A final summary |

Interns read **suspended** where staff read **paused**. The stored status is
`Paused` for both.

## The day before

The same forecast sends the "Act today to avoid …" email and notification at 16:00
IST on the working day before a step ([intern-warnings.md](intern-warnings.md)). On
the page itself the date turns amber, and the portal home shows a strip.

The portal assistant answers "When would I be suspended?" with the same dates
(`get_my_performance`).

## The score

0 to 100, from four parts. It never leads to a warning or a suspension, and the
page says so. The weights are `SCORE_WEIGHTS` in `performance/metrics.ts`.

| Part | Weight | Measured by |
| --- | --- | --- |
| Work handed in on time | 40 | Work due so far. The first version counts: on time is full credit, late is half, missing is none |
| Approved first time | 25 | Work with a first review: how much was approved without changes. A version the intern replaced themselves doesn't count against them |
| Stand-ups attended | 20 | The Attendance page's own percentage |
| Steady work | 15 | Working days with recorded work, and weekly check-ins sent |

- A part with fewer than 3 results is left out and the others share its weight.
  With fewer than two parts there is no score yet.
- Days on approved leave or suspended never count, and neither does a daily update
  from before warnings were switched on.
- Time spent in the portal is not part of it. That stays in *My Profile → Activity
  & privacy*.

## What stays with staff

An intern never sees that a suspension was only *recommended* to staff, the note on
their leave, who issued a warning (only "Olentra internship team"), or attendance
that isn't final yet.

## Trying it without real data

`scripts/dev/mock-intern-backend.mjs` shows the page for a made-up intern, using the
real rules and numbers:
`/__mock?candidate=active&performance=good|act|first|second|final|suspended|leave|idle|team|off|new|long`,
and `candidate=completed` for the final summary.
