import { DomainError } from "../../../shared/errors";
import { readLibraryItem, titleKey } from "../../project-library/library-input";
import { skillKey, skillSlug, type Skill } from "../../project-library/skill-catalog";
import { invalid } from "../param-check";
import type { CardField, ChangeRule, FieldSpec, Person, PlanContext } from "../write-rules";
import { applicationId, applicationsFor, bool, everyone, id, listOf, missing, names, oneOf, peopleOf, plural, prose, refuse, str, testMode, text } from "./helpers";

/**
 * Changes to the project library, skills, assignments, automation and project requests. File notes
 * are relative to src/.
 *
 * Handlers read end to end: library.* (modules/project-library/library.service.ts), skill.*
 * (skill-catalog.ts), assignment.* (assignments.service.ts), automation.* (automation.service.ts),
 * projectRequest.* and requestSetup.* (modules/project-requests/requests.service.ts).
 *
 * An admin's command opens a library project, assignment or request of either side (real or Test
 * mode), so each plan checks the record's own `scope`.
 */
const PAGE = "Project library", REQUESTS = "Project library → Requests", AUTOMATION = "Project library → Automation";
type Row = Record<string, any>;
const libraryId = id("library_project_id (it starts with LIB-), from the library_projects lookup or the tool that suggests projects.");
const assignmentId = id("id of the assignment (it starts with ASG-), from the project_assignments lookup.");
const requestId = id("id of the request (it starts with PRQ-), from the project_requests lookup.");
const roleId = id("The role's id, from the project_automation or project_request_setup lookup.");
const categoryId = text(120, "id of the category, copied exactly from the lookup.");
const SCHEDULES: Record<string, string> = { full_time: "Full-time", part_time: "Part-time" };

const sameSide = (ctx: PlanContext, scope: unknown) => { if ((scope === "test") !== (ctx.scope === "test")) throw new DomainError("TEST_SCOPE", ctx.scope === "test" ? "Only test records can be changed in Test mode." : "Test records are changed in Test mode."); };
async function libraryOf(ctx: PlanContext, id: string): Promise<Row> {
  const row = await ctx.collection("project_library").findOne({ _id: id });
  if (!row) return missing(`There is no library project ${id}. Use the library_projects lookup.`);
  sameSide(ctx, row.scope);
  return row;
}
const roleNames = async (ctx: PlanContext, ids: string[]) => {
  const rows: Row[] = await ctx.collection("programs").find({ _id: { $in: ids } }, { projection: { name: 1 } }).toArray();
  return ids.map(id => str(rows.find(row => row._id === id)?.name) || id).join(", ");
};
const origin = (row: Row) => row.source?.kind === "staff" ? `Written by ${row.source.byName || "staff"}` : `Written by an agent${row.source?.keyLabel ? ` (${row.source.keyLabel})` : ""}`;

/** What the content of a library project looks like on a card, one line a field. */
function contentFields(item: Row, skills: Skill[], roles: string): CardField[] {
  const named = (slugs: string[]) => slugs.map(slug => skills.find(skill => skill.slug === slug)?.name ?? slug).join(", ");
  return [
    { label: "Title", value: item.title }, { label: "Roles", value: roles }, { label: "Summary", value: item.summary }, { label: "Plan", value: item.plan || "None" }, { label: "Category", value: item.category || "None" },
    { label: "Skills", value: [item.skills.required.length ? `Needed: ${named(item.skills.required)}` : "", item.skills.nice.length ? `Nice to have: ${named(item.skills.nice)}` : ""].filter(Boolean).join(". ") || "None" },
    { label: "For", value: `${item.level}, ${item.mode === "team" ? `teams of ${item.teamSize.min} to ${item.teamSize.max}` : "one intern"}, ${item.schedules.map((name: string) => SCHEDULES[name]).join(" and ").toLowerCase()}` },
    { label: "Length", value: `${item.durationDays} days${item.hoursPerWeek ? `, ${item.hoursPerWeek} hours a week` : ""}. At most ${plural(item.maxPerBatch, "time")} in a batch` },
    { label: "Links", value: item.links.map((link: Row) => `${link.label}: ${link.url}${link.visibleToInterns === false ? " (staff only)" : ""}${link.note ? ` (${link.note})` : ""}`).join("\n") || "None" },
    { label: `Tasks (${item.tasks.length})`, value: item.tasks.map((task: Row) => `Day ${task.dayOffset}: ${task.title}${task.required ? "" : " (optional)"}${task.reminderAfterDays ? "" : " (no reminder)"}\n${task.description}`).join("\n\n") },
  ];
}
const contentParams: Record<string, FieldSpec> = {
  title: text(200), role_ids: listOf(id(), 10, "Ids of the roles it suits."), summary: prose(5000, "What the intern builds and why. At least 12 characters."), plan: prose(20_000, "The full plan in Markdown."), category: text(60),
  needed_skills: { type: "list", of: id(), max: 8, min: 0, about: "Skill slugs, from the skill_list lookup." }, nice_skills: { type: "list", of: id(), max: 8, min: 0, about: "Skill slugs, from the skill_list lookup." }, level: oneOf(["beginner", "intermediate", "advanced"]),
  team: { type: "object", fields: { min: { type: "int", min: 2, max: 8 }, max: { type: "int", min: 2, max: 8 } }, required: ["min", "max"], about: "Only for a team project: how many people." }, schedules: { type: "enumList", values: ["full_time", "part_time"], max: 2 },
  hours_per_week: { type: "int", min: 2, max: 60 }, duration_days: { type: "int", min: 7, max: 120 }, max_per_batch: { type: "int", min: 1, max: 50, about: "How often it may be given in one batch." },
  links: { type: "list", max: 20, min: 0, of: { type: "object", fields: { kind: oneOf(["docs", "design", "board", "other"]), label: text(80), url: { type: "url" }, note: text(300), visible_to_interns: bool("Default true.") }, required: ["label", "url"] }, about: "The full list. Only addresses the person gave you." },
  tasks: listOf({ type: "object", fields: { title: text(200), description: prose(5000), day: { type: "int", min: 1, max: 120, about: "Due this many days after the project starts." }, required: bool("Default true.") }, required: ["title", "description", "day"] }, 20, "The full list, in order."),
};
/** The project as it will be: what was sent on top of what is there. */
function itemFrom(input: Row, old: Row | null) {
  const team = input.team ?? (old?.mode === "team" ? old.teamSize : null), oldTasks: Row[] = old?.tasks ?? [];
  return {
    programIds: input.role_ids ?? old?.programIds ?? [], title: input.title ?? old?.title, summary: input.summary ?? old?.summary, plan: input.plan ?? old?.plan ?? "", category: input.category ?? old?.category ?? "",
    skills: { required: input.needed_skills ?? old?.skills?.required ?? [], nice: input.nice_skills ?? old?.skills?.nice ?? [] }, level: input.level ?? old?.level ?? "beginner", mode: team ? "team" : "solo", teamSize: team ?? { min: 1, max: 1 },
    schedules: input.schedules ?? old?.schedules ?? ["full_time", "part_time"], hoursPerWeek: input.hours_per_week ?? old?.hoursPerWeek ?? null, durationDays: input.duration_days ?? old?.durationDays, maxPerBatch: input.max_per_batch ?? old?.maxPerBatch ?? 3,
    links: input.links ? input.links.map((link: Row) => ({ kind: link.kind ?? "other", label: link.label, url: link.url, note: link.note ?? "", visibleToInterns: link.visible_to_interns !== false })) : old?.links ?? [],
    // A task that keeps its title keeps its reminder.
    tasks: input.tasks ? input.tasks.map((task: Row) => ({ title: task.title, description: task.description, dayOffset: task.day, required: task.required !== false, reminderAfterDays: oldTasks.find(one => titleKey(one.title) === titleKey(task.title))?.reminderAfterDays ?? 1 })) : oldTasks,
  };
}
async function checkedItem(ctx: PlanContext, raw: ReturnType<typeof itemFrom>) {
  const known: Row[] = await ctx.collection("programs").find({ _id: { $in: raw.programIds } }, { projection: { _id: 1 } }).toArray(), unknown = raw.programIds.filter((id: string) => !known.some(row => row._id === id));
  if (unknown.length) missing(`There is no role ${unknown.join(", ")}.`);
  const skills: Skill[] = (await ctx.read("skill.list")).items, { value, errors } = readLibraryItem(raw, { skills, programIds: raw.programIds, limits: { maxTasks: 20, maxDurationDays: 120 }, requireRef: false });
  if (!value) throw invalid(`This library project can't be saved. ${errors.join(" ")}`);
  const { externalRef: _ref, requestId: _request, ...item } = value;
  return { item, skills, roles: await roleNames(ctx, item.programIds) };
}

