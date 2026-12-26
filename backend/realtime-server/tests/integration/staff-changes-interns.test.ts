import { afterAll, beforeAll, expect, test } from "bun:test";
import { createStaffChanges } from "../../src/modules/staff-access/changes";
import { INTERN_LOOKUPS } from "../../src/modules/staff-access/lookups/interns";
import { INTERN_CHANGES } from "../../src/modules/staff-access/writes/interns";
import { changed, checkLookups, checkSamples, createWorld, type Sample, type World } from "./staff-changes/world";

/** The changes to interns, projects, tasks, teams, warnings and check-ins that the staff assistant can prepare, each run for real on the practice portal. */
let w: World;
const people: Record<string, Awaited<ReturnType<World["intern"]>>> = {};
const id = (name: string) => people[name]!.application;
const find = (collection: string, _id: string) => w.c(collection).findOne({ _id } as any) as Promise<any>;
const internRow = (name: string) => find("interns", people[name]!.intern);
const project = (key = "project") => find("projects", w.bag[key]);
const team = (key = "team") => find("teams", w.bag[key]);
const link = async (key: string) => (await project()).links.find((row: any) => row.id === w.bag[key]);
const told = (name: string, title: string) => w.c("notifications").countDocuments({ applicationId: id(name), title } as any);
/** The email worker is off here, so an email that would be on its way is marked as sent. */
const delivered = () => w.c("outbox").updateMany({ status: "pending" } as any, { $set: { status: "sent" } });
const DUE = "2099-05-01", REPO = "https://github.com/example-org/billing-api";

async function handIn(name: string, taskId: string) {
  const actor = (await w.domain.account(`ACC-${id(name)}`))!, task = await find("tasks", taskId);
  if (task.kind !== "project") await w.domain.execute("task.start", { taskId }, actor, `start-${taskId}`);
  await w.domain.execute("submission.create", { taskId, url: `https://example.com/work/${name.split(" ")[0]!.toLowerCase()}`, notes: "Done." }, actor, `submit-${taskId}`);
  return taskId;
}
const taskFor = async (name: string, title: string) => (await w.c("tasks").findOne({ applicationId: id(name), title } as any) as any)._id as string;

/** The same engine, open to every staff member. */
const createStaffChangesFor = (world: World) => createStaffChanges({ account: world.domain.account, execute: world.domain.execute, collection: world.c, settings: async () => ({ mode: "on", who: "all", changes: "on", dailyChanges: 1000 }) as any });

beforeAll(async () => {
  w = await createWorld("interns");
  await w.c("accounts").insertMany([{ _id: "ACC-mentor1", role: "company", staffRole: "mentor", name: "Mira Mentor", email: "mira.mentor@example.com", sessionVersion: 1 }, { _id: "ACC-mentor2", role: "company", staffRole: "mentor", name: "Manu Mentor", email: "manu.mentor@example.com", sessionVersion: 1 }] as any);
  for (const name of ["Tess Trial", "Tim Trial"]) people[name] = await w.intern(name, { application: { test: true } });
  for (const name of ["Meera Nair", "Dev Rao", "Kabir Shah", "Lina Paul", "Omar Khan", "Jaya Iyer", "Zoya Ali", "Ravi Das"]) people[name] = await w.intern(name);
  await w.c("applications").insertOne({ _id: "OL-batch2", name: "Zed Two", email: "zed.two@example.com", status: "Applied", batch: "Batch 2", version: 1 } as any);
  await w.c("checkins").insertOne({ _id: "CHK-1", applicationId: id("Meera Nair"), week: "2026-W51", done: "Built the login page.", blockers: "Waiting for keys.", mood: 4, submittedOn: "2026-12-18T06:00:00.000Z" } as any);
  await w.c("feedback").insertOne({ _id: "FB-1", applicationId: id("Ravi Das"), programRating: 5, mentorRating: 4, recommend: true, comment: "Learned a lot.", submittedOn: "2026-12-18T06:00:00.000Z" } as any);
}, 60_000);
afterAll(() => w?.close(), 60_000);

