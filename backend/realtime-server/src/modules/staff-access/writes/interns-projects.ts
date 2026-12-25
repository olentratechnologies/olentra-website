import { isElevated } from "../../github/repository-roles.mjs";
import { isAdmin } from "../../access/policy";
import { isMentoring } from "../../access/mentor-scope";
import type { Principal } from "../../../shared/principal";
import { isUntouched, PROJECT_WORK } from "../../lifecycle/project-work";
import { invalid } from "../param-check";
import type { ChangeRule, FieldSpec } from "../write-rules";
import { applicationId, applicationIds, bool, id, listOf, names, oneOf, plural, prose, refuse, str, testMode, text, who } from "./helpers";
import { ACCESS_LEVELS, LINK_KINDS, day, each, githubFor, internsFor, knownBatch, linkText, lookFor, memberOf, needActive, onDay, onProject, projectId, projectOf, projectRecord, roleKey, roleNamed, safeUrl, toPeople, told, turns, wholeProject, yesNo, type Row } from "./interns-common";

/**
 * Changes to projects. File notes are relative to src/.
 *
 * Handlers read end to end, all in modules/lifecycle/lifecycle.service.ts: project.create, .update,
 * .delete, .copyMany, .assign, .removeMember and .plan.save. Their notifications come from the label
 * list at the end of the same command; new-project emails from modules/lifecycle/project-emails.ts.
 */
const PAGE = "Projects";
const HAND_IN: Record<string, string> = { project: "The whole project once", tasks: "Task by task" };
const roleId = id("role_id of the internship role, from the roles lookup.");
const batch = text(120, "The batch's exact name.");
const handIn = oneOf(["project", "tasks"], "How interns submit: the whole project once, or task by task.");
export const newLink: FieldSpec = { type: "object", required: ["kind", "label", "url"], fields: { kind: oneOf(LINK_KINDS), label: text(120), url: { type: "url" }, note: text(500), staff_only: bool(), access_level: oneOf(ACCESS_LEVELS, "Repositories only. Default Write.") } };

/** A new link as the portal takes it, open to the whole project unless it is for staff only. */
export function toLink(input: Row, actor: Principal) {
  if (input.access_level && input.kind !== "repository") throw invalid("\"access_level\" is only for a repository.");
  if (input.access_level && isElevated(roleKey(input.access_level)) && !isAdmin(actor)) refuse("Only an admin can give Maintain or Admin access.");
  return { kind: input.kind, label: input.label, url: safeUrl(input.url), note: input.note ?? "", visibleToInterns: input.staff_only !== true, ...(input.kind === "repository" ? { role: roleKey(input.access_level ?? "Write") } : {}) };
}