type Assignment = { row: Row; people: Person[]; team: string; done: number };
async function assignmentOf(ctx: PlanContext, id: string): Promise<Assignment> {
  const row = await ctx.collection("project_assignments").findOne({ _id: id });
  if (!row) return missing(`There is no assignment ${id}. Use the project_assignments lookup.`);
  sameSide(ctx, row.scope);
  if (row.status !== "approving") refuse(`"${row.final?.name}" is already ${row.status}.`);
  if (row.approval?.leaseUntil && new Date(row.approval.leaseUntil) > ctx.now) refuse("This assignment is still being set up. Wait a minute and look again.");
  // Until its members are settled, a team's assignment goes to whoever is on the team when it runs.
  const team = row.final?.teamId && !row.approval?.members ? await ctx.collection("teams").findOne({ _id: row.final.teamId }) : null;
  const ids: string[] = row.approval?.members ?? team?.members ?? row.target?.applicationIds ?? [], left: Row[] = await ctx.collection("applications").find({ _id: { $in: ids } }, { projection: { _id: 1 } }).toArray();
  return { row, people: peopleOf(await applicationsFor(ctx, ids.filter(one => left.some(found => found._id === one)))), team: str(row.target?.teamName), done: Object.keys(row.approval?.taskResults ?? {}).length };
}
const stopped = (row: Row): CardField => ({ label: "Now", value: row.approval?.error ? `Stopped: ${row.approval.error.message}` : row.approval?.projectId ? "The project is made, its tasks aren't finished" : "Waiting to be set up" });
const newProjectEmails = (people: Person[]): CardField => ({ label: "Emails", value: `${plural(people.length, "\"new project\" email")}, once everything is set up. Each person also gets portal notifications about it` });

async function requestOf(ctx: PlanContext, id: string) {
  const request = await ctx.read("projectRequest.get", { id });
  sameSide(ctx, request.scope);
  const rows = await applicationsFor(ctx, [request.applicationId]);
  return { request: request as Row, people: peopleOf(rows), row: rows[0]! };
}
/** Open requests for these projects or people: everyone waiting, and those who asked themselves and so are told what happens. */
async function askedFor(ctx: PlanContext, where: Row): Promise<{ open: Person[]; interns: Person[] }> {
  const rows: Row[] = await ctx.collection("project_requests").find({ ...where, open: true, scope: ctx.scope }).toArray(), of = (list: Row[]) => list.map(row => ({ id: str(row.applicationId), name: str(row.internName) || "An intern" })).sort((a, b) => a.name.localeCompare(b.name));
  return { open: of(rows), interns: of(rows.filter(row => row.origin === "intern")) };
}
const requestText = (request: Row) => `${request.category?.label ?? "The Director chooses the category"}, ${request.lengthDays} days, ${request.connectionLabel}`;

const MODES: Record<string, string> = { off: "Off", suggest: "Suggests only, staff decide", auto: "Assigns matches at or above the score", all: "Assigns every suitable match" };
const setting = (value: Row) => `${MODES[value.mode]}${value.mode === "auto" ? ` (${value.threshold})` : ""}`;