const setBag = (key: string, pattern: RegExp) => (_w: World, outcome: string) => { w.bag[key] = outcome.match(pattern)![1]; };
const samples: Sample[] = [
  // ---- Projects ----
  {
    action: "create_project", emails: 2, card: ["Meera Nair, Dev Rao", "2 \\\"new project\\\" emails", "https://example.com/brief", "The whole project once"],
    input: () => ({ name: "Billing API", description: "A small billing service.", role_id: "software-engineer", due_on: DUE, application_ids: [id("Meera Nair"), id("Dev Rao")], plan: "# Plan\nBuild it.", links: [{ kind: "docs", label: "Brief", url: "https://example.com/brief" }] }),
    after: async (_w, outcome) => { setBag("project", /project_id is (\S+)\./)(w, outcome); expect(await project()).toMatchObject({ name: "Billing API", batch: "Batch 1", handIn: "project", dueOn: DUE }); expect(await told("Dev Rao", "You joined a project")).toBe(1); },
  },
  { action: "create_project", test: true, emails: 1, input: () => ({ name: "Trial project", description: "For testing.", role_id: "software-engineer", due_on: DUE, application_ids: [id("Tess Trial")] }), after: async (_w, outcome) => { setBag("testProject", /project_id is (\S+)\./)(w, outcome); expect((await project("testProject")).test).toBe(true); } },
  { action: "create_project", input: () => ({ name: "Spare project", description: "Nobody yet.", role_id: "software-engineer", due_on: DUE, hand_in: "tasks" }), card: ["Nobody yet"], after: setBag("spare", /project_id is (\S+)\./) },
  { action: "update_project", input: () => ({ project_id: w.bag.project, name: "Billing service", due_on: "2099-06-01", progress: 20, status: "In review" }), card: ["Billing API → Billing service", "1 May 2099 → 1 Jun 2099", "2 portal notifications"], after: async () => expect(await project()).toMatchObject({ name: "Billing service", dueOn: "2099-06-01", progress: 20, status: "In review" }) },
  { action: "add_people_to_project", emails: 2, input: () => ({ project_id: w.bag.project, application_ids: [id("Kabir Shah"), id("Lina Paul"), id("Dev Rao")] }), card: ["Kabir Shah, Lina Paul", "Dev Rao is already on it"], after: async (_w, outcome) => { expect((await project()).team).toHaveLength(4); expect(outcome).toBe("2 interns added to Billing service."); } },
  { action: "save_project_plan", input: () => ({ project_id: w.bag.project, plan: "# Plan\nBuild it well.", visible_to_interns: false }), card: ["Build it well.", "Yes → No"], after: async () => { expect((await find("project_plans", w.bag.project)).markdown).toBe("# Plan\nBuild it well."); expect((await project()).planHidden).toBe(true); } },
  { action: "save_project_plan", input: () => ({ project_id: w.bag.project, visible_to_interns: true }), after: async () => { expect((await project()).planHidden).toBe(false); expect((await find("project_plans", w.bag.project)).markdown).toBe("# Plan\nBuild it well."); } },
  { action: "copy_projects", input: () => ({ project_ids: [w.bag.project], to_batch: "Batch 2", due_on: DUE }), card: ["Batch 2", "Nobody."], after: async (_w, outcome) => { w.bag.copy = outcome.match(/\((PRJ-[^)]+)\)/)![1]; expect(await project("copy")).toMatchObject({ team: [], batch: "Batch 2" }); } },
  { action: "copy_projects", test: true, input: () => ({ project_ids: [w.bag.testProject], to_batch: "Batch 2", due_on: DUE }), after: async (_w, outcome) => expect(outcome).toStartWith("1 project copied") },

  // ---- Links ----
  { action: "add_project_link", input: () => ({ project_id: w.bag.project, link: { kind: "repository", label: "Code", url: REPO, access_level: "Read" }, only_for: [id("Meera Nair")] }), card: [REPO, "Read", "invitation from GitHub", "Meera Nair"], after: async () => { const row = (await project()).links.at(-1); w.bag.repo = row.id; expect(row).toMatchObject({ role: "pull", members: [id("Meera Nair")] }); } },
  { action: "add_project_link", input: () => ({ project_id: w.bag.project, link: { kind: "docs", label: "Staff notes", url: "https://example.com/staff-only", note: "Not for interns", staff_only: true } }), card: ["Staff only"], after: async () => { const row = (await project()).links.at(-1); w.bag.staffLink = row.id; expect(row.visibleToInterns).toBe(false); } },
  { action: "edit_project_link", input: () => ({ project_id: w.bag.project, link_id: w.bag.repo, label: "Source code", access_level: "Write" }), card: ["Code → Source code", "Read → Write"], after: async () => expect(await link("repo")).toMatchObject({ label: "Source code", role: "push", url: REPO, members: [id("Meera Nair")] }) },
  { action: "change_link_people", input: () => ({ project_id: w.bag.project, link_id: w.bag.repo, add: [id("Dev Rao")], access_level: "Triage" }), card: ["Added (1)", "Triage"], after: async () => { const row = await link("repo"); expect(row.members).toEqual([id("Meera Nair"), id("Dev Rao")]); expect(row.overrides[id("Dev Rao")].role).toBe("triage"); } },
  { action: "set_repository_access", input: () => ({ project_id: w.bag.project, link_id: w.bag.repo, application_ids: [id("Dev Rao")], paused: true, until: "2027-06-30" }), card: ["Triage, paused, until 30 Jun 2027"], after: async () => expect((await link("repo")).overrides[id("Dev Rao")]).toMatchObject({ paused: true, until: "2027-06-30" }) },
  { action: "set_repository_access", input: () => ({ project_id: w.bag.project, link_id: w.bag.repo, application_ids: [id("Dev Rao")], reset: true }), after: async () => expect((await link("repo")).overrides?.[id("Dev Rao")]).toBeUndefined() },
  { action: "mark_repository_access", input: () => ({ project_id: w.bag.project, link_id: w.bag.repo, application_id: id("Meera Nair"), status: "granted" }), card: ["pending → granted"], after: async () => expect(await told("Meera Nair", "Repository access granted")).toBe(1) },
  { action: "set_link_audience", input: () => ({ project_id: w.bag.project, link_id: w.bag.staffLink, audience: "everyone_on_project" }), card: ["Staff only", "Everyone on the project"], after: async () => expect((await link("staffLink")).visibleToInterns).toBe(true) },
  { action: "set_link_audience", input: () => ({ project_id: w.bag.project, link_id: w.bag.staffLink, audience: "staff_only" }), after: async () => expect((await link("staffLink")).visibleToInterns).toBe(false) },

  // ---- Tasks and reviews ----
  { action: "assign_task", emails: 0, input: () => ({ project_id: w.bag.project, application_ids: [id("Kabir Shah")], title: "Read the docs", instructions: "All of them.", due_on: DUE, required: false }), card: ["gets the task in that one instead"], after: async () => { w.bag.docsTask = await taskFor("Kabir Shah", "Read the docs"); } },
  { action: "assign_task", emails: 2, input: async () => { await delivered(); return { project_id: w.bag.project, application_ids: [id("Meera Nair"), id("Dev Rao")], title: "Write the tests", instructions: "Cover the totals.", due_on: DUE, required: true, links: [{ label: "Guide", url: "https://example.com/guide" }], reminder_after_days: 0 }; }, card: ["Cover the totals.", "https://example.com/guide", "Off"], after: async () => { w.bag.task = await taskFor("Meera Nair", "Write the tests"); expect(await find("tasks", w.bag.task)).toMatchObject({ required: true, reminderAfterDays: null }); } },
  { action: "update_task", input: () => ({ task_id: w.bag.task, due_on: "2099-05-10", reminder_after_days: 3 }), card: ["1 May 2099 → 10 May 2099", "Off → After 3 days"], after: async () => { expect((await find("tasks", w.bag.task)).dueOn).toBe("2099-05-10"); expect(await told("Meera Nair", "Your task was updated")).toBe(1); } },
  { action: "update_task", input: async () => { w.bag.whole = await taskFor("Kabir Shah", "Submit project: Billing service"); return { task_id: w.bag.whole, due_on: "2099-07-01" }; }, card: ["1 Jun 2099 → 1 Jul 2099"], after: async () => expect((await find("tasks", w.bag.whole)).dueOn).toBe("2099-07-01") },
  { action: "remind_about_task", emails: 1, input: () => ({ task_id: w.bag.task }), card: ["1 reminder email", "Never"] },
  { action: "request_changes", emails: 1, input: async () => ({ task_ids: [await handIn("Meera Nair", w.bag.task)], feedback: "Add a test for refunds." }), card: ["https://example.com/work/meera", "Add a test for refunds.", "version 1"], after: async () => { expect((await find("tasks", w.bag.task)).status).toBe("Changes requested"); expect(await told("Meera Nair", "Your work was reviewed")).toBe(1); } },
  { action: "approve_work", emails: 2, input: async () => ({ task_ids: [await handIn("Dev Rao", await taskFor("Dev Rao", "Write the tests")), await handIn("Dev Rao", await taskFor("Dev Rao", "Submit project: Billing service"))] }), card: ["Approve 2 submissions", "2 review emails"], after: async (_w, outcome) => { expect(outcome).toBe("2 submissions approved."); expect((await find("tasks", await taskFor("Dev Rao", "Write the tests"))).status).toBe("Approved"); } },
  { action: "delete_task", input: () => ({ task_id: w.bag.docsTask }), card: ["No submissions"], after: async () => expect(await find("tasks", w.bag.docsTask)).toBeNull() },

  // ---- Teams ----
  { action: "create_team", input: () => ({ name: "Kites", batch: "Batch 1", application_ids: [id("Meera Nair"), id("Dev Rao")] }), card: ["You joined team Kites"], after: async (_w, outcome) => { setBag("team", /team_id is (\S+)\./)(w, outcome); expect(await told("Dev Rao", "You joined team Kites")).toBe(1); } },
  { action: "create_team", test: true, input: () => ({ name: "Trial team", batch: "Batch 1", application_ids: [id("Tess Trial")] }), after: async (_w, outcome) => { setBag("testTeam", /team_id is (\S+)\./)(w, outcome); expect((await team("testTeam")).test).toBe(true); } },
  { action: "create_teams", emails: 2, input: () => ({ batch: "Batch 1", role_id: "software-engineer", teams: [{ name: "Herons", application_ids: [id("Omar Khan"), id("Jaya Iyer")], mentor: "mira", project_id: w.bag.spare }, { name: "Zoya", application_ids: [id("Zoya Ali")], solo: true }] }), card: ["Herons: Omar Khan, Jaya Iyer. Mentor: Mira Mentor. Project: Spare project", "Zoya (on their own)", "5, in their portal"], after: async () => { const rows = await w.c("teams").find({ name: { $in: ["Herons", "Zoya"] } }).toArray() as any[]; w.bag.herons = rows.find(row => row.name === "Herons")._id; w.bag.solo = rows.find(row => row.name === "Zoya")._id; expect((await internRow("Omar Khan")).mentorName).toBe("Mira Mentor"); expect((await project("spare")).team).toHaveLength(2); } },
  { action: "rename_team", input: () => ({ team_id: w.bag.team, name: "Falcons" }), card: ["Kites → Falcons"], after: async () => expect((await team()).name).toBe("Falcons") },
  { action: "set_team_lead", input: () => ({ team_id: w.bag.team, application_id: id("Meera Nair") }), after: async () => expect((await team()).leadId).toBe(id("Meera Nair")) },
  { action: "set_team_lead", input: () => ({ team_id: w.bag.team, clear: true }), card: ["Meera Nair → None"], after: async () => expect((await team()).leadId).toBeNull() },
  { action: "set_team_mentor", input: () => ({ team_id: w.bag.team, mentor: "Manu Mentor" }), card: ["Meera Nair: None → Manu Mentor"], after: async () => expect((await internRow("Dev Rao")).mentorName).toBe("Manu Mentor") },
  { action: "assign_project_to_team", emails: 0, input: () => ({ team_id: w.bag.team, project_id: w.bag.project }), card: ["2, in their portal"], after: async () => expect((await team()).projectIds).toEqual([w.bag.project]) },
  { action: "add_people_to_team", emails: 1, input: () => ({ team_id: w.bag.team, application_ids: [id("Ravi Das")] }), card: ["Billing service", "Manu Mentor", "1 \\\"new project\\\" email"], after: async () => { expect((await team()).members).toContain(id("Ravi Das")); expect((await project()).team).toContain(id("Ravi Das")); } },
  { action: "share_links_with_team", input: () => ({ project_id: w.bag.project, team_id: w.bag.team, link_ids: [w.bag.repo], new_links: [{ kind: "design", label: "Screens", url: "https://example.com/screens" }] }), card: ["New: Screens (design): https://example.com/screens", "3 portal notifications"], after: async () => { expect((await link("repo")).teamIds).toEqual([w.bag.team]); expect(await told("Ravi Das", "New project resources")).toBe(1); } },
  { action: "edit_project_link", input: () => ({ project_id: w.bag.project, link_id: w.bag.repo, note: "Ask before merging." }), after: async () => expect(await link("repo")).toMatchObject({ note: "Ask before merging.", teamIds: [w.bag.team], members: [id("Meera Nair"), id("Dev Rao")] }) },
  { action: "unshare_links_from_team", input: () => ({ project_id: w.bag.project, team_id: w.bag.team, link_ids: [w.bag.repo] }), after: async () => { expect((await link("repo")).teamIds).toBeUndefined(); expect((await link("repo")).members).toHaveLength(2); } },
  { action: "remove_project_link", input: () => ({ project_id: w.bag.project, link_id: w.bag.repo }), card: [REPO], after: async () => expect(await link("repo")).toBeUndefined() },
  // A running standup: its calendar emails are the attendance job's, so the card has to say them.
  { action: "move_person_to_team", emails: 1, input: async () => { await w.c("attendance_series").insertOne({ _id: `ATS-${w.bag.team}`, teamId: w.bag.team, title: "Falcons standup", active: true, managed: true, days: ["mon"], startTime: "10:00", durationMinutes: 15, timezone: "Asia/Kolkata", audience: "real" } as any); return { application_id: id("Ravi Das"), to_team_id: w.bag.herons }; }, card: ["Falcons → Herons", "takes Falcons's standup off their calendar", "Spare project"], after: async () => { expect((await team("herons")).members).toContain(id("Ravi Das")); expect((await project()).team).not.toContain(id("Ravi Das")); } },
  { action: "remove_person_from_team", input: () => ({ application_id: id("Ravi Das") }), card: ["Spare project"], after: async () => expect((await team("herons")).members).not.toContain(id("Ravi Das")) },
  { action: "take_team_off_project", input: () => ({ team_id: w.bag.herons, project_id: w.bag.spare }), card: ["Omar Khan, Jaya Iyer"], after: async () => expect((await project("spare")).team).toEqual([]) },
  { action: "save_team_announcement", input: () => ({ team_id: w.bag.team, title: "Demo day", message: "Friday at 4.", pinned: true }), card: ["Friday at 4."], after: async () => { w.bag.news = (await team()).announcements[0].id; } },
  { action: "save_team_announcement", input: () => ({ team_id: w.bag.team, announcement_id: w.bag.news, message: "Friday at 5." }), after: async () => expect((await team()).announcements).toMatchObject([{ title: "Demo day", body: "Friday at 5.", pinned: true }]) },
  { action: "save_team_milestone", input: () => ({ team_id: w.bag.team, title: "First release", due_on: DUE, project_id: w.bag.project, owner_application_id: id("Dev Rao") }), card: ["Owner: Dev Rao"], after: async () => { w.bag.goal = (await team()).milestones[0].id; } },
  { action: "save_team_milestone", input: () => ({ team_id: w.bag.team, milestone_id: w.bag.goal, status: "In progress" }), after: async () => expect((await team()).milestones).toMatchObject([{ title: "First release", status: "In progress", ownerId: id("Dev Rao"), projectId: w.bag.project }]) },
  { action: "archive_team", input: () => ({ team_id: w.bag.solo }), after: async () => expect((await team("solo")).status).toBe("Archived") },
  { action: "restore_team", input: () => ({ team_id: w.bag.solo }), after: async () => expect((await team("solo")).status).toBe("Active") },
  { action: "change_team_defaults", input: () => ({ size: 4 }), after: (_w, outcome) => expect(outcome).toContain("Before: 5") },

  // ---- Interns, warnings and check-ins ----
  { action: "assign_mentor", input: () => ({ application_id: id("Kabir Shah"), mentor: "mira mentor" }), card: ["None → Mira Mentor"], after: async () => { expect((await internRow("Kabir Shah")).mentorId).toBe("ACC-mentor1"); expect(await told("Kabir Shah", "Your mentor was updated")).toBe(1); } },
  { action: "assign_mentor", input: () => ({ application_id: id("Kabir Shah"), clear: true }), after: async (_w, outcome) => { expect((await internRow("Kabir Shah")).mentorId).toBeUndefined(); expect(outcome).toContain("Before: Mira Mentor"); } },
  { action: "reply_to_checkin", input: () => ({ application_id: id("Meera Nair"), checkin_id: "CHK-1", reply: "Keys are on their way." }), card: ["Built the login page.", "Keys are on their way."], after: async () => expect((await find("checkins", "CHK-1")).reply).toBe("Keys are on their way.") },
  { action: "issue_warning", emails: 1, input: () => ({ application_id: id("Lina Paul"), message: "Two weeks without any work sent." }), card: ["First warning", "Two weeks without any work sent."], after: async (_w, outcome) => { expect(outcome).toBe("First warning sent to Lina Paul."); w.bag.warning = (await w.c("warnings").findOne({ applicationId: id("Lina Paul") } as any) as any)._id; } },
  { action: "withdraw_warning", input: () => ({ application_id: id("Lina Paul"), warning_id: w.bag.warning, reason: "Sent by mistake." }), card: ["Two weeks without any work sent.", "Sent by mistake."], after: (_w, outcome) => expect(outcome).toContain("0 active warnings") },
  { action: "change_warning_policy", input: () => ({ mode: "on", inactive_days: 3, rules: { checkins: false } }), card: ["Off → On", "2 → 3", "Weekly check-in missed", "10:00 IST"], after: async (_w, outcome) => { expect(outcome).toContain("Warnings: Off"); expect(await find("settings", "warnings")).toMatchObject({ mode: "on", inactiveDays: 3, rules: { checkins: false, overdue: true } }); } },
  {
    action: "issue_due_warning", emails: 1, card: ["Task overdue", "1 warning email"], after: async (_w, outcome) => expect(outcome).toBe("First warning sent to Lina Paul."),
    input: async () => {
      await w.c("settings").updateOne({ _id: "warnings" } as any, { $set: { enforcedSince: "2026-11-02T00:00:00.000Z" } });
      await w.c("interns").updateOne({ applicationId: id("Lina Paul") } as any, { $unset: { standing: "" } });
      await w.c("tasks").insertOne({ _id: "TASK-late", projectId: w.bag.project, applicationId: id("Lina Paul"), title: "Late task", description: "x", dueOn: "2026-11-10", required: false, links: [], status: "Todo", createdOn: "2026-11-02T00:00:00.000Z", submissionVersion: 0 } as any);
      return { application_id: id("Lina Paul") };
    },
  },
  { action: "set_intern_leave", input: () => ({ application_id: id("Lina Paul"), until: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10), reason: "University exams" }), card: ["University exams"], after: async () => expect((await internRow("Lina Paul")).standing.excusedReason).toBe("University exams") },
  { action: "end_intern_leave", input: () => ({ application_id: id("Lina Paul") }), after: async () => expect((await internRow("Lina Paul")).standing.excusedUntil).toBeUndefined() },
  { action: "pause_internship", emails: 1, input: () => ({ application_id: id("Lina Paul"), reason: "No reply for three weeks." }), card: ["No reply for three weeks."], after: async () => expect((await internRow("Lina Paul")).status).toBe("Paused") },
  { action: "resume_internship", emails: 1, input: () => ({ application_id: id("Lina Paul"), note: "Back from illness.", clear_warnings: true }), card: ["1 → 0"], after: async (_w, outcome) => { expect((await internRow("Lina Paul")).status).toBe("Active"); expect(outcome).toContain("0 active warnings"); } },
  { action: "remove_person_from_project", input: () => ({ project_id: w.bag.project, application_id: id("Lina Paul") }), card: ["Late task (Todo)"], after: async () => { expect((await project()).team).not.toContain(id("Lina Paul")); expect(await find("tasks", "TASK-late")).toBeNull(); } },
  { action: "end_internship", input: () => ({ application_id: id("Dev Rao"), outcome: "Completed" }), card: ["dev.rao@example.com", "can't be undone", "standup off their calendar"], after: async () => expect((await internRow("Dev Rao")).status).toBe("Completed") },
  { action: "end_internship", input: () => ({ application_id: id("Omar Khan"), outcome: "Dropped" }), after: async (_w, outcome) => expect(outcome).toBe("Omar Khan's internship is now dropped.") },
  { action: "reopen_internship", input: () => ({ application_id: id("Omar Khan") }), after: async () => expect((await internRow("Omar Khan")).status).toBe("Active") },
];
const LAST: Sample[] = [
  { action: "delete_team_announcement", input: () => ({ team_id: w.bag.team, announcement_id: w.bag.news }), card: ["Friday at 5."], after: async () => expect((await team()).announcements).toEqual([]) },
  { action: "delete_team_milestone", input: () => ({ team_id: w.bag.team, milestone_id: w.bag.goal }), card: ["Owner: Dev Rao"], after: async () => expect((await team()).milestones).toEqual([]) },
  { action: "delete_project", input: () => ({ project_id: w.bag.project }), card: ["Billing service", "This can't be undone."], after: async () => { expect(await project()).toBeNull(); expect(await w.c("tasks").countDocuments({ projectId: w.bag.project } as any)).toBe(0); } },
];