export const PROJECT_CHANGES: Record<string, ChangeRule> = {
  create_project: {
    page: PAGE, title: "Create a project", level: "approve", test: "scoped", repeat: "key",
    description: "Creates a project for an internship role, with its plan, links and the interns on it if given. Each intern put on it is emailed and notified. To make the same project for another batch use copy_projects.",
    words: "new project add assign", methods: ["project.create"],
    params: {
      name: text(200), description: prose(5000), role_id: roleId, due_on: day(), batch: text(120, "Default: the batch its interns share."), application_ids: listOf({ type: "id" }, 100, "application_id of each intern to put on it."),
      hand_in: handIn, hand_in_required: bool("Needed to complete the internship. Default true."), plan: prose(100_000, "The project plan, in Markdown."), plan_staff_only: bool(), links: listOf(newLink, 20),
    },
    required: ["name", "description", "role_id", "due_on"],
    async plan(input, ctx) {
      const people = await internsFor(ctx, input.application_ids ?? []), role = await roleNamed(ctx, input.role_id);
      if (!people.length && isMentoring(ctx.actor as Principal)) refuse("A mentor only sees projects their interns are on, so name at least one of their interns.");
      needActive(people);
      const shared = new Set(people.map(person => str(person.intern!.batch))), inBatch = input.batch ? await knownBatch(ctx, input.batch) : shared.size === 1 ? [...shared][0]! : "";
      const links = (input.links ?? []).map((link: Row) => toLink(link, ctx.actor as Principal)), how = input.hand_in ?? "project", required = input.hand_in_required !== false;
      return {
        params: { project: { name: input.name, description: input.description, programId: role.id, dueOn: input.due_on, team: people.map(person => person.id), batch: inBatch, handIn: how, handInRequired: required, ...(input.plan ? { plan: input.plan } : {}), ...(input.plan_staff_only ? { planVisibleToInterns: false } : {}), ...(links.length ? { links } : {}) }, ...testMode(ctx) },
        people: toPeople(people), title: `Create the project ${input.name}`,
        fields: [
          { label: "Project", value: input.name }, { label: "Description", value: input.description }, { label: "Role", value: role.name }, { label: "Batch", value: inBatch || "None" }, { label: "Due", value: onDay(input.due_on) },
          ...(people.length ? [who(toPeople(people))] : [{ label: "People", value: "Nobody yet" }]), { label: "Interns submit", value: `${HAND_IN[how]}${how === "project" ? `. Required: ${yesNo(required)}` : ""}` },
          ...(input.plan ? [{ label: input.plan_staff_only ? "Plan (staff only)" : "Plan", value: input.plan }] : []), ...(links.length ? [{ label: `Links (${links.length})`, value: links.map(linkText).join("\n") }] : []),
          { label: "Emails", value: people.length ? `${plural(people.length, "\"new project\" email")}, right away` : "None" }, ...(people.length ? [{ label: "Notifications", value: `${people.length}, in their portal` }, ...githubFor(links)] : []),
        ],
      };
    },
    outcome: result => `${str(result?.name)} was created. Its project_id is ${str(result?.id)}.`,
  },

  update_project: {
    page: PAGE, title: "Change a project's details", level: "approve", test: "people", repeat: "key",
    description: "Changes a project's name, description, role, due date, batch, status, progress or how interns submit. Only what is given changes. Everyone on the project is notified in the portal; no email. People, plan and links have their own actions.",
    words: "edit rename extend deadline due date status complete progress", methods: ["project.update"],
    params: { project_id: projectId, name: text(200), description: prose(5000), role_id: roleId, due_on: day(), batch, status: oneOf(["Planning", "In progress", "In review", "Completed"]), progress: { type: "int", min: 0, max: 100, about: "Percent." }, hand_in: handIn, hand_in_required: bool("Needed to complete the internship.") },
    required: ["project_id"],
    async plan(input, ctx) {
      const project = wholeProject(await projectOf(ctx, input.project_id)), row = project.row, patch: Row = {}, changes: { label: string; value: string }[] = [];
      const set = (name: string, label: string, before: string, after: string, value: unknown) => { if (before === after) return; patch[name] = value; changes.push(turns(label, before, after)); };
      for (const name of ["name", "description"]) if (input[name] === "") throw invalid(`"${name}" can't be empty.`);
      if (input.name) set("name", "Name", str(row.name), input.name, input.name);
      if (input.description) set("description", "Description", str(row.description), input.description, input.description);
      if (input.role_id && input.role_id !== row.programId) { const role = await roleNamed(ctx, input.role_id); patch.programId = role.id; changes.push(turns("Role", row.program, role.name)); }
      if (input.due_on) set("dueOn", "Due", onDay(row.dueOn), onDay(input.due_on), input.due_on);
      if (input.batch) set("batch", "Batch", str(row.batch), await knownBatch(ctx, input.batch), input.batch);
      if (input.status) set("status", "Status", str(row.status), input.status, input.status);
      if (input.progress !== undefined) set("progress", "Progress", `${Number(row.progress) || 0}%`, `${input.progress}%`, input.progress);
      if (input.hand_in) set("handIn", "Interns submit", HAND_IN[row.handIn ?? "tasks"]!, HAND_IN[input.hand_in]!, input.hand_in);
      if (input.hand_in_required !== undefined) set("handInRequired", "Submission required", yesNo(row.handInRequired !== false), yesNo(input.hand_in_required), input.hand_in_required);
      if (!changes.length) refuse(`Nothing would change on ${project.name}. Say what should be different.`);
      if (patch.handIn === "tasks") {
        const sent = await ctx.collection("tasks").countDocuments({ projectId: project.id, kind: PROJECT_WORK, submissionVersion: { $gt: 0 } });
        if (sent) refuse(`${plural(sent, "intern has", "interns have")} already submitted ${project.name}, so it can't change to task by task. Tasks can still be added to it.`);
      }
      // What switching the way of handing in does to people's work (lifecycle/project-work.ts).
      if (patch.handIn) {
        const rows: Row[] = await ctx.collection("tasks").find({ projectId: project.id, kind: PROJECT_WORK }, { projection: { applicationId: 1, status: 1, kind: 1, submissionVersion: 1 } }).toArray();
        const working: Row[] = await ctx.collection("interns").find({ applicationId: { $in: project.team.map(person => person.id) }, status: { $in: ["Active", "Paused"] } }, { projection: { applicationId: 1 } }).toArray();
        const made = working.filter(one => !rows.some(task => task.applicationId === one.applicationId)).length, gone = rows.filter(isUntouched).length, required = (patch.handInRequired ?? row.handInRequired) !== false;
        if (patch.handIn === "project" ? made : gone) changes.push({ label: "Their work", value: patch.handIn === "project" ? `${plural(made, "intern")} get${made === 1 ? "s" : ""} a new ${required ? "required " : ""}task: submit the whole project${required ? ". Their internship can't be completed without it" : ""}` : `The unused "submit project" task of ${plural(gone, "intern")} is deleted` });
      }
      const movesDue = patch.dueOn && (patch.handIn ?? row.handIn) === "project";
      return {
        params: { id: project.id, patch }, ...projectRecord(project), detail: { name: project.name }, title: `Change ${project.name}`,
        fields: [onProject(project), ...changes, told(project.team.length, "\"Your project was updated\"")],
        ...(movesDue ? { note: "The due date of each intern's project submission moves too, unless they were given a later one." } : {}),
      };
    },
    outcome: (_result, plan) => `${plan.detail?.name} was updated.`,
  },

  delete_project: {
    page: PAGE, title: "Delete a project", level: "typed", test: "people", repeat: "key",
    description: "Deletes a project for good, with its plan, links, every task on it and all work interns submitted for it. This can't be undone. To close a project and keep the work, use update_project with status Completed.",
    words: "remove erase project", methods: ["project.delete"], params: { project_id: projectId }, required: ["project_id"],
    async plan(input, ctx) {
      const project = wholeProject(await projectOf(ctx, input.project_id)), tasks: Row[] = await ctx.collection("tasks").find({ projectId: project.id }, { projection: { applicationId: 1, status: 1, kind: 1, submissionVersion: 1 } }).toArray();
      // Someone who left the project can still have work on it, and is told too.
      const former = await lookFor(ctx, [...new Set(tasks.map(task => String(task.applicationId)))].filter(one => !project.team.some(person => person.id === one))), people = toPeople([...project.team, ...former]);
      const work = await ctx.collection("submissions").countDocuments({ taskId: { $in: tasks.map(task => task._id) } }), real = tasks.filter(task => !isUntouched(task));
      return {
        params: { id: project.id }, people, records: [{ kind: "project", id: project.id }], phrase: project.name, detail: { name: project.name }, title: `Delete ${project.name}`,
        fields: [onProject(project), ...(people.length ? [who(people)] : []), { label: "Deleted with it", value: `Its plan, ${plural((project.row.links ?? []).length, "link")}, ${plural(real.length, "task")} (${real.filter(task => task.status === "Approved").length} approved) and ${plural(work, "submission")}` }, told(people.length, "\"Your project was deleted\""), ...githubFor(project.row.links ?? [])],
        note: "This can't be undone.",
      };
    },
    outcome: (_result, plan) => `${plan.detail?.name} was deleted.`,
  },

  copy_projects: {
    page: PAGE, title: "Copy projects into a batch", level: "approve", test: "scoped", repeat: "key",
    description: "Makes a fresh copy of one or more projects for a batch, with a new due date. A copy has the description, plan and submission settings, but no interns, tasks or links. Nobody is told. A project whose name is already in that batch is skipped.",
    words: "duplicate reuse next batch clone", methods: ["project.copyMany"],
    params: { project_ids: listOf({ type: "id" }, 50, "project_id of each, from the projects lookup."), to_batch: batch, due_on: day("The due date of the copies.") }, required: ["project_ids", "to_batch", "due_on"],
    async plan(input, ctx) {
      if (isMentoring(ctx.actor as Principal)) refuse("Mentors can't copy projects. Ask an admin to copy it.");
      const projects = await Promise.all(input.project_ids.map((one: string) => projectOf(ctx, one))), to = await knownBatch(ctx, input.to_batch);
      return {
        params: { projectIds: input.project_ids, batch: to, dueOn: input.due_on, ...testMode(ctx) }, records: projects.map(project => ({ kind: "project" as const, id: project.id })), title: `Copy ${projects.length === 1 ? projects[0]!.name : `${projects.length} projects`} to ${to}`,
        fields: [{ label: projects.length === 1 ? "Project" : `Projects (${projects.length})`, value: projects.map(project => project.name).join(", ") }, { label: "Into", value: to }, { label: "Due", value: onDay(input.due_on) }, { label: "Left behind", value: "Interns, tasks, submitted work and links" }, told(0, "")],
      };
    },
    outcome: ({ copied = [], skipped = [], batch: into }) => `${plural(copied.length, "project")} copied to ${into}${copied.length ? `: ${copied.map((row: Row) => `${row.name} (${row.id})`).join(", ")}` : ""}.${skipped.length ? ` ${skipped.length} skipped. ${skipped.map((row: Row) => `${row.name || row.projectId}: ${row.reason}`).join(" ")}` : ""}`,
  },

  add_people_to_project: {
    page: PAGE, title: "Put interns on a project", level: "approve", test: "people", repeat: "key",
    description: "Adds active interns to a project. Each is emailed about it and notified. A whole team is put on a project with assign_project_to_team.",
    words: "assign project join member", methods: ["project.assign"], params: { project_id: projectId, application_ids: applicationIds }, required: ["project_id", "application_ids"],
    async plan(input, ctx) {
      // The project may be one no intern of this mentor is on yet, so it isn't theirs to change.
      const project = await projectOf(ctx, input.project_id), all = await internsFor(ctx, input.application_ids), on = all.filter(person => project.row.team?.includes(person.id)), people = all.filter(person => !on.includes(person));
      if (!people.length) refuse(`${names(toPeople(on))} ${on.length === 1 ? "is" : "are"} already on ${project.name}.`);
      needActive(people);
      if ((project.row.team?.length ?? 0) + people.length > 100) refuse(`${project.name} can have at most 100 interns. It has ${project.row.team.length}.`);
      const open = (project.row.links ?? []).filter((link: Row) => link.visibleToInterns !== false && !Array.isArray(link.members) && !link.teamIds);
      return {
        params: { projectId: project.id, applicationIds: people.map(person => person.id) }, people: toPeople(people), records: [{ kind: "project", id: project.id }], detail: { name: project.name, names: Object.fromEntries(people.map(person => [person.id, person.name])) },
        title: `Put ${people.length === 1 ? people[0]!.name : `${people.length} interns`} on ${project.name}`,
        fields: [who(toPeople(people)), { label: "Project", value: `${project.name}, due ${onDay(project.row.dueOn)}` }, { label: "Emails", value: `${plural(people.length, "\"new project\" email")}, right away` }, { label: "Notifications", value: `${people.length}, in their portal` }, ...(project.row.handIn === "project" ? [{ label: "Their work", value: `Each gets a ${project.row.handInRequired === false ? "" : "required "}task: submit the whole project` }] : []), ...githubFor(open)],
        ...(on.length ? { note: `${names(toPeople(on))} ${on.length === 1 ? "is" : "are"} already on it and left as they are.` } : {}),
      };
    },
    run: (plan, ctx) => each(plan.params.applicationIds as string[], (one, index) => ctx.execute("project.assign", { projectId: plan.params.projectId, applicationId: one }, `${ctx.key}-${index}`)),
    outcome: ({ done, failed }, plan) => `${plural(done, "intern")} added to ${plan.detail?.name}.${failed.length ? ` ${failed.length} not added. ${failed.slice(0, 5).map((row: Row) => `${plan.detail?.names?.[row.item] ?? row.item}: ${row.error}`).join(" ")}` : ""}`,
  },

  remove_person_from_project: {
    page: PAGE, title: "Take an intern off a project", level: "approve", test: "people", repeat: "key",
    description: "Removes one intern from a project. Their unapproved tasks and submissions on it are deleted for good. Approved work is kept unless approved_work is delete. They're notified in the portal; no email. Nobody else on the project is affected.",
    words: "unassign remove member leave project", methods: ["project.removeMember"], params: { project_id: projectId, application_id: applicationId, approved_work: oneOf(["keep", "delete"], "Default keep.") }, required: ["project_id", "application_id"],
    async plan(input, ctx) {
      const project = await projectOf(ctx, input.project_id), person = memberOf(project, input.application_id), all = input.approved_work === "delete";
      const work: Row[] = (await ctx.collection("tasks").find({ projectId: project.id, applicationId: person.id }, { projection: { title: 1, status: 1, kind: 1, submissionVersion: 1 } }).toArray()).filter((task: Row) => !isUntouched(task));
      const gone = work.filter(task => all || task.status !== "Approved"), sent = await ctx.collection("submissions").countDocuments({ taskId: { $in: gone.map(task => task._id) }, applicationId: person.id });
      return {
        params: { projectId: project.id, applicationId: person.id, work: all ? "deleteAll" : "keepApproved" }, people: toPeople([person]), records: [{ kind: "project", id: project.id }], detail: { name: person.name, project: project.name },
        title: `Take ${person.name} off ${project.name}`,
        fields: [who(toPeople([person])), { label: "Project", value: project.name }, { label: "Deleted", value: gone.length ? `${plural(gone.length, "task")} and ${plural(sent, "submission")}: ${gone.slice(0, 10).map(task => `${str(task.title)} (${str(task.status)})`).join(", ")}${gone.length > 10 ? " and more" : ""}` : "No work" }, { label: "Kept", value: work.length > gone.length ? plural(work.length - gone.length, "approved task") : "Nothing to keep" }, told(1, "\"You were removed from a project\""), ...githubFor(project.row.links ?? [])],
        ...(gone.length ? { note: "Deleted work can't be brought back." } : {}),
      };
    },
    outcome: (result, plan) => `${plan.detail?.name} is off ${plan.detail?.project}. ${plural(Number(result?.deletedTasks) || 0, "task")} deleted, ${Number(result?.keptTasks) || 0} kept.`,
  },

  save_project_plan: {
    page: PAGE, title: "Write or change a project's plan", level: "approve", test: "people", repeat: "key",
    description: "Replaces a project's whole plan with the text given (Markdown), or changes whether interns can see it. Read the current plan first and send all of it back with the edits. Nobody is notified. The old text isn't kept.",
    words: "brief markdown instructions hide show plan document", methods: ["project.plan.save", "project.plan.get"],
    params: { project_id: projectId, plan: prose(100_000, "The whole new plan. Leave out to keep the text."), clear: bool("Empty the plan."), visible_to_interns: bool("Leave out to keep as it is.") }, required: ["project_id"],
    async plan(input, ctx) {
      if (input.plan && input.clear) throw invalid("Give either a \"plan\" or \"clear\": true.");
      const project = wholeProject(await projectOf(ctx, input.project_id)), saved: Row | null = await ctx.collection("project_plans").findOne({ _id: project.id }), old = typeof saved?.markdown === "string" ? saved.markdown : "";
      const text = input.clear ? "" : input.plan || old, shown = project.row.planHidden !== true, visible = input.visible_to_interns ?? shown;
      if (text === old && visible === shown) refuse(`Nothing would change in the plan of ${project.name}.`);
      return {
        params: { projectId: project.id, markdown: text, revision: saved?.revision ?? 0, visibleToInterns: visible }, ...projectRecord(project), detail: { name: project.name }, title: `${!old ? "Write" : text === old ? "Change who sees" : text ? "Replace" : "Empty"} the plan of ${project.name}`,
        fields: [onProject(project), ...(text === old ? [] : [{ label: "Now", value: old ? `${old.length.toLocaleString("en-US")} characters` : "No plan" }, { label: "New plan", value: text || "Empty" }]), { label: "Interns see it", value: shown === visible ? yesNo(visible) : `${yesNo(shown)} → ${yesNo(visible)}` }, told(0, "")],
        ...(old && text !== old ? { note: "The old plan is replaced and isn't kept." } : {}),
      };
    },
    outcome: (_result, plan) => `The plan of ${plan.detail?.name} is saved. ${plan.params.visibleToInterns ? "Interns on it can see it." : "Only staff can see it."}`,
  },
};