export const PROJECT_CHANGES: Record<string, ChangeRule> = {
  // ---- The library ----
  add_library_project: {
    page: PAGE, title: "Add a library project", level: "approve", test: "scoped", repeat: "never",
    description: "Adds a ready-made project to the project library. Staff-written projects are approved at once, so they can be suggested or assigned. It assigns nobody by itself, unless project automation is on.",
    words: "create new template write idea",
    methods: ["library.save", "skill.list"], params: contentParams, required: ["title", "role_ids", "summary", "duration_days", "tasks"],
    async plan(input, ctx) {
      const { item, skills, roles } = await checkedItem(ctx, itemFrom(input, null)), automatic = ctx.scope === "real" && (await ctx.read("automation.get")).enabled;
      return { params: { item, ...testMode(ctx) }, title: `Add "${item.title}" to the project library`, fields: [...contentFields(item, skills, roles), { label: "Told", value: "Nobody" }], note: automatic ? "Automation is on, so matching interns can be given this project, and emailed, from its next run." : "It is approved straight away and can be suggested to interns." };
    },
    outcome: result => `"${result.title}" is in the library and approved. Its id is ${result.id}.`,
  },
  change_library_project: {
    page: PAGE, title: "Change a library project", level: "approve", test: "refuse", repeat: "never",
    description: "Changes a pending, approved or retired library project. Send only what changes; links and tasks are replaced as whole lists. Interns who already have the project keep their copy. It doesn't approve a pending one.",
    words: "edit update tasks plan title",
    methods: ["library.save", "library.get", "skill.list"], params: { library_project_id: libraryId, ...contentParams, solo: bool("true to make a team project one for a single intern.") }, required: ["library_project_id"],
    async plan(input, ctx) {
      const row = await libraryOf(ctx, input.library_project_id);
      if (!["pending", "approved", "retired"].includes(row.status)) refuse(`"${row.title}" is ${row.status}, so it can't be changed.`);
      if (input.solo && input.team) throw invalid("Send \"solo\" or \"team\", not both.");
      const { item, skills, roles } = await checkedItem(ctx, itemFrom(input, input.solo ? { ...row, mode: "solo" } : row)), before = contentFields({ plan: "", category: "", links: [], ...row }, skills, await roleNames(ctx, row.programIds)), after = contentFields(item, skills, roles);
      const changes = after.flatMap((field, index) => field.value === before[index]!.value ? [] : [{ label: `${field.label.replace(/ \(\d+\)$/, "")} now`, value: before[index]!.value }, { label: `${field.label.replace(/ \(\d+\)$/, "")} becomes`, value: field.value }]);
      if (!changes.length) refuse("The project is already like that.");
      return { params: { id: row._id, item }, detail: { status: row.status }, title: `Change the library project "${row.title}"`, fields: [{ label: "Project", value: `${origin(row)}, ${row.status}` }, ...changes, { label: "Told", value: "Nobody. Interns who already have this project keep their copy." }], ...(row.status === "approved" && (await ctx.read("automation.get")).enabled ? { note: "Automation is on, so interns it now suits can be given it, and emailed, from its next run." } : {}) };
    },
    outcome: result => `"${result.title}" is saved. It is ${result.status}.`,
  },
  approve_library_project: {
    page: PAGE, title: "Approve a library project", level: "approve", test: "refuse", repeat: "never",
    description: "Approves a pending project an agent wrote, so it can be suggested and assigned. Change it first with change_library_project if needed. For a project an intern is waiting for use approve_requested_project.",
    words: "accept review pending agent",
    methods: ["library.approve", "library.get", "skill.list"], params: { library_project_id: libraryId }, required: ["library_project_id"],
    async plan(input, ctx) {
      const row = await pendingOf(ctx, input.library_project_id), asked = await askedFor(ctx, { libraryId: input.library_project_id }), automatic = (await ctx.read("automation.get")).enabled, skills: Skill[] = (await ctx.read("skill.list")).items;
      return { params: { id: row._id }, detail: { title: row.title }, title: `Approve the library project "${row.title}"`, fields: [{ label: "Project", value: origin(row) }, ...contentFields({ plan: "", category: "", links: [], ...row }, skills, await roleNames(ctx, row.programIds)), ...(asked.open.length ? [{ label: "Waiting for it", value: `${names(asked.open)}. Approving it here doesn't give it to them: approve_requested_project does both` }] : []), { label: "Told", value: "The agent that wrote it can see the decision. Nobody is emailed." }], ...(automatic ? { note: "Automation is on, so matching interns can be given this project, and emailed, from its next run." } : {}) };
    },
    outcome: (_result, plan) => `"${plan.detail!.title}" is approved.`,
  },
  reject_library_project: {
    page: PAGE, title: "Reject a library project", level: "approve", test: "refuse", repeat: "never",
    description: "Rejects a pending project an agent wrote. The agent reads the reason and uses it for its next one. A rejected project is deleted after a while and can't be approved later.",
    words: "decline turn down review pending agent",
    methods: ["library.reject", "library.get"], params: { library_project_id: libraryId, reason: text(300, "What to do better, 3 to 300 characters. The agent reads it.") }, required: ["library_project_id", "reason"],
    async plan(input, ctx) {
      const row = await pendingOf(ctx, input.library_project_id), asked = await askedFor(ctx, { libraryId: input.library_project_id }), why = str(input.reason).replace(/\s+/g, " ");
      if (why.length < 3) throw invalid("\"reason\" must be at least 3 characters.");
      return { params: { id: row._id, reason: why }, detail: { title: row.title }, title: `Reject the library project "${row.title}"`, fields: [{ label: "Project", value: origin(row) }, { label: "Summary", value: row.summary }, { label: "Reason", value: why }, { label: "Told", value: `The agent that wrote it sees the reason. ${asked.interns.length ? `${names(asked.interns)} asked for it, and gets the portal notification "Your project suggestion wasn't approved" and a line in their assistant chat. ` : ""}Nobody is emailed.` }, ...(asked.open.length ? [{ label: "Requests closed with it", value: names(asked.open) }] : [])], note: `This can't be undone.` };
    },
    outcome: (_result, plan) => `"${plan.detail!.title}" is rejected.`,
  },
  retire_library_project: {
    page: PAGE, title: "Retire a library project", level: "now", test: "refuse", repeat: "never",
    description: "Takes an approved project out of suggestions, so nobody new is given it. Interns who have it aren't affected. restore_library_project puts it back.",
    words: "archive hide stop remove",
    methods: ["library.retire", "library.get"], params: { library_project_id: libraryId }, required: ["library_project_id"],
    async plan(input, ctx) {
      const row = await libraryOf(ctx, input.library_project_id);
      if (row.status !== "approved") refuse(`"${row.title}" is ${row.status}. Only an approved project can be retired.`);
      const waiting = (await askedFor(ctx, { libraryId: row._id })).open;
      if (waiting.length) refuse(`"${row.title}" was written for ${names(waiting)}, who is still waiting for it, and retiring it would close their request for good. Use approve_requested_project or cancel_project_request first.`);
      return { params: { id: row._id }, detail: { title: row.title }, title: `Retire "${row.title}"`, fields: [{ label: "Now", value: "Approved" }, { label: "Becomes", value: "Retired, not suggested any more" }] };
    },
    outcome: (_result, plan) => `"${plan.detail!.title}" is retired. Before, it was approved. restore_library_project puts it back.`,
  },
  restore_library_project: {
    page: PAGE, title: "Restore a library project", level: "approve", test: "refuse", repeat: "never",
    description: "Puts a retired project back in the library as approved, so it can be suggested and assigned again.",
    words: "unretire bring back undo",
    methods: ["library.restore", "library.get", "automation.get"], params: { library_project_id: libraryId }, required: ["library_project_id"],
    async plan(input, ctx) {
      const row = await libraryOf(ctx, input.library_project_id), automatic = (await ctx.read("automation.get")).enabled;
      if (row.status !== "retired") refuse(`"${row.title}" is ${row.status}. Only a retired project can be restored.`);
      return { params: { id: row._id }, detail: { title: row.title }, title: `Restore "${row.title}"`, fields: [{ label: "Now", value: "Retired" }, { label: "Becomes", value: "Approved, suggested again" }, { label: "Emails", value: automatic ? "None now. Automation is on, so matching interns can be given it, and emailed, from its next run" : "None" }] };
    },
    outcome: (_result, plan) => `"${plan.detail!.title}" is approved again.`,
  },

  // ---- Skills ----
  add_skill: {
    page: "Project library → Skills", title: "Add a skill", level: "approve", test: "refuse", repeat: "key",
    description: "Adds a skill to the standard list that interns, resumes and library projects are matched with (admins only).",
    words: "new technology tag alias",
    methods: ["skill.save", "skill.list"], params: { name: text(40), also_called: { type: "list", of: text(40), max: 20, min: 0, about: "Other spellings people write." }, role_ids: { type: "list", of: id(), max: 20, min: 0, about: "Ids of the roles it is for. Leave out for every role." } }, required: ["name"],
    async plan(input, ctx) {
      const item = { slug: skillSlug(input.name), name: str(input.name).replace(/\s+/g, " "), aliases: input.also_called ?? [], programIds: input.role_ids ?? [], active: true }, { items } = await ctx.read("skill.list");
      if (!item.slug) throw invalid("\"name\" needs letters or numbers.");
      const same = (items as Skill[]).find(skill => skill.slug === item.slug);
      if (same) refuse(`${same.name} is already on the list${same.active ? "" : ", but retired. Restore it with archive_skill"}.`);
      noClash(items, item);
      return { params: item, title: `Add the skill ${item.name}`, fields: [{ label: "Also called", value: item.aliases.join(", ") || "Nothing else" }, { label: "Roles", value: item.programIds.length ? await rolesShown(ctx, item.programIds) : "Every role" }, { label: "Effect", value: "Interns who list it are matched with it, and library projects can ask for it" }] };
    },
    outcome: result => `${result.name} is on the skill list. Its slug is ${result.slug}.`,
  },
  change_skill: {
    page: "Project library → Skills", title: "Change a skill", level: "approve", test: "refuse", repeat: "key",
    description: "Changes a skill's name, other spellings or roles (admins only). Lists are replaced whole. It changes how interns are matched with projects.",
    words: "rename alias edit",
    methods: ["skill.save", "skill.list"], params: { skill: id("The skill's slug, from the skill_list lookup."), name: text(40), also_called: { type: "list", of: text(40), max: 20, min: 0, about: "The full new list of other spellings." }, role_ids: { type: "list", of: id(), max: 20, min: 0, about: "The full new list of role ids. Empty for every role." } }, required: ["skill"],
    async plan(input, ctx) {
      const { items } = await ctx.read("skill.list"), old = skillOf(items, input.skill), next = { slug: old.slug, name: input.name ? str(input.name).replace(/\s+/g, " ") : old.name, aliases: input.also_called ?? old.aliases, programIds: input.role_ids ?? old.programIds, active: old.active };
      noClash(items, next);
      const roles = async (ids: string[]) => ids.length ? rolesShown(ctx, ids) : "Every role";
      const pairs = [["Name", old.name, next.name], ["Also called", old.aliases.join(", ") || "Nothing else", next.aliases.join(", ") || "Nothing else"], ["Roles", await roles(old.programIds), await roles(next.programIds)]].filter(([, from, to]) => from !== to);
      if (!pairs.length) refuse("The skill is already like that.");
      return { params: next, title: `Change the skill ${old.name}`, fields: [...pairs.map(([label, from, to]) => ({ label: label!, value: `${from} → ${to}` })), { label: "Effect", value: "Matching uses this from now on" }] };
    },
    outcome: result => `${result.name} is saved.`,
  },
  archive_skill: {
    page: "Project library → Skills", title: "Retire or restore a skill", level: "approve", test: "refuse", repeat: "key",
    description: "Retires a skill, so it is no longer used for matching or allowed in new library projects, or puts it back (admins only).",
    words: "remove delete hide unarchive",
    methods: ["skill.archive", "skill.list"], params: { skill: id("The skill's slug, from the skill_list lookup."), retired: bool("true to retire (default), false to restore.") }, required: ["skill"],
    async plan(input, ctx) {
      const { items } = await ctx.read("skill.list"), old = skillOf(items, input.skill), active = input.retired === false;
      if (old.active === active) refuse(`${old.name} is already ${active ? "in use" : "retired"}.`);
      const used = await ctx.collection("project_library").countDocuments({ scope: "real", status: { $in: ["pending", "approved"] }, $or: [{ "skills.required": old.slug }, { "skills.nice": old.slug }] });
      return { params: { slug: old.slug, active }, detail: { name: old.name }, title: `${active ? "Restore" : "Retire"} the skill ${old.name}`, fields: [{ label: "Now", value: old.active ? "In use" : "Retired" }, { label: "Becomes", value: active ? "In use" : "Retired. It stops counting in matches" }, { label: "Library projects that ask for it", value: `${used}${used && !active ? ". The ones waiting for review can't be approved, and none can be edited, until this skill is taken off them" : ""}` }] };
    },
    outcome: (result, plan) => `${plan.detail!.name} is ${result.active ? "in use again" : "retired. archive_skill with retired false puts it back"}.`,
  },

  // ---- Assignments ----
  assign_library_projects: {
    page: PAGE, title: "Assign library projects", level: "approve", test: "people", repeat: "never", group: true,
    description: "Gives approved library projects to interns or teams: the portal creates each project with its tasks and emails each person once. Pairs that don't suit (dates, skills, already on a project) are skipped and named.",
    words: "give start project suggestion approve needing work",
    methods: ["assignment.approve"],
    params: { assignments: listOf({ type: "object", fields: { library_project_id: libraryId, application_id: id("The intern's application_id. Give this or team_id."), team_id: id("The team's id, for the whole team.") }, required: ["library_project_id"] }, 50) }, required: ["assignments"],
    async plan(input, ctx) {
      const items: Row[] = [], lines: CardField[] = [], chosen = new Map<string, Person>(), teams = new Set<string>(), labels: string[] = [];
      for (const pair of input.assignments as Row[]) {
        if (Boolean(pair.application_id) === Boolean(pair.team_id)) throw invalid("Each assignment needs \"application_id\" or \"team_id\", not both.");
        const row = await libraryOf(ctx, pair.library_project_id), shown = `${row.title}, ${row.durationDays} days, ${plural((row.tasks ?? []).length, "task")}`;
        if (row.status !== "approved") refuse(`"${row.title}" is ${row.status}. Only an approved library project can be assigned.`);
        const { people, label } = await targetOf(ctx, pair);
        const twice = people.find(person => chosen.has(person.id));
        if (twice) refuse(`${twice.name} is listed twice. Give one project at a time.`);
        for (const person of people) chosen.set(person.id, person);
        if (pair.team_id) teams.add(pair.team_id);
        items.push(pair.team_id ? { libraryId: row._id, teamId: pair.team_id } : { libraryId: row._id, applicationIds: [pair.application_id] });
        lines.push({ label, value: shown }); labels.push(label);
      }
      const people = [...chosen.values()], asked = await askedFor(ctx, { applicationId: { $in: people.map(person => person.id) } });
      return { params: { items }, people, ...(teams.size ? { records: [...teams].map(id => ({ kind: "team" as const, id })) } : {}), detail: { labels }, title: items.length === 1 ? `Assign a project to ${labels[0]}` : `Assign ${items.length} library projects`, fields: [everyone(people), ...lines, { label: "In the portal", value: `${plural(items.length, "project")} with all tasks and due dates, created in your name` }, newProjectEmails(people), ...(asked.open.length ? [{ label: "Requests closed with it", value: `The project asked for ${names(asked.open)} is no longer needed, so that request is cancelled${asked.interns.length ? `. ${names(asked.interns)} asked for it, and gets a portal notification that it was closed` : ""}` }] : [])], note: "Dates are worked out from today and each internship. A pair that no longer suits is skipped." };
    },
    outcome: (result, plan) => `${plural(result.started, "assignment")} started. The projects and tasks are ready in a minute or two, then the emails go out.${result.skipped ? ` ${result.skipped} skipped. ${(result.results as Row[]).map((row, index) => row.status === "skipped" ? `${plan.detail!.labels[index]}: ${row.reason}` : "").filter(Boolean).join(" ")}` : ""}`,
  },
  dismiss_project_suggestion: {
    page: PAGE, title: "Dismiss a project suggestion", level: "approve", test: "people", repeat: "key", group: true,
    description: "Stops a library project from being suggested, or assigned automatically, to one intern or team. It can't be undone from here, but the project can still be assigned by name.",
    words: "not suitable hide skip decline",
    methods: ["assignment.dismiss"], params: { library_project_id: libraryId, application_id: id("The intern's application_id. Give this or team_id."), team_id: id("The team's id."), reason: text(200) }, required: ["library_project_id"],
    async plan(input, ctx) {
      if (Boolean(input.application_id) === Boolean(input.team_id)) throw invalid("Give \"application_id\" or \"team_id\", not both.");
      const row = await libraryOf(ctx, input.library_project_id), { people, label } = await targetOf(ctx, input), key = input.team_id ?? input.application_id;
      if (await ctx.collection("assignment_dismissals").findOne({ _id: `${row._id}:${key}` })) refuse(`"${row.title}" is already dismissed for ${label}.`);
      return { params: { libraryId: row._id, ...(input.team_id ? { teamId: key } : { applicationId: key }), reason: input.reason ?? "" }, people, ...(input.team_id ? { records: [{ kind: "team" as const, id: key }] } : {}), detail: { title: row.title, label }, title: `Stop suggesting "${row.title}" for ${label}`, fields: [everyone(people), { label: "Project", value: row.title }, ...(input.reason ? [{ label: "Reason", value: input.reason }] : []), { label: "Told", value: "Nobody" }], note: "There is no way to undo a dismissal in the portal." };
    },
    outcome: (_result, plan) => `"${plan.detail!.title}" is no longer suggested for ${plan.detail!.label}.`,
  },
  retry_assignment: {
    page: PAGE, title: "Try a stopped assignment again", level: "approve", test: "people", repeat: "never", group: true,
    description: "Continues an assignment you started that stopped with an error. For one someone else started an admin uses take_over_assignment.",
    words: "resume error failed stuck",
    methods: ["assignment.retry"], params: { assignment_id: assignmentId }, required: ["assignment_id"],
    async plan(input, ctx) {
      const { row, people, team, done } = await assignmentOf(ctx, input.assignment_id);
      if (row.approval?.runAs !== ctx.actor.id) refuse(`${row.approval?.claimedByName || "Someone else"} started this one. An admin can take it over with take_over_assignment.`);
      return { params: { id: row._id }, people, title: `Try "${row.final.name}" again`, fields: [everyone(people), ...(team ? [{ label: "Team", value: team }] : []), stopped(row), { label: "What happens", value: `The portal carries on from where it stopped. ${done} of ${plural(row.final.tasks.length, "task")} are done` }, newProjectEmails(people)] };
    },
    outcome: () => "The assignment is running again. Look at it in a minute or two.",
  },
  take_over_assignment: {
    page: PAGE, title: "Take over a stopped assignment", level: "approve", test: "people", repeat: "never", group: true,
    description: "Continues an assignment someone else started, in your name (admins only). Use it when that person can't, for example because their access changed.",
    words: "resume admin stuck failed error",
    methods: ["assignment.takeOver"], params: { assignment_id: assignmentId }, required: ["assignment_id"],
    async plan(input, ctx) {
      const { row, people, team, done } = await assignmentOf(ctx, input.assignment_id);
      if (row.approval?.runAs === ctx.actor.id) refuse("You started this one. Use retry_assignment.");
      return { params: { id: row._id }, people, title: `Take over "${row.final.name}"`, fields: [everyone(people), ...(team ? [{ label: "Team", value: team }] : []), { label: "Started by", value: row.approval?.claimedByName || "Someone else" }, stopped(row), { label: "What happens", value: `The portal carries on from where it stopped, in your name. ${done} of ${plural(row.final.tasks.length, "task")} are done` }, newProjectEmails(people)] };
    },
    outcome: () => "The assignment is running again in your name. Look at it in a minute or two.",
  },
  finish_assignment_without_tasks: {
    page: PAGE, title: "Finish an assignment without the rest", level: "approve", test: "people", repeat: "never",
    description: "Ends a stopped assignment whose project exists, leaving out the tasks that weren't made (admins only). The interns are then emailed about their project. Missing tasks can be added by hand.",
    words: "skip tasks complete stuck",
    methods: ["assignment.finishWithout"], params: { assignment_id: assignmentId }, required: ["assignment_id"],
    async plan(input, ctx) {
      const { row, people, team } = await assignmentOf(ctx, input.assignment_id), left = (row.final.tasks as Row[]).filter(task => !row.approval?.taskResults?.[task.index]);
      if (!row.approval?.projectId) refuse("No project was made yet. Cancel the assignment instead.");
      const members: string[] = row.approval.members ?? [], told = people.filter(person => members.includes(person.id));
      return { params: { id: row._id }, people, title: `Finish "${row.final.name}" as it is`, fields: [everyone(people), ...(team ? [{ label: "Team", value: team }] : []), stopped(row), { label: `Left out (${left.length})`, value: left.map(task => task.title).join(", ") || "Nothing" }, told.length ? { ...newProjectEmails(told) } : { label: "Emails", value: "None" }], note: "This can't be undone, but tasks can be added by hand." };
    },
    outcome: result => `The assignment is finished.${result.skippedTasks ? ` ${plural(result.skippedTasks, "task")} left out.` : ""}`,
  },
  cancel_assignment: {
    page: PAGE, title: "Cancel a stopped assignment", level: "approve", test: "people", repeat: "never",
    description: "Cancels an assignment that stopped before its project was made (admins only). The person can then be given another project. Once the project exists use retry_assignment or finish_assignment_without_tasks.",
    words: "stop undo stuck",
    methods: ["assignment.cancel"], params: { assignment_id: assignmentId, reason: text(300) }, required: ["assignment_id"],
    async plan(input, ctx) {
      const { row, people, team } = await assignmentOf(ctx, input.assignment_id);
      if (row.approval?.projectId) refuse("The project already exists. Try it again, or finish it without the remaining tasks.");
      return { params: { id: row._id, ...(input.reason ? { reason: input.reason } : {}) }, people, detail: { name: row.final.name }, title: `Cancel assigning "${row.final.name}"`, fields: [everyone(people), ...(team ? [{ label: "Team", value: team }] : []), stopped(row), { label: "Becomes", value: "Cancelled. They can be given another project" }, ...(input.reason ? [{ label: "Reason", value: input.reason }] : []), { label: "Told", value: "Nobody" }] };
    },
    outcome: (_result, plan) => `Assigning "${plan.detail!.name}" is cancelled.`,
  },

  // ---- Automation ----
  turn_on_project_automation: {
    page: AUTOMATION, title: "Turn on project automation", level: "typed", test: "refuse", repeat: "key", group: true,
    description: "Lets the portal assign library projects by itself, on a schedule, to interns who need work, in the name of one staff member. Each person is emailed. Who gets what follows the automation settings.",
    words: "automatic auto assign enable",
    methods: ["automation.save", "automation.get", "automation.staffOptions"], params: { run_as: text(120, "Name of the staff member projects are assigned under. Only needed when nobody is chosen yet, or to change it.") },
    async plan(input, ctx) {
      const now = await ctx.read("automation.get");
      if (now.enabled) refuse("Project automation is already on.");
      if (!input.run_as && !now.runAs) refuse("Choose whose name projects are assigned under: an admin, or someone who can manage projects and tasks.");
      const person = input.run_as ? await runAs(ctx, input.run_as) : now.runAs, people = await needWork(ctx);
      return { ...(people.length ? { people } : {}), params: { settings: { enabled: true, ...(input.run_as ? { runAs: person.id } : {}) } }, phrase: "turn on", title: "Turn on project automation", fields: [{ label: "In the name of", value: person.name }, { label: "Every role", value: setting(now.defaults) }, { label: "Different for", value: overrides(now) }, { label: "At most", value: `${plural(now.maxPerSweep, "assignment")} each run` }, workLine(people), { label: "Emails", value: "One \"new project\" email to each intern who is given a project" }] };
    },
    outcome: () => "Project automation is on. Its next run assigns projects.",
  },
  turn_off_project_automation: {
    page: AUTOMATION, title: "Turn off project automation", level: "approve", test: "refuse", repeat: "key",
    description: "Stops the portal from assigning library projects by itself. Projects already assigned stay.",
    words: "automatic auto assign disable stop",
    methods: ["automation.save", "automation.get"], params: {},
    async plan(_input, ctx) {
      const now = await ctx.read("automation.get");
      if (!now.enabled) refuse("Project automation is already off.");
      return { params: { settings: { enabled: false } }, title: "Turn off project automation", fields: [{ label: "Now", value: `On, in the name of ${now.runAs?.name ?? "nobody"}` }, { label: "Becomes", value: "Off. Staff assign projects themselves" }, { label: "Told", value: "Nobody" }] };
    },
    outcome: () => "Project automation is off.",
  },
  set_automation_mode: {
    page: AUTOMATION, title: "Choose what automation assigns", level: "typed", test: "refuse", repeat: "key", group: true,
    description: "Sets whether automation is off, only suggests, assigns good matches, or assigns every suitable match: for every role, or differently for one role. The score is 0 to 100.",
    words: "threshold score role override suggest",
    methods: ["automation.save", "automation.get"], params: { role_id: { ...roleId, about: "Only for one role: its id, from the project_automation lookup. Leave out for the setting every role follows." } as FieldSpec, mode: oneOf(["off", "suggest", "auto", "all", "same_as_others"], "\"auto\" assigns at or above the score, \"all\" every suitable match. \"same_as_others\" removes a role's own setting."), min_score: { type: "int", min: 0, max: 100, about: "For \"auto\"." } }, required: ["mode"],
    async plan(input, ctx) {
      const now = await ctx.read("automation.get"), role: Row | null = input.role_id ? now.roles.find((row: Row) => row.id === input.role_id) ?? missing(`There is no role ${input.role_id}. The project_automation lookup lists them.`) : null;
      if (input.mode === "same_as_others" && !role?.override) refuse(role ? `${role.name} already follows the setting for every role.` : "\"same_as_others\" is only for one role.");
      const old: Row = role ? role.effective : now.defaults, next: Row = input.mode === "same_as_others" ? now.defaults : { mode: input.mode, threshold: input.min_score ?? old.threshold }, own = Object.fromEntries(now.roles.filter((row: Row) => row.override).map((row: Row) => [row.id, row.override]));
      if (input.mode !== "same_as_others" && setting(old) === setting(next) && old.threshold === next.threshold && (!role || role.override)) refuse("Automation is already set like that.");
      const { [role?.id ?? ""]: _old, ...others } = own, following = now.roles.filter((row: Row) => !row.override).map((row: Row) => row.name), people = now.enabled ? await needWork(ctx, role?.id) : [];
      return { ...(people.length ? { people } : {}), params: { settings: role ? { roles: input.mode === "same_as_others" ? others : { ...own, [role.id]: next } } : { defaults: next } }, phrase: role?.name ?? "every role", title: `Set automation for ${role?.name ?? "every role"}`, fields: [{ label: "For", value: role ? role.name : `Every role without its own setting: ${following.join(", ") || "none"}` }, { label: "Now", value: setting(old) }, { label: "Becomes", value: setting(next) }, { label: "Automation", value: now.enabled ? "On, so this counts from the next run. Each intern given a project is emailed" : "Off, so nothing is assigned yet" }, ...(now.enabled ? [workLine(people)] : [])] };
    },
    outcome: () => "The automation setting is saved.",
  },
  change_automation_settings: {
    page: AUTOMATION, title: "Change automation's other settings", level: "approve", test: "refuse", repeat: "key", group: true,
    description: "Changes whose name automation assigns under, how many it assigns in one run, and whether staff get the daily summary email. What it assigns is set with set_automation_mode.",
    words: "run as limit daily summary email",
    methods: ["automation.save", "automation.get", "automation.staffOptions"], params: { run_as: text(120, "Name of the staff member."), max_per_run: { type: "int", min: 1, max: 100 }, daily_summary: bool("Email staff who manage projects a summary each working day.") },
    async plan(input, ctx) {
      const now = await ctx.read("automation.get"), person = input.run_as ? await runAs(ctx, input.run_as) : null;
      const pairs = [person && person.id !== now.runAs?.id && ["In the name of", now.runAs?.name ?? "Nobody", person.name], input.max_per_run !== undefined && input.max_per_run !== now.maxPerSweep && ["At most each run", String(now.maxPerSweep), String(input.max_per_run)], input.daily_summary !== undefined && input.daily_summary !== now.summary && ["Daily summary email to staff", now.summary ? "On" : "Off", input.daily_summary ? "On" : "Off"]].filter(Boolean) as string[][];
      if (!pairs.length) refuse("Nothing would change. Say what to set.");
      // A new name starts a paused automation again, which is as big a step as turning it on.
      if (person && now.enabled && now.lastSweep?.paused) refuse(`Automation is on but paused: ${now.lastSweep.paused} A new name would start it again. Turn it off with turn_off_project_automation, then on with turn_on_project_automation and the new name.`);
      const people = now.enabled && (person || input.max_per_run !== undefined) ? await needWork(ctx) : [];
      return { ...(people.length ? { people } : {}), params: { settings: { ...(person ? { runAs: person.id } : {}), ...(input.max_per_run === undefined ? {} : { maxPerSweep: input.max_per_run }), ...(input.daily_summary === undefined ? {} : { summary: input.daily_summary }) } }, title: "Change project automation settings", fields: [...pairs.map(([label, from, to]) => ({ label: label!, value: `${from} → ${to}` })), { label: "Automation", value: now.enabled ? "On" : "Off" }, ...(people.length ? [workLine(people), { label: "Emails", value: "One \"new project\" email to each intern who is given a project, as now" }] : [])] };
    },
    outcome: () => "The automation settings are saved.",
  },
  run_automation_now: {
    page: AUTOMATION, title: "Run project automation now", level: "typed", test: "refuse", repeat: "never", group: true,
    description: "Runs project automation once now instead of waiting for its next run. It assigns library projects to interns who need work, by the automation settings, and each of them is emailed.",
    words: "sweep start assign everyone",
    methods: ["automation.runNow", "automation.get"], params: {},
    async plan(_input, ctx) {
      const now = await ctx.read("automation.get");
      if (!now.enabled) refuse("Project automation is off. Turn it on first with turn_on_project_automation.");
      const people = await needWork(ctx);
      return { params: {}, ...(people.length ? { people } : {}), phrase: "run", title: "Run project automation now", fields: [{ label: "In the name of", value: now.runAs?.name ?? "Nobody" }, workLine(people), { label: "At most", value: plural(now.maxPerSweep, "assignment") }, { label: "Every role", value: setting(now.defaults) }, { label: "Different for", value: overrides(now) }, { label: "Emails", value: "One \"new project\" email to each intern who is given a project" }] };
    },
    outcome: result => result.status === "done" ? `${plural(result.assigned, "project")} being assigned. ${result.needWork} needed work${result.belowThreshold ? `, ${result.belowThreshold} are below the score` : ""}${result.noMatch ? `, ${result.noMatch} have no suitable project` : ""}.` : result.status === "busy" ? "Automation is already running." : result.status === "paused" ? `Nothing was assigned: ${result.paused}` : "Nothing was assigned: automation is off.",
  },

  // ---- Projects written on request ----
  request_project: {
    page: REQUESTS, title: "Ask for a project for an intern", level: "approve", test: "people", repeat: "never",
    description: "Asks the research agents to write a project for one intern. Staff review it before the intern gets it. project_request_options gives the categories, the possible length and whether the intern can have one.",
    words: "on-demand custom paperclip agent write new",
    methods: ["projectRequest.create", "projectRequest.options"], params: { application_id: applicationId, category_id: categoryId, length_days: { type: "int", min: 7, max: 120, about: "Default: what the portal suggests for them." } }, required: ["application_id", "category_id"],
    async plan(input, ctx) {
      const rows = await applicationsFor(ctx, [input.application_id]), options = await ctx.read("projectRequest.options", { applicationId: rows[0]!.id }), people = peopleOf(rows);
      if (!options.eligible) refuse(`${rows[0]!.name} can't get a requested project now. ${options.why}`);
      const group = options.groups.find((row: Row) => row.categories.some((category: Row) => category.id === input.category_id)), category = group?.categories.find((row: Row) => row.id === input.category_id);
      if (!group) return missing("That category isn't for this intern's role. The project_request_options lookup lists them.");
      if (!group.connected) refuse(`${group.label}: ${group.why}`);
      const length = input.length_days ?? options.length.default;
      if (length < options.length.min || length > options.length.max) refuse(`Choose ${options.length.min} to ${options.length.max} days for ${rows[0]!.name}.`);
      return { params: { applicationId: rows[0]!.id, categoryId: category.id, lengthDays: length, ...testMode(ctx) }, people, detail: { name: rows[0]!.name }, title: `Ask for a project for ${rows[0]!.name}`, fields: [everyone(people), { label: "Category", value: `${category.label}${category.leadName ? `, led by ${category.leadName}` : ""}` }, { label: "Program", value: group.label }, { label: "Length", value: `${length} days` }, { label: "Sent to the agents", value: `Their role, ${options.brief.schedule === "part_time" ? "part-time" : "full-time"} schedule, days left and skills (${options.brief.skills.map((skill: Row) => skill.name).join(", ") || "none listed"}). No name or email` }, { label: "Emails", value: ctx.scope === "test" ? "None" : "One to you when the project is ready or if it fails. The intern isn't told" }] };
    },
    outcome: (result, plan) => `The project for ${plan.detail!.name} is asked for. Request id: ${result.id}.`,
  },
  cancel_project_request: {
    page: REQUESTS, title: "Cancel a project request", level: "approve", test: "people", repeat: "never",
    description: "Cancels an open request for a project. If the intern asked for it themselves, they are told in their portal.",
    words: "stop withdraw paperclip",
    methods: ["projectRequest.cancel", "projectRequest.get"], params: { request_id: requestId, reason: text(300, "For the staff history.") }, required: ["request_id"],
    async plan(input, ctx) {
      const { request, people, row } = await requestOf(ctx, input.request_id);
      if (["assigned", "rejected", "failed", "cancelled"].includes(request.status)) refuse(`This request is already ${request.status}.`);
      return { params: { id: request.id, ...(input.reason ? { reason: input.reason } : {}) }, people, detail: { name: row.name }, title: `Cancel the project request for ${row.name}`, fields: [everyone(people), { label: "Request", value: requestText(request) }, { label: "Now", value: request.status }, { label: "Becomes", value: "Cancelled. A new one can be asked for" }, ...(input.reason ? [{ label: "Reason", value: input.reason }] : []), { label: "Told", value: request.origin === "intern" ? "The intern asked for it, so they get a portal notification and a line in their assistant chat" : "Nobody" }] };
    },
    outcome: (_result, plan) => `The request for ${plan.detail!.name} is cancelled.`,
  },
  retry_project_request: {
    page: REQUESTS, title: "Send a project request again", level: "approve", test: "people", repeat: "never",
    description: "Sends a failed or stalled project request to the research agents again.",
    words: "resend stuck paperclip error",
    methods: ["projectRequest.retry", "projectRequest.get"], params: { request_id: requestId }, required: ["request_id"],
    async plan(input, ctx) {
      const { request, people, row } = await requestOf(ctx, input.request_id);
      if (!["failed", "stalled"].includes(request.status)) refuse(`This request is ${request.status}. Only a failed or stalled one can be sent again.`);
      return { params: { id: request.id }, people, detail: { name: row.name }, title: `Send the request for ${row.name} again`, fields: [everyone(people), { label: "Request", value: requestText(request) }, { label: "Now", value: `${request.status}${request.lastError ? `: ${request.lastError}` : ""}` }, { label: "What happens", value: "The research agents are asked again within seconds" }, { label: "Emails", value: ctx.scope === "test" ? "None" : request.origin === "staff" ? "One to whoever asked for it when the project is ready or if it fails again" : request.origin === "intern" ? "None. The intern asked for it, so they get a portal notification when it is ready or fails" : "None" }] };
    },
    outcome: (_result, plan) => `The request for ${plan.detail!.name} is sent again.`,
  },
  approve_requested_project: {
    page: REQUESTS, title: "Approve and assign a requested project", level: "approve", test: "people", repeat: "never",
    description: "Approves the project written for an intern's request and gives it to that intern, with its tasks. Only for a request that is ready. Read it first with the library_project lookup, and change it with change_library_project.",
    words: "accept review ready give paperclip",
    methods: ["projectRequest.approveAndAssign", "projectRequest.get", "library.get"], params: { request_id: requestId }, required: ["request_id"],
    async plan(input, ctx) {
      const { request, people, row } = await requestOf(ctx, input.request_id);
      if (request.status !== "ready" || !request.libraryId) refuse(`This request is ${request.status}. Only a ready project can be approved and assigned.`);
      const item = await libraryOf(ctx, request.libraryId), skills: Skill[] = (await ctx.read("skill.list")).items;
      if (!["pending", "approved"].includes(item.status)) refuse(`The requested project is ${item.status}.`);
      return { params: { id: request.id }, people, detail: { name: row.name }, title: `Give ${row.name} "${item.title}"`, fields: [everyone(people), { label: "Request", value: requestText(request) }, ...contentFields({ plan: "", category: "", links: [], ...item }, skills, await roleNames(ctx, item.programIds)), { label: "In the portal", value: "The library project is approved, and the project with its tasks is created in your name" }, newProjectEmails(people), ...(item.status === "pending" && (await ctx.read("automation.get")).enabled ? [{ label: "Automation", value: "On, so other matching interns can be given this library project too" }] : []), ...(request.origin === "intern" ? [{ label: "Also told", value: "They asked for it, so they get one more portal notification and a line in their assistant chat" }] : [])] };
    },
    outcome: (result, plan) => result.assigned ? `The project is approved and being set up for ${plan.detail!.name}. They are emailed when it is ready.` : `The project is approved, but it couldn't be given to ${plan.detail!.name}: ${result.reason}`,
  },

  // ---- Settings for requests ----
  add_request_category: {
    page: "Project library → Request setup", title: "Add a project request category", level: "approve", test: "refuse", repeat: "never",
    description: "Adds a research category staff and interns can choose when asking for a project (admins only). It must match a lead agent that exists in the research program.",
    words: "paperclip lead new area",
    methods: ["requestSetup.saveCategory", "requestSetup.get"], params: { program_id: id("id of the research program (connection), from the project_request_setup lookup."), name: text(60), lead_agent: text(80, "The lead agent's exact name."), description: text(300), position: { type: "int", min: 0, max: 100, about: "Order in the list. Default 50." } }, required: ["program_id", "name", "lead_agent"],
    async plan(input, ctx) {
      const { connections } = await ctx.read("requestSetup.get"), program: Row = connections.find((row: Row) => row.id === input.program_id) ?? missing(`There is no research program ${input.program_id}. The project_request_setup lookup lists them.`);
      if (program.categories.some((row: Row) => row.label.toLowerCase() === input.name.toLowerCase())) refuse(`${program.label} already has a category called ${input.name}.`);
      if (input.name.length < 3 || input.lead_agent.length < 3) throw invalid("The name and the lead agent need at least 3 characters.");
      const category = { connectionId: program.id, label: input.name, leadName: input.lead_agent, description: input.description ?? "", enabled: true, order: input.position ?? 50 };
      return { params: { category }, detail: { name: input.name }, title: `Add the category ${input.name}`, fields: [{ label: "Program", value: program.label }, { label: "Lead agent", value: category.leadName }, { label: "Description", value: category.description || "None" }, { label: "Position", value: String(category.order) }, { label: "Effect", value: "Staff can choose it at once, and so can interns when they may ask for projects" }] };
    },
    outcome: (_result, plan) => `The category ${plan.detail!.name} is added.`,
  },
  change_request_category: {
    page: "Project library → Request setup", title: "Change a project request category", level: "approve", test: "refuse", repeat: "never",
    description: "Changes a research category's name, lead agent, description or position, or turns it on or off (admins only). Requests already made keep what they had.",
    words: "paperclip lead edit disable area",
    methods: ["requestSetup.saveCategory", "requestSetup.get"], params: { category_id: categoryId, name: text(60), lead_agent: text(80, "The lead agent's exact name."), description: text(300), position: { type: "int", min: 0, max: 100 }, on: bool("Whether it can be chosen.") }, required: ["category_id"],
    async plan(input, ctx) {
      const { connections } = await ctx.read("requestSetup.get"), program: Row | undefined = connections.find((row: Row) => row.categories.some((one: Row) => one.id === input.category_id)), old: Row | undefined = program?.categories.find((one: Row) => one.id === input.category_id);
      if (!program || !old) return missing("There is no such category. The project_request_setup lookup lists them.");
      const next = { id: old.id, connectionId: program.id, label: input.name ?? old.label, leadName: input.lead_agent ?? old.leadName, description: input.description ?? old.description ?? "", enabled: input.on ?? old.enabled, order: input.position ?? old.order };
      if (next.label.length < 3 || next.leadName.length < 3) throw invalid("The name and the lead agent need at least 3 characters.");
      const pairs = [["Name", old.label, next.label], ["Lead agent", old.leadName, next.leadName], ["Description", old.description || "None", next.description || "None"], ["Position", String(old.order), String(next.order)], ["Can be chosen", old.enabled ? "Yes" : "No", next.enabled ? "Yes" : "No"]].filter(([, from, to]) => from !== to);
      if (!pairs.length) refuse("The category is already like that.");
      return { params: { category: next }, detail: { name: next.label }, title: `Change the category ${old.label}`, fields: [{ label: "Program", value: program.label }, ...pairs.map(([label, from, to]) => ({ label: label!, value: `${from} → ${to}` }))] };
    },
    outcome: (_result, plan) => `The category ${plan.detail!.name} is saved.`,
  },
  change_request_limits: {
    page: "Project library → Request setup", title: "Change project request limits", level: "approve", test: "refuse", repeat: "never",
    description: "Sets how many projects may be asked for in a day for one role: by staff, and by interns themselves (admins only).",
    words: "daily cap maximum paperclip",
    methods: ["requestSetup.saveSettings", "requestSetup.get"], params: { staff_per_day: { type: "int", min: 1, max: 200 }, interns_per_day: { type: "int", min: 1, max: 50 } },
    async plan(input, ctx) {
      const { settings: now } = await ctx.read("requestSetup.get"), staff = input.staff_per_day ?? now.manualDailyCap, interns = input.interns_per_day ?? now.internRequests.dailyCap;
      const pairs = [["Asked for by staff, a day for each role", now.manualDailyCap, staff], ["Asked for by interns, a day for each role", now.internRequests.dailyCap, interns]].filter(([, from, to]) => from !== to);
      if (!pairs.length) refuse("Nothing would change. Say what to set.");
      return { params: { settings: { manualDailyCap: staff, internRequests: { enabled: now.internRequests.enabled, dailyCap: interns } } }, title: "Change project request limits", fields: pairs.map(([label, from, to]) => ({ label: String(label), value: `${from} → ${to}` })) };
    },
    outcome: result => `Saved: ${result.settings.manualDailyCap} a day by staff and ${result.settings.internRequests.dailyCap} by interns, for each role.`,
  },
  switch_intern_project_requests: {
    page: "Project library → Request setup", title: "Let interns ask for projects", level: "approve", test: "refuse", repeat: "never",
    description: "Turns on or off that interns can ask for a project themselves in their portal's assistant (admins only). Staff still review each project before it is assigned.",
    words: "self service enable disable paperclip",
    methods: ["requestSetup.saveSettings", "requestSetup.get"], params: { on: bool() }, required: ["on"],
    async plan(input, ctx) {
      const { settings: now } = await ctx.read("requestSetup.get");
      if (now.internRequests.enabled === input.on) refuse(`This is already ${input.on ? "on" : "off"}.`);
      return { params: { settings: { internRequests: { enabled: input.on, dailyCap: now.internRequests.dailyCap } } }, title: `${input.on ? "Let interns" : "Stop letting interns"} ask for projects`, fields: [{ label: "Now", value: now.internRequests.enabled ? "On" : "Off" }, { label: "Becomes", value: input.on ? `On, at most ${now.internRequests.dailyCap} a day for each role` : "Off. Interns are told to message the team" }, { label: "Told", value: "Nobody" }] };
    },
    outcome: result => `Interns ${result.settings.internRequests.enabled ? "can" : "can't"} ask for projects themselves.`,
  },
  turn_on_automatic_requests: {
    page: "Project library → Request setup", title: "Ask for projects automatically for a role", level: "typed", test: "refuse", repeat: "never",
    description: "Lets the portal ask the research agents for projects by itself when interns of a role need work and the library has nothing suitable, or changes how it does (admins only). Staff still review each project.",
    words: "auto paperclip enable change",
    methods: ["requestSetup.saveSettings", "requestSetup.get"], params: { role_id: roleId, category_id: { ...categoryId, about: "id of the category, copied exactly from the project_request_setup lookup. Leave out to keep it, or to let the Director choose." } as FieldSpec, length_days: { type: "int", min: 7, max: 120 }, per_day: { type: "int", min: 1, max: 50, about: "Most requests a day." } }, required: ["role_id"],
    async plan(input, ctx) {
      const { settings: now, roles, connections } = await ctx.read("requestSetup.get"), role: Row = roles.find((row: Row) => row.id === input.role_id) ?? missing(`There is no role ${input.role_id}. The project_request_setup lookup lists them.`), old: Row | undefined = now.roles[role.id];
      const programs: Row[] = connections.filter((row: Row) => row.programIds.includes(role.id));
      if (!programs.length) refuse(`No research program writes projects for ${role.name}. An admin links one on the dashboard first.`);
      const wanted = input.category_id ?? old?.categoryId ?? null, category = programs.flatMap(row => row.categories as Row[]).find(row => row.id === wanted), director = programs.find(row => `director:${row.id}` === wanted);
      if (wanted && !category && !director) missing(`That category isn't for ${role.name}. The project_request_setup lookup lists them.`);
      if (category && category.enabled === false) refuse(`The category ${category.label} is switched off. Turn it on with change_request_category, or choose another.`);
      const next = { mode: "auto", categoryId: wanted, lengthDays: input.length_days ?? old?.lengthDays ?? 14, dailyCap: input.per_day ?? old?.dailyCap ?? 3 }, name = category?.label ?? (director ? `The Director of ${director.label} chooses` : "The Director chooses");
      if (old && old.mode === "auto" && old.categoryId === next.categoryId && old.lengthDays === next.lengthDays && old.dailyCap === next.dailyCap) refuse(`Automatic requests are already set like that for ${role.name}.`);
      return { params: { settings: { roles: { [role.id]: next } } }, phrase: role.name, detail: { name: role.name }, title: `Ask for ${role.name} projects automatically`, fields: [{ label: "Now", value: old?.mode === "auto" ? `On: ${old.lengthDays} days, at most ${old.dailyCap} a day` : "Off" }, { label: "Becomes", value: `On: ${next.lengthDays} days, at most ${next.dailyCap} a day` }, { label: "Category", value: name }, { label: "For", value: `Active ${role.name} interns who need work and have no suitable library project` }, { label: "Emails", value: "None. Staff see each project waiting for review" }] };
    },
    outcome: (_result, plan) => `Automatic requests are on for ${plan.detail!.name}.`,
  },
  turn_off_automatic_requests: {
    page: "Project library → Request setup", title: "Stop automatic project requests", level: "approve", test: "refuse", repeat: "key",
    description: "Stops the portal from asking for projects by itself for a role (admins only). Requests already made carry on.",
    words: "auto paperclip disable",
    methods: ["requestSetup.saveSettings", "requestSetup.get"], params: { role_id: roleId }, required: ["role_id"],
    async plan(input, ctx) {
      const { settings: now, roles } = await ctx.read("requestSetup.get"), role: Row = roles.find((row: Row) => row.id === input.role_id) ?? missing(`There is no role ${input.role_id}. The project_request_setup lookup lists them.`), old: Row | undefined = now.roles[role.id];
      if (old?.mode !== "auto") return refuse(`Automatic requests are already off for ${role.name}.`);
      return { params: { settings: { roles: { [role.id]: { ...old, mode: "off" } } } }, detail: { name: role.name }, title: `Stop automatic requests for ${role.name}`, fields: [{ label: "Now", value: `On: ${old.lengthDays} days, at most ${old.dailyCap} a day` }, { label: "Becomes", value: "Off. Staff ask for projects themselves" }, { label: "Told", value: "Nobody" }] };
    },
    outcome: (_result, plan) => `Automatic requests are off for ${plan.detail!.name}.`,
  },
};