test("every change does what its card says, and queues the emails the card promises", async () => {
  expect(await checkSamples(w, samples)).toEqual([]);
  expect(Object.keys(INTERN_CHANGES).filter(name => !name.startsWith("download_") && ![...samples, ...LAST].some(sample => sample.action === name))).toEqual([]);
}, 90_000);

test("the further lookups show what they keep, nothing private, and change nothing", async () => {
  await w.domain.execute("project.link.save", { projectId: w.bag.project, link: { kind: "repository", label: "Second repo", url: "https://github.com/example-org/second", role: "triage" } }, w.admin, "link-for-the-lookup-1");
  const repo = (await project()).links.at(-1).id;
  await w.domain.execute("project.link.overrides", { projectId: w.bag.project, linkId: repo, applicationIds: [id("Meera Nair")], change: { role: "pull", paused: true, until: "2027-06-30" } }, w.admin, "link-for-the-lookup-2");
  await w.domain.execute("project.link.access", { projectId: w.bag.project, linkId: repo, applicationId: id("Meera Nair"), status: "granted" }, w.admin, "link-for-the-lookup-3");
  await w.domain.execute("project.link.members", { projectId: w.bag.project, linkId: repo, add: [], remove: [id("Kabir Shah")] }, w.admin, "link-for-the-lookup-4");
  await w.domain.execute("project.link.overrides", { projectId: w.bag.project, linkId: repo, applicationIds: [id("Dev Rao")], reset: true }, w.admin, "link-for-the-lookup-5");
  await w.domain.execute("project.link.members", { projectId: w.bag.project, linkId: repo, add: [id("Kabir Shah")], remove: [] }, w.admin, "link-for-the-lookup-6");
  await w.domain.execute("project.link.shareTeam", { projectId: w.bag.project, teamId: w.bag.team, linkIds: [repo], expectedVersions: { [repo]: 2 } }, w.admin, "link-for-the-lookup-7");
  await w.c("tasks").insertOne({ _id: "TASK-late2", projectId: w.bag.project, applicationId: id("Ravi Das"), title: "Late task", description: "x", dueOn: "2026-11-10", required: false, links: [], status: "Todo", createdOn: "2026-11-02T00:00:00.000Z", submissionVersion: 0 } as any);
  const day = new Date().toISOString().slice(0, 10);
  await w.c("activity_events").insertMany([
    { _id: "ACE-1", kind: "page", label: "Opened Dashboard", occurredAt: new Date(), applicationId: id("Meera Nair"), accountId: `ACC-${id("Meera Nair")}`, name: "Meera Nair", programId: "software-engineer", page: { path: "/intern/portal", label: "Dashboard" }, test: false },
    { _id: "ACE-2", kind: "offline", label: "Went offline", reason: "closed", durationMs: 60_000, occurredAt: new Date(), applicationId: id("Tess Trial"), accountId: `ACC-${id("Tess Trial")}`, name: "Tess Trial", programId: "software-engineer", test: true },
  ] as any);
  await w.c("activity_days").insertOne({ _id: `${id("Meera Nair")}:${day}`, day, applicationId: id("Meera Nair"), accountId: `ACC-${id("Meera Nair")}`, name: "Meera Nair", programId: "software-engineer", onlineMs: 3_600_000, activeMs: 1_800_000, sessions: 1, actions: 4, lastSeenAt: new Date() } as any);
  await w.c("activity_sessions").insertOne({ _id: "ACS-1", applicationId: id("Meera Nair"), startedAt: new Date(Date.now() - 3_600_000), endedAt: new Date(), activeMs: 1_800_000, idleMs: 0, pageViews: 3, actions: 4 } as any);
  await w.c("ai_reviews").insertOne({ _id: id("Meera Nair"), status: "done", completedAt: new Date(), outcome: { score: 81, recommendation: "strong", result: { scores: {}, summary: "Solid React work.", strengths: ["Testing"], concerns: ["Looks like Dev Rao's"], education: [{ institution: "Example College" }] } } } as any);
  await w.c("applicant_assignments").insertOne({ _id: "ASG-1", applicationId: id("Meera Nair"), title: "Todo app", sentAt: "2026-10-01T00:00:00.000Z", criteria: [{ id: "code", label: "Code" }], deliverables: [{ id: "repo", label: "Repo", type: "url" }], submission: { submittedAt: "2026-10-02T00:00:00.000Z", repo: "https://example.com/private-repo" }, review: { decision: "Qualified", total: 8, max: 10, scores: { code: 4 }, reviewedAt: "2026-10-03T00:00:00.000Z" } } as any);
  await w.c("assignment_ai_reviews").insertOne({ _id: "ASG-1", status: "done", outcome: { score: 74, readiness: "ready", result: { summary: "Works.", strengths: ["Clear"] }, copyOf: { percent: 12 } } } as any);
  const mira = id("Meera Nair");
  expect(await checkLookups(w, [
    { lookup: "mentors", shows: () => ["Mira Mentor", "Manu Mentor"], hides: () => ["ACC-mentor1"] },
    { lookup: "project_links", params: () => ({ id: w.bag.project }), shows: () => [w.bag.staffLink, repo, "Staff notes", "https://example.com/brief", "2027-06-30"], hides: () => ["https://example.com/staff-only", "Not for interns"] },
    { lookup: "link_history", params: () => ({ projectId: w.bag.project, linkId: repo }), shows: () => ["Asha Admin", "Second repo"] },
    { lookup: "team_updates", params: () => ({ id: w.bag.team }), shows: () => [w.bag.news, w.bag.goal, "Friday at 5."] },
    { lookup: "team_updates", params: () => ({ id: w.bag.testTeam }), test: true, shows: () => ["Tess Trial"] },
    { lookup: "team_defaults", shows: () => ["4"] },
    { lookup: "team_plan", params: () => ({ batch: "Batch 1", size: 2, leftover: "individual", seed: 7 }), shows: () => ["Kabir Shah", "Lina Paul"], hides: () => ["Tim Trial", "Meera Nair"] },
    { lookup: "team_plan", params: () => ({ batch: "Batch 1" }), test: true, shows: () => ["Tim Trial"], hides: () => ["Kabir Shah"] },
    { lookup: "warnings", params: () => ({ applicationId: id("Lina Paul") }), shows: () => [w.bag.warning, "Leave recorded"], hides: () => ["University exams", "Sent by mistake"] },
    { lookup: "warnings", params: () => ({ applicationId: id("Ravi Das") }), shows: () => ["Task overdue"] },
    { lookup: "warning_policy", shows: () => ["\"mode\":\"on\""] },
    { lookup: "checkins", params: () => ({ applicationId: mira }), shows: () => ["CHK-1", "Built the login page."] },
    { lookup: "skill_profile", params: () => ({ applicationId: mira }), shows: () => ["Solid React work.", "Todo app"], hides: () => ["Dev Rao", "Example College", "private-repo"] },
    { lookup: "exit_feedback", shows: () => ["Learned a lot.", "Ravi Das"] },
    { lookup: "portal_activity", shows: () => ["Opened Dashboard"], hides: () => ["Tess Trial"] },
    { lookup: "portal_activity", test: true, shows: () => ["Went offline"], hides: () => ["Meera Nair"] },
    { lookup: "portal_activity_totals", shows: () => ["3600000", "Kabir Shah"], hides: () => ["Tim Trial"] },
    { lookup: "online_now", params: () => ({ batch: "Batch 1" }), shows: () => ["Opened Dashboard"], hides: () => ["Tess Trial"] },
    { lookup: "online_now", test: true, hides: () => ["Meera Nair"] },
    { lookup: "intern_timeline", params: () => ({ applicationId: mira, limit: 1 }), shows: () => ["Opened Dashboard", "3600000"] },
    { lookup: "intern_timeline", params: () => ({ applicationId: id("Tess Trial") }), test: true, shows: () => ["Went offline"] },
  ], ONLINE)).toEqual([]);
  await w.c("tasks").deleteOne({ _id: "TASK-late2" } as any);
  expect(Object.keys(INTERN_LOOKUPS)).toHaveLength(15);
  for (const [lookup, params] of [["project_links", { id: w.bag.project }], ["link_history", { projectId: w.bag.project, linkId: repo }], ["team_updates", { id: w.bag.team }], ["warnings", { applicationId: mira }], ["checkins", { applicationId: mira }], ["intern_timeline", { applicationId: mira }], ["skill_profile", { applicationId: mira }], ["exit_feedback", {}]] as const) {
    expect(`${lookup}: ${await w.lookUp(lookup, params, "test").then(() => "shown", error => error.code)}`).toBe(`${lookup}: TEST_SCOPE`);
  }
}, 60_000);

