import type { Principal } from "../../../shared/principal";
import { authorizeStaff } from "../../access/policy";
import { isProjectWork, projectWorkDue } from "../../lifecycle/project-work";
import { invalid } from "../param-check";
import type { ChangeRule, FieldSpec, Plan, PlanContext } from "../write-rules";
import { applicationIds, bool, listOf, missing, names, plural, prose, refuse, str, testMode, text, who } from "./helpers";
import { day, internsFor, linkText, memberOf, needActive, onDay, projectId, projectOf, safeUrl, taskId, taskOf, teamId, toPeople, today, told, turns, yesNo, type Row } from "./interns-common";

/**
 * Changes to tasks and reviews of submitted work. File notes are relative to src/.
 *
 * Handlers read end to end, all in modules/lifecycle/lifecycle.service.ts: task.create, .createMany,
 * .update, .delete, .remind, submission.review and submission.reviewMany.
 */
const PAGE = "Projects", REVIEWS = "Submissions";
const WAITING = ["Todo", "In progress", "Changes requested"];
const reminder: FieldSpec = { type: "int", min: 0, max: 30, about: "Remind them by email if they haven't started after this many days. 0 is off." };
const links = listOf({ type: "object", required: ["label", "url"], fields: { label: text(120), url: { type: "url" }, note: text(500) } }, 10);
const toTaskLinks = (input: Row[]) => input.map(link => ({ kind: "other", label: link.label, url: safeUrl(link.url), note: link.note ?? "", visibleToInterns: true }));
const remindText = (days: unknown) => typeof days === "number" && days > 0 ? `After ${plural(days, "day")} if not started, by email` : "Off";
const tasks = listOf(taskId, 100, "task_id of each piece of work waiting for review, from the submissions lookup.");

/** The reviewed work, read now: a newer version sent before the person approves changes the card. */
async function review(ctx: PlanContext, ids: string[], decision: "Approved" | "Changes requested", feedback: string): Promise<Plan> {
  authorizeStaff("submission.reviewMany", { decision }, ctx.actor as Principal);
  const rows: Row[] = await ctx.collection("tasks").find({ _id: { $in: ids } }).toArray(), byId = new Map(rows.map(row => [String(row._id), row]));
  const found = ids.map(one => byId.get(one) ?? missing(`There is no task ${one}. Look up the submissions waiting for review and use their task_id.`));
  const all = await internsFor(ctx, found.map(task => String(task.applicationId)));
  const [sent, projects]: [Row[], Row[]] = await Promise.all([ctx.collection("submissions").find({ taskId: { $in: ids }, status: "Submitted" }).toArray(), ctx.collection("projects").find({ _id: { $in: found.map(task => task.projectId) } }, { projection: { name: 1 } }).toArray()]);
  const work = found.map((task, index) => {
    const person = all[index]!, submission = sent.find(row => row.taskId === task._id && row.version === task.submissionVersion);
    if (task.status !== "Under review" || !submission) refuse(`${person.name}'s "${str(task.title)}" has nothing waiting for review. It is ${str(task.status) || "not submitted"}.`);
    return { task, person, submission: submission as Row, project: str(projects.find(row => row._id === task.projectId)?.name) };
  });
  needActive(all);
  const people = toPeople([...new Map(all.map(person => [person.id, person])).values()]), done = decision === "Approved";
  return {
    params: { items: work.map(({ task, submission }) => ({ taskId: String(task._id), version: submission.version })), decision, feedback, ...testMode(ctx) }, people, detail: { names: Object.fromEntries(work.map(({ task, person }) => [String(task._id), person.name])) },
    title: `${done ? "Approve" : "Ask for changes on"} ${work.length === 1 ? `${work[0]!.person.name}'s work` : `${work.length} submissions`}`,
    fields: [
      who(people), { label: work.length === 1 ? "Work" : `Work (${work.length})`, value: work.map(({ task, person, submission, project }) => `${work.length > 1 ? `${person.name}: ` : ""}${str(task.title)}${project ? `, ${project}` : ""} (version ${submission.version}, sent ${onDay(submission.submittedOn)})${str(submission.url) ? ` ${str(submission.url)}` : ""}`).join("\n") },
      { label: "Decision", value: decision }, { label: done ? "Feedback" : "What to change", value: feedback || "None" }, { label: "Emails", value: `${plural(work.length, "review email")}${feedback ? " with this feedback" : ""}, right away` }, { label: "Notifications", value: `${work.length}, in their portal` },
    ],
    ...(done ? { note: "An approval can't be taken back." } : {}),
  };
}
const reviewed = (result: any, plan: Pick<Plan, "detail">, what: string) => `${plural(Number(result?.reviewed) || 0, "submission")} ${what}.${result?.skipped?.length ? ` ${result.skipped.length} skipped. ${result.skipped.slice(0, 5).map((row: Row) => `${plan.detail?.names?.[row.taskId] ?? row.taskId}: ${row.reason}`).join(" ")}` : ""}`;

