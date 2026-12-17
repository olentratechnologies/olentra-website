# Test accounts and Test mode

Test accounts are pretend applicants and interns. Admins use them to try the whole internship journey exactly as a real intern experiences it, without touching real interns or real reporting.

## What counts as a test account
- Any application made with the dashboard's test application form. These are stored with `applications.test = true`.
- Everything that belongs to that application belongs to the test account too: offer, portal account, onboarding, assignment, tasks, team place, attendance and certificate.

## Test mode (dashboard top bar, admins only)
- **Off (normal):** test accounts are hidden from every list, count, chart and bulk action. That covers:
  - Applications, offers, onboarding and handbook tracking.
  - Interns, projects, teams, Quidlo, attendance and certificates.
  - Analytics, the dashboard home, the weekly digest and review reminders.
  - The **public careers page**.
- **On:** every page shows and acts on **test accounts only**, bulk actions included, and an amber banner says so. Nothing done in Test mode reaches a real intern:
  - Bulk actions only ever touch IDs of the current kind.
  - Projects and teams can't mix the two kinds.
  - An announcement goes to test interns only.
- **Per tab:** Test mode is remembered for the current browser tab only. Other staff and other tabs are unaffected.
- **Admins only:** non-admin staff (mentors, reviewers) never see test accounts.
- **Single records still open:** a test applicant's own page opens in either mode when you go to it directly. Only lists and group actions are scoped.

## Test Accounts page (`/intern/dashboard/test-accounts`)
- It has Full-time and Part-time tabs. Each test account shows its stage (Applied → … → Joined → Completed) and progress: portal account, handbook, attendance and certificate.
- **Add test account** opens the real application form (resume, LinkedIn, Full-time/Part-time).
  - Use an inbox you can read, with +aliases (e.g. `you+test1@gmail.com`).
  - Test accounts get **the same emails** as real applicants and interns.
- **Open portal** works from the Selected stage, the same point at which real interns get their portal.
  - It creates a one-time sign-in link valid for 15 minutes.
  - It signs in **only the tab it opens in** (the link carries `tab=own`). You stay signed in as admin in every other tab, even if the link opens in the same tab.
  - That tab stays the test account through reloads. Signing out there, or closing it, ends only the test sign-in; after signing out, a reload shows your admin sign-in again.
  - A link you open in another new tab from the test portal uses your admin sign-in, so stay in the one tab.
  - **Copy link** is for a private window or a phone.
  - Each opening is audited.
- **Delete** removes everything about the test account, even while it's an active intern:
  - application, portal account and sign-in data;
  - offer, onboarding, handbook progress;
  - tasks, submissions, team places, attendance rows and its **Zoom registration**;
  - its **Quidlo** invite, if any, and its certificate.
  - GitHub repository access is removed by the usual GitHub sync.
  - You type the account's email to confirm; the deletion is audited, and the email can be used again.

## Test teams and standups
- In Test mode, **Build teams** and the Standup tab work as usual, for test accounts only. The standup is a real Zoom meeting on the company's standup account, and its calendar invites are real emails.
- When you're done, archive the test team before deleting its test accounts. That cancels the calendar events and deletes the Zoom meeting.

## Certificates
- A test account's certificate is marked as a test.
- The public certificate check shows **"This is a test certificate"** and **not valid**. It never verifies as real.

## Attendance
- A meeting added on the Attendance page **in Test mode** is a **test meeting**. Only test accounts are registered for it and expected at it.
- Real meetings never include test accounts.
- Use a **separate Zoom meeting** for it: one Zoom meeting can belong to only one attendance meeting.
  - Create it in Zoom as a recurring meeting with registration set to "register once and choose dates" **from the start**. Changing the registration mode later makes Zoom delete every registration.

## Testing end to end
1. Turn on Test mode. On Test Accounts, add a Full-time and a Part-time test account.
2. Applications: shortlist, schedule an interview, select, then send the offer.
3. Test Accounts → **Open portal**. As the intern, accept the offer, fill in onboarding and sign the handbook.
4. Back as admin, in Test mode:
   - approve onboarding;
   - review the assignment;
   - add the test intern to a project and team, and assign tasks;
   - register them for the test meeting and join it.
5. Approve the required tasks, mark the internship Completed, and generate the certificate. Check that it shows as a test certificate.
6. Test Accounts → **Delete**.