/** Nobody is connected on the practice portal; tests/integration/activity.test.ts covers who is online. */
const ONLINE = Object.fromEntries([...["applicationId", "name", "program", "batch", "schedule", "status", "connected", "onlineSince", "statusSince", "page.label", "lastSeenAt"].map(path => `online_now online.*.${path}`), ...["status", "onlineSince", "page.label"].map(path => `intern_timeline live.${path}`)].map(path => [path, "nobody is online here"]));

test("downloads hold the chat's own side, go to the person only, and are written down", async () => {
  const rows = (given: any) => JSON.stringify(given.download.rows), day = new Date().toISOString().slice(0, 10);
  expect(await checkSamples(w, [
    { action: "download_teams", input: () => ({ batch: "Batch 1" }), card: ["Active, Batch 1", "Your browser only"], given: given => { expect(given.download.kind).toBe("teams"); expect(rows(given)).toContain("@example.com"); expect(rows(given)).not.toContain("Trial"); } },
    { action: "download_teams", test: true, input: () => ({}), given: given => expect(rows(given)).not.toContain("Meera Nair") },
    { action: "download_activity", input: () => ({ what: "log", application_id: id("Meera Nair") }), card: ["Meera Nair"], given: given => { expect(given.download.kind).toBe("activity_events"); expect(rows(given)).toContain("Opened Dashboard"); } },
    { action: "download_activity", input: () => ({ what: "summary", to: day }), card: ["Every role, every batch"], given: given => { expect(given.download).toMatchObject({ kind: "activity_summary" }); expect(rows(given)).not.toContain("Trial"); } },
    { action: "download_activity", test: true, input: () => ({ what: "log" }), given: given => { expect(rows(given)).toContain("Tess Trial"); expect(rows(given)).not.toContain("Meera Nair"); } },
  ])).toEqual([]);
  expect(await w.c("staff_audit").countDocuments({ action: "activity.exported" } as any)).toBe(3);
  await expect(w.changes.prepare(w.key(), { action: "download_activity", params: { what: "log", from: "2024-01-01", to: "2026-01-01" } })).rejects.toThrow("at most 366 days");
}, 60_000);