export const TASK_CHANGES: Record<string, ChangeRule> = {
  assign_task: {
    page: PAGE, title: "Give interns a task", level: "approve", test: "people", repeat: "key",
    description: "Creates a task on a project for one or more interns on it. Each gets their own copy to submit, an email and a portal notification. With team_id it also shows as a team task; everyone chosen must be in that team.",
    words: "new task create add work homework", methods: ["task.createMany", "task.create"],
    params: { project_id: projectId, application_ids: applicationIds, title: text(200), instructions: prose(5000), due_on: day(), required: bool("Needed to complete the internship. Ask if they didn't say."), links, reminder_after_days: reminder, team_id: teamId },
    required: ["project_id", "application_ids", "title", "instructions", "due_on", "required"],
    async plan(input, ctx) {
      const project = await projectOf(ctx, input.project_id), people = (input.application_ids as string[]).map(one => memberOf(project, one));
      needActive(people);
      let team: Row | null = null;
      if (input.team_id) {
        team = await ctx.collection("teams").findOne({ _id: input.team_id, status: "Active" }, { projection: { name: 1, members: 1 } });
        const outside = people.filter(person => !team?.members?.includes(person.id));
        if (!team || outside.length) refuse(team ? `${names(toPeople(outside))} ${outside.length === 1 ? "isn't" : "aren't"} in ${str(team.name)}.` : "That team doesn't exist or is archived.");
      }
      const days = input.reminder_after_days ?? 1, more = toTaskLinks(input.links ?? []);
      return {
        params: { projectId: project.id, applicationIds: people.map(person => person.id), ...(team ? { teamId: input.team_id } : {}), title: input.title, description: input.instructions, dueOn: input.due_on, required: input.required, links: more, reminderAfterDays: days || null },
        people: toPeople(people), records: [{ kind: "project", id: project.id }], detail: { title: input.title }, title: `Give ${people.length === 1 ? people[0]!.name : `${people.length} interns`} the task ${input.title}`,
        fields: [
          who(toPeople(people)), { label: "Project", value: project.name }, ...(team ? [{ label: "Team task of", value: str(team.name) }] : []), { label: "Task", value: input.title }, { label: "Instructions", value: input.instructions }, { label: "Due", value: `${onDay(input.due_on)}${input.due_on < today(ctx) ? " (already past)" : ""}` },
          { label: "Required", value: yesNo(input.required) }, ...(more.length ? [{ label: `Links (${more.length})`, value: more.map(linkText).join("\n") }] : []), { label: "Reminder", value: remindText(days) },
          { label: "Emails", value: `${plural(people.length, "\"new task\" email")}, right away. Someone whose "new project" email is still waiting to go gets the task in that one instead.` }, { label: "Notifications", value: `${people.length}, in their portal` },
        ],
      };
    },
    outcome: (result, plan) => `${plan.detail?.title} was given to ${plural(Array.isArray(result) ? result.length : 0, "intern")}.`,
  },

  update_task: {
    page: PAGE, title: "Change a task", level: "approve", test: "people", repeat: "key",
    description: "Changes one intern's task: title, instructions, due date, whether it's required, links or the automatic reminder. Only what is given changes. For a whole-project submission only a later due date can be set. The intern is notified in the portal; no email.",
    words: "extend deadline more time edit due date", methods: ["task.update"],
    params: { task_id: taskId, title: text(200), instructions: prose(5000), due_on: day(), required: bool(), links: { ...links, about: "Replaces all its links." }, reminder_after_days: reminder }, required: ["task_id"],
    async plan(input, ctx) {
      const { id, title, row, person, project, projectName } = await taskOf(ctx, input.task_id), patch: Row = {}, changes: { label: string; value: string }[] = [], whole = isProjectWork(row);
      needActive([person]);
      if (whole) {
        if (Object.keys(input).some(name => name !== "task_id" && name !== "due_on") || !input.due_on) refuse("This is the submission of a whole project. Only its due date can differ for one intern. Change the rest with update_project.");
        if (row.status === "Approved") refuse(`${person.name}'s ${projectName} is already approved.`);
        if (input.due_on < today(ctx) || input.due_on < str(project?.dueOn)) throw invalid(`"due_on" must be today or later, and not before the project's own due date, ${onDay(project?.dueOn)}.`);
      }
      const set = (name: string, label: string, before: string, after: string, value: unknown) => { if (before !== after) { patch[name] = value; changes.push(turns(label, before, after)); } };
      if (input.title) set("title", "Title", title, input.title, input.title);
      if (input.instructions) set("description", "Instructions", str(row.description), input.instructions, input.instructions);
      if (input.due_on) set("dueOn", "Due", onDay(row.dueOn), onDay(whole ? projectWorkDue(project ?? {}, input.due_on) : input.due_on), input.due_on);
      if (input.required !== undefined) set("required", "Required", yesNo(row.required), yesNo(input.required), input.required);
      if (input.links) { const next = toTaskLinks(input.links); set("links", "Links", (row.links ?? []).map(linkText).join("\n"), next.map(linkText).join("\n"), next); }
      if (input.reminder_after_days !== undefined) set("reminderAfterDays", "Reminder", remindText(row.reminderAfterDays), remindText(input.reminder_after_days), input.reminder_after_days || null);
      if (!changes.length) refuse(`Nothing would change on "${title}".`);
      return {
        params: { id, patch }, people: toPeople([person]), records: [{ kind: "task", id }], detail: { name: person.name, title }, title: `Change ${person.name}'s task ${title}`,
        fields: [who(toPeople([person])), { label: "Task", value: `${title}, ${projectName} (${str(row.status)})` }, ...changes, told(1, "\"Your task was updated\"")],
      };
    },
    outcome: (_result, plan) => `${plan.detail?.name}'s task ${plan.detail?.title} was updated.`,
  },

  delete_task: {
    page: PAGE, title: "Delete a task", level: "approve", test: "people", repeat: "key",
    description: "Deletes one intern's task for good, with everything they submitted for it. They're notified in the portal; no email. The submission of a whole project can't be deleted here.",
    words: "remove cancel task", methods: ["task.delete"], params: { task_id: taskId }, required: ["task_id"],
    async plan(input, ctx) {
      const { id, title, row, person, projectName } = await taskOf(ctx, input.task_id);
      if (isProjectWork(row)) refuse("This is the intern's submission of a whole project. To stop collecting it, change how interns submit with update_project.");
      needActive([person]);
      const sent = await ctx.collection("submissions").countDocuments({ taskId: id });
      return {
        params: { id }, people: toPeople([person]), records: [{ kind: "task", id }], detail: { name: person.name, title }, title: `Delete ${person.name}'s task ${title}`,
        fields: [who(toPeople([person])), { label: "Task", value: `${title}, ${projectName}` }, { label: "Status", value: str(row.status) }, { label: "Deleted with it", value: sent ? plural(sent, "submission") : "No submissions" }, told(1, "\"Your task was deleted\"")], note: "This can't be undone.",
      };
    },
    outcome: (_result, plan) => `${plan.detail?.name}'s task ${plan.detail?.title} was deleted.`,
  },

  remind_about_task: {
    page: PAGE, title: "Email a task reminder", level: "approve", test: "people", repeat: "key",
    description: "Emails one intern a reminder about a task or project they still have to hand in. The wording is fixed: the task, its instructions and due date.",
    words: "nudge chase follow up overdue", methods: ["task.remind"], params: { task_id: taskId }, required: ["task_id"],
    async plan(input, ctx) {
      const { id, title, row, person, project, projectName } = await taskOf(ctx, input.task_id);
      needActive([person]);
      if (!WAITING.includes(str(row.status))) refuse(`"${title}" isn't waiting for ${person.name}: it is ${str(row.status)}.`);
      if (!project?.team?.includes(person.id)) refuse(`${person.name} isn't on ${projectName} any more.`);
      return {
        params: { taskId: id }, people: toPeople([person]), records: [{ kind: "task", id }], detail: { name: person.name, title }, title: `Remind ${person.name} about ${title}`,
        fields: [who(toPeople([person])), { label: "Task", value: `${title}, ${projectName}` }, { label: "Status", value: `${str(row.status)}, due ${onDay(row.dueOn)}` }, { label: "Last reminded by hand", value: row.lastManualReminderAt ? onDay(row.lastManualReminderAt) : "Never" }, { label: "Emails", value: "1 reminder email, right away" }],
      };
    },
    outcome: (_result, plan) => `A reminder about ${plan.detail?.title} is on its way to ${plan.detail?.name}.`,
  },

  approve_work: {
    page: REVIEWS, title: "Approve submitted work", level: "approve", test: "people", repeat: "key",
    description: "Approves work interns submitted, with feedback if the person gives some. Admins only. Whether work is good enough is the person's decision: never suggest it for them or pick the work yourself. Each intern is emailed and notified.",
    words: "accept pass review submission sign off", methods: ["submission.reviewMany", "submission.review"],
    params: { task_ids: tasks, feedback: prose(10_000, "The same for everyone. Only what the person said.") }, required: ["task_ids"],
    plan: (input, ctx) => review(ctx, input.task_ids, "Approved", input.feedback ?? ""),
    outcome: (result, plan) => reviewed(result, plan, "approved"),
  },

  // submission.reviewMany is refused before its decision is known to anyone but admins, so the role is checked on the list and again in the plan.
  request_changes: {
    page: REVIEWS, title: "Ask for changes on submitted work", level: "approve", test: "people", repeat: "key",
    description: "Sends submitted work back with what to change, in the person's words. Each intern is emailed and notified, and submits again. Whether changes are needed is the person's decision: never decide it for them.",
    words: "reject resubmit revise feedback review submission", methods: ["submission.list", "submission.reviewMany", "submission.review"],
    params: { task_ids: tasks, feedback: prose(10_000, "What to change. The same for everyone. Only what the person said.") }, required: ["task_ids", "feedback"],
    plan: (input, ctx) => review(ctx, input.task_ids, "Changes requested", input.feedback),
    run: (plan, ctx) => ctx.execute("submission.reviewMany", plan.params, ctx.key),
    outcome: (result, plan) => reviewed(result, plan, "sent back for changes"),
  },
};