async function pendingOf(ctx: PlanContext, id: string) {
  const row = await libraryOf(ctx, id);
  if (row.status !== "pending") refuse(`"${row.title}" is already ${row.status}.`);
  return row;
}
/** The intern, or the team with its members. */
async function targetOf(ctx: PlanContext, pair: Row): Promise<{ people: Person[]; label: string }> {
  if (!pair.team_id) { const rows = await applicationsFor(ctx, [pair.application_id]); return { people: peopleOf(rows), label: rows[0]!.name }; }
  const team = await ctx.collection("teams").findOne({ _id: pair.team_id });
  if (!team) return missing(`There is no team ${pair.team_id}. Use the teams tool.`);
  if (team.status !== "Active") refuse(`${team.name} is archived.`);
  if (!team.members?.length) refuse(`${team.name} has no members.`);
  return { people: peopleOf(await applicationsFor(ctx, team.members)), label: str(team.name) };
}
const skillOf = (items: Skill[], slug: string): Skill => items.find(skill => skill.slug === slug) ?? missing(`There is no skill ${slug}. The skill_list lookup lists them.`);
function noClash(items: Skill[], next: { slug: string; name: string; aliases: string[] }) {
  const mine = new Set([next.name, ...next.aliases].map(skillKey)), other = items.find(skill => skill.slug !== next.slug && [skill.name, ...skill.aliases].some(name => mine.has(skillKey(name))));
  if (other) refuse(`${other.name} already uses one of those names. Change that skill instead.`);
}
async function rolesShown(ctx: PlanContext, ids: string[]) {
  const rows: Row[] = await ctx.collection("programs").find({ _id: { $in: ids } }, { projection: { name: 1 } }).toArray(), unknown = ids.filter(id => !rows.some(row => row._id === id));
  if (unknown.length) missing(`There is no role ${unknown.join(", ")}.`);
  return roleNames(ctx, ids);
}
/** A staff member automation may act as, by name. The account id stays in the plan. */
async function runAs(ctx: PlanContext, name: string): Promise<{ id: string; name: string }> {
  const { items } = await ctx.read("automation.staffOptions"), wanted = name.toLowerCase(), exact = items.filter((row: Row) => row.name.toLowerCase() === wanted), found: Row[] = exact.length ? exact : items.filter((row: Row) => row.name.toLowerCase().includes(wanted));
  if (!found.length) missing(`Nobody called ${name} can have projects assigned under their name. These can: ${names(items)}.`);
  if (found.length > 1) refuse(`More than one person matches ${name}: ${names(found as Person[])}. Say the full name.`);
  return { id: found[0]!.id, name: found[0]!.name };
}
/** Interns without a project now: the ones automation chooses from. */
async function needWork(ctx: PlanContext, role?: string): Promise<Person[]> {
  const people: Person[] = [];
  for (let page = 1; ; page++) {
    const { items, total } = await ctx.read("assignment.suggest", { view: "solo", filter: "without", page, pageSize: 100, ...(role ? { programId: role } : {}) });
    people.push(...items.map((row: Row) => ({ id: row.applicationIds[0], name: str(row.name) })));
    if (!items.length || page * 100 >= total) return people.sort((a, b) => a.name.localeCompare(b.name));
  }
}
const workLine = (people: Person[]): CardField => ({ label: `Interns without a project now (${people.length})`, value: names(people, 100) || "None" });
const overrides = (now: Row) => now.roles.filter((row: Row) => row.override).map((row: Row) => `${row.name}: ${setting(row.override)}`).join("\n") || "No role";