/** Every action with ids of the side `real` says. */
const attempts = (real: boolean): [string, Record<string, unknown>][] => {
  const one = real ? id("Meera Nair") : id("Tess Trial"), other = real ? id("Kabir Shah") : id("Tim Trial"), prj = real ? w.bag.project : w.bag.testProject, tm = real ? w.bag.team : w.bag.testTeam, task = real ? w.bag.task : w.bag.testTask, lnk = real ? w.bag.staffLink : "LNK-any";
  return [
    ["assign_mentor", { application_id: one, mentor: "Mira" }], ["end_internship", { application_id: one, outcome: "Dropped" }], ["reopen_internship", { application_id: one }], ["issue_warning", { application_id: one, message: "A long enough message." }], ["issue_due_warning", { application_id: one }],
    ["withdraw_warning", { application_id: one, warning_id: w.bag.warning, reason: "A reason" }], ["pause_internship", { application_id: one, reason: "A long enough reason." }], ["resume_internship", { application_id: one, note: "Welcome back" }], ["set_intern_leave", { application_id: one, until: new Date(Date.now() + 86_400_000 * 2).toISOString().slice(0, 10), reason: "Exams" }], ["end_intern_leave", { application_id: one }],
    ["reply_to_checkin", { application_id: one, checkin_id: "CHK-1", reply: "x" }], ["create_project", { name: "X", description: "x", role_id: "software-engineer", due_on: DUE, application_ids: [one] }], ["update_project", { project_id: prj, name: "X" }], ["delete_project", { project_id: prj }], ["copy_projects", { project_ids: [prj], to_batch: "Batch 2", due_on: DUE }],
    ["add_people_to_project", { project_id: prj, application_ids: [other] }], ["remove_person_from_project", { project_id: prj, application_id: one }], ["save_project_plan", { project_id: prj, plan: "x" }], ["add_project_link", { project_id: prj, link: { kind: "docs", label: "X", url: "https://example.com/x" } }], ["edit_project_link", { project_id: prj, link_id: lnk, label: "X" }],
    ["set_link_audience", { project_id: prj, link_id: lnk, audience: "everyone_on_project" }], ["change_link_people", { project_id: prj, link_id: lnk, add: [one] }], ["set_repository_access", { project_id: prj, link_id: lnk, application_ids: [one], paused: true }], ["mark_repository_access", { project_id: prj, link_id: lnk, application_id: one, status: "granted" }], ["remove_project_link", { project_id: prj, link_id: lnk }],
    ["share_links_with_team", { project_id: prj, team_id: tm, new_links: [{ kind: "docs", label: "X", url: "https://example.com/x" }] }], ["unshare_links_from_team", { project_id: prj, team_id: tm, link_ids: [lnk] }], ["assign_task", { project_id: prj, application_ids: [one], title: "X", instructions: "x", due_on: DUE, required: false }],
    ["update_task", { task_id: task, title: "X" }], ["delete_task", { task_id: task }], ["remind_about_task", { task_id: task }], ["approve_work", { task_ids: [task] }], ["request_changes", { task_ids: [task], feedback: "x" }],
    ["create_team", { name: "X", batch: "Batch 1", application_ids: [other] }], ["create_teams", { batch: "Batch 1", teams: [{ name: "X", application_ids: [other] }] }], ["rename_team", { team_id: tm, name: "X" }], ["set_team_lead", { team_id: tm, application_id: one }], ["add_people_to_team", { team_id: tm, application_ids: [other] }], ["move_person_to_team", { application_id: one, to_team_id: tm }],
    ["remove_person_from_team", { application_id: one }], ["assign_project_to_team", { team_id: tm, project_id: prj }], ["take_team_off_project", { team_id: tm, project_id: prj }], ["set_team_mentor", { team_id: tm, mentor: "Mira" }], ["archive_team", { team_id: tm }], ["restore_team", { team_id: tm }],
    ["save_team_announcement", { team_id: tm, title: "X", message: "x" }], ["delete_team_announcement", { team_id: tm, announcement_id: w.bag.news }], ["save_team_milestone", { team_id: tm, title: "X", due_on: DUE }], ["delete_team_milestone", { team_id: tm, milestone_id: w.bag.goal }],
    ["change_warning_policy", { mode: "off" }], ["change_team_defaults", { size: 9 }], ["download_activity", { what: "log", application_id: one }],
  ];
};
test("Test mode reaches no real record, and a real chat no test one", async () => {
  await w.domain.execute("task.create", { projectId: w.bag.testProject, applicationId: id("Tess Trial"), title: "Trial task", description: "x", dueOn: DUE, testMode: true }, w.admin, "task-for-the-wall-test");
  w.bag.testTask = await taskFor("Tess Trial", "Trial task");
  // The teams file names nobody: the test above reads what is in it.
  expect([...attempts(true).map(([action]) => action), "download_teams"].sort()).toEqual(Object.keys(INTERN_CHANGES).sort());
  const before = await w.dump(), wrong: string[] = [];
  for (const real of [true, false]) for (const [action, params] of attempts(real)) {
    if (!real && ["change_warning_policy", "change_team_defaults"].includes(action)) continue;
    await w.changes.prepare(w.key(real ? "test" : "real"), { action, params }).then(() => wrong.push(`${action} went through`), error => { if (error.code !== "TEST_SCOPE") wrong.push(`${action} ${error.code}: ${error.message}`); });
  }
  // Real and test people together.
  for (const scope of ["real", "test"] as const) await w.changes.prepare(w.key(scope), { action: "create_team", params: { name: "Mixed", batch: "Batch 1", application_ids: [id("Kabir Shah"), id("Tim Trial")] } }).then(() => wrong.push("a mixed team"), error => expect(error.code).toBe("TEST_SCOPE"));
  expect(wrong).toEqual([]);
  expect(changed(before, await w.dump())).toEqual([]);
}, 60_000);

test("a request that makes no sense is refused before there is a card", async () => {
  const refused = async (action: string, params: Record<string, unknown>) => w.changes.prepare(w.key(), { action, params }).then(() => "accepted", error => `${error.code}: ${error.message}`);
  const cases: [string, Record<string, unknown>, RegExp][] = [
    ["assign_mentor", { application_id: id("Kabir Shah"), mentor: "mentor" }, /More than one mentor/], ["assign_mentor", { application_id: id("Kabir Shah"), mentor: "Zoe" }, /No mentor is called/], ["assign_mentor", { application_id: "OL-batch2", mentor: "Mira" }, /hasn't joined/],
    ["end_internship", { application_id: id("Meera Nair"), outcome: "Completed" }, /still has 2 required tasks/], ["end_internship", { application_id: id("Dev Rao"), outcome: "Dropped" }, /can't be changed/], ["reopen_internship", { application_id: id("Meera Nair") }, /nothing to reopen/],
    ["issue_warning", { application_id: id("Dev Rao"), message: "A long enough message." }, /active internship/], ["resume_internship", { application_id: id("Meera Nair"), note: "Welcome" }, /not paused/], ["set_intern_leave", { application_id: id("Meera Nair"), until: "2020-01-01", reason: "Exams" }, /from today/], ["issue_due_warning", { application_id: id("Ravi Das") }, /nothing to warn/],
    ["change_warning_policy", { mode: "on" }, /already like that/], ["change_warning_policy", { rules: { not_started: false, no_activity: false, overdue: false, changes_pending: false, meetings: false } }, /at least one rule/],
    ["update_project", { project_id: w.bag.project, hand_in: "tasks" }, /already submitted/], ["update_project", { project_id: w.bag.project }, /Nothing would change/], ["add_people_to_project", { project_id: w.bag.project, application_ids: [id("Meera Nair")] }, /already on/],
    ["add_project_link", { project_id: w.bag.project, link: { kind: "docs", label: "X", url: "https://user:secret@example.com/" } }, /user name or password/], ["share_links_with_team", { project_id: w.bag.project, team_id: w.bag.team, link_ids: [w.bag.staffLink] }, /staff only/], ["share_links_with_team", { project_id: w.bag.project, team_id: w.bag.team, new_links: [{ kind: "design", label: "Again", url: "https://example.com/screens/" }] }, /already a link of/],
    ["approve_work", { task_ids: [w.bag.task] }, /nothing waiting for review/], ["update_task", { task_id: w.bag.whole, title: "X" }, /Only its due date/], ["update_task", { task_id: w.bag.whole, due_on: "2099-01-01" }, /not before the project's own due date/], ["delete_task", { task_id: w.bag.whole }, /submission of a whole project/],
    ["create_team", { name: "falcons", batch: "Batch 1" }, /already a team called/], ["create_team", { name: "New", batch: "Batch 1", application_ids: [id("Meera Nair")] }, /Meera Nair \(Falcons\)/], ["create_team", { name: "New", batch: "Batch 99" }, /no batch called/], ["restore_team", { team_id: w.bag.team }, /already active/],
    ["move_person_to_team", { application_id: id("Kabir Shah"), to_team_id: w.bag.team }, /isn't in a team/], ["set_team_lead", { team_id: w.bag.team, application_id: id("Kabir Shah") }, /isn't in Falcons/], ["save_team_milestone", { team_id: w.bag.team, title: "X", due_on: DUE, project_id: w.bag.spare }, /isn't on that project/],
  ];
  for (const [action, params, reason] of cases) expect(`${action}: ${await refused(action, params)}`).toMatch(reason);
}, 60_000);

test("a mentor reaches only their own interns, and nobody but an admin approves work", async () => {
  const mentor = { id: "ACC-mentor2", name: "Manu Mentor", role: "company", staffRole: "mentor", sessionVersion: 1 };
  const as = (accountId: string) => ({ ...w.key(), accountId }) as any;
  await w.c("staff_assistant_conversations").insertOne({ _id: "CHAT-2", accountId: mentor.id } as any);
  // The built-in Mentor role with the rights to manage projects, teams, tasks and warnings.
  await w.c("staff_roles").insertOne({ _id: "lead-mentor", name: "Lead mentor", nameKey: "lead mentor", mentoring: true, builtin: false, version: 1, permissions: ["interns.read", "projects.read", "projects.manage", "teams.read", "teams.manage", "tasks.read", "tasks.manage", "submissions.read", "submissions.feedback", "warnings.manage"] } as any);
  await w.c("accounts").updateOne({ _id: mentor.id } as any, { $set: { staffRole: "lead-mentor" } });
  const access = createStaffChangesFor(w);
  const key = as(mentor.id); key.change.conversationId = "CHAT-2";
  const attempt = (action: string, params: Record<string, unknown>) => access.prepare(key, { action, params }).then(result => result.status as string, error => `${error.code}: ${error.message}`);
  expect(await attempt("issue_warning", { application_id: id("Meera Nair"), message: "A long enough message." })).toBe("waiting_for_approval");
  expect(await attempt("issue_warning", { application_id: id("Jaya Iyer"), message: "A long enough message." })).toMatch(/^NOT_FOUND/);
  expect(await attempt("update_project", { project_id: w.bag.project, name: "Mine" })).toMatch(/doesn't mentor/);
  expect(await attempt("update_project", { project_id: w.bag.spare, name: "Mine" })).toMatch(/^NOT_FOUND/);
  expect(await attempt("rename_team", { team_id: w.bag.herons, name: "Mine" })).toMatch(/^NOT_FOUND/);
  await handIn("Meera Nair", w.bag.whole = await taskFor("Meera Nair", "Submit project: Billing service"));
  expect(await attempt("request_changes", { task_ids: [w.bag.whole], feedback: "One more page." })).toBe("waiting_for_approval");
  expect(await attempt("approve_work", { task_ids: [w.bag.whole] })).toMatch(/^FORBIDDEN/);
  expect(await attempt("set_team_mentor", { team_id: w.bag.team, mentor: "Mira" })).toMatch(/^FORBIDDEN/);
}, 60_000);

test("deleting comes last", async () => {
  expect(await checkSamples(w, LAST)).toEqual([]);
}, 60_000);
