import type { Principal } from "../../../shared/principal";
import { isAdmin } from "../../access/policy";
import { isMentoring } from "../../access/mentor-scope";
import { REAL_WORK } from "../../lifecycle/project-work";
import { LEFTOVERS, TEAM_SIZE_MAX, TEAM_SIZE_MIN } from "../../teams/team-planner";
import { invalid } from "../param-check";
import type { ChangeRule, PlanContext } from "../write-rules";
import { applicationId, applicationIds, bool, id, listOf, missing, names, oneOf, plural, prose, refuse, str, testMode, text, who } from "./helpers";
import { GITHUB, day, internFor, internsFor, knownBatch, mentorNamed, mentorOrClear, needActive, onDay, onTeam, projectId, projectOf, roleNamed, standupField, teamId, teamOf, teamRecord, toPeople, told, turns, yesNo, type Intern, type Project, type Row, type Team } from "./interns-common";

/**
 * Changes to teams. File notes are relative to src/.
 *
 * Handlers read end to end, all in modules/teams/teams.service.ts. Portal notifications come from
 * tell(), new-project emails from addToProjects(). Standups belong to Attendance.
 */
const PAGE = "Teams";
const STATUSES = ["Planned", "In progress", "Completed"];
const LEFTOVER: Record<string, string> = { smaller: "A smaller last team", spread: "Spread over the other teams", individual: "On their own" };
const SETS_UP = "The planned standup may now be set up: a Zoom meeting, and calendar invites by email.";
const batch = text(120, "The batch's exact name."), roleId = id("role_id of the internship role, from the roles lookup. Leave out for any role.");
const sameName = (value: unknown) => str(value).replace(/\s+/g, " ").toLowerCase();
const newProjectEmails = (count: number) => ({ label: "Emails", value: count ? `${plural(count, "\"new project\" email")}, right away` : "None" });
const inPortal = (count: number) => ({ label: "Notifications", value: count ? `${count}, in their portal` : "None" });

async function freeName(ctx: PlanContext, name: string, inBatch: string, except?: string) {
  const same: Row[] = await ctx.collection("teams").find({ status: "Active", batch: inBatch }, { projection: { name: 1 } }).toArray();
  if (same.some(row => row._id !== except && sameName(row.name) === sameName(name))) refuse(`There's already a team called "${name}" in ${inBatch || "this batch"}. Ask for another name.`);
}
/** Interns can be in one active team. */
async function notInATeam(ctx: PlanContext, people: readonly Intern[]) {
  const taken: Row[] = await ctx.collection("team_memberships").find({ _id: { $in: people.map(person => person.id) } }).toArray();
  if (!taken.length) return;
  const teams: Row[] = await ctx.collection("teams").find({ _id: { $in: taken.map(row => row.teamId) } }, { projection: { name: 1 } }).toArray();
  refuse(`Already in a team: ${taken.slice(0, 5).map(row => `${people.find(person => person.id === row._id)?.name} (${str(teams.find(team => team._id === row.teamId)?.name) || "a team"})`).join(", ")}. Use move_person_to_team for them.`);
}
const projectsOf = async (ctx: PlanContext, team: Team): Promise<Row[]> => team.row.projectIds?.length ? ctx.collection("projects").find({ _id: { $in: team.row.projectIds } }, { projection: { name: 1, team: 1, teamSources: 1, links: 1 } }).toArray() : [];
const joins = (projects: readonly Row[], people: readonly Intern[]) => projects.reduce((sum, project) => sum + people.filter(person => !project.team?.includes(person.id)).length, 0);
/** Work that isn't approved keeps someone on a project their team put them on. */
async function finished(ctx: PlanContext, team: Team, projects: readonly Row[], people: readonly Intern[]) {
  for (const project of projects) {
    const put = people.filter(person => project.teamSources?.[person.id] === team.id && project.team?.includes(person.id)).map(person => person.id);
    const open: Row[] = put.length ? await ctx.collection("tasks").find({ projectId: project._id, applicationId: { $in: put }, status: { $ne: "Approved" }, ...REAL_WORK }, { projection: { title: 1, applicationId: 1 } }).limit(5).toArray() : [];
    if (open.length) refuse(`Unfinished tasks on ${str(project.name)} are in the way: ${open.map(task => `"${str(task.title)}" (${people.find(person => person.id === task.applicationId)?.name})`).join(", ")}. They have to be approved or deleted first.`);
  }
}
const leaving = (team: Team, projects: readonly Row[], person: Intern, stays: readonly string[] = []) => projects.filter(project => project.teamSources?.[person.id] === team.id && project.team?.includes(person.id) && !stays.includes(String(project._id)));
async function teamOfPerson(ctx: PlanContext, person: Intern) {
  const row: Row = await ctx.collection("team_memberships").findOne({ _id: person.id }) ?? refuse(`${person.name} isn't in a team. Use add_people_to_team.`);
  return teamOf(ctx, String(row.teamId));
}
const memberIn = (team: Team, one: string) => team.members.find(person => person.id === one) ?? missing(`That intern isn't in ${team.name}. Use an application_id of one of its members.`);
const gone = { label: "They're told", value: "Nobody. It disappears from the team's dashboards." };
const seen = { label: "They're told", value: "It shows on the team's dashboards. No email or notification." };
const milestoneText = (row: Row, team: Team, projects: readonly Row[]) => [`${str(row.title)}, due ${onDay(row.dueOn)}, ${str(row.status)}`, row.projectId ? `Project: ${str(projects.find(project => project._id === row.projectId)?.name) || "a removed project"}` : "", row.ownerId ? `Owner: ${team.members.find(person => person.id === row.ownerId)?.name ?? "a former member"}` : ""].filter(Boolean).join(". ");

export const TEAM_CHANGES: Record<string, ChangeRule> = {
  create_team: {
    page: PAGE, title: "Create a team", level: "approve", test: "scoped", repeat: "key",
    description: "Creates one team in a batch with the interns named, or an empty one. Members get a portal notification; no email. For several teams at once, or with a mentor or project, use create_teams.",
    words: "new team group", methods: ["team.create"], params: { name: text(80), batch, application_ids: listOf({ type: "id" }, TEAM_SIZE_MAX, "application_id of each member.") }, required: ["name", "batch"],
    async plan(input, ctx) {
      const people = await internsFor(ctx, input.application_ids ?? []), inBatch = await knownBatch(ctx, input.batch);
      if (!people.length && isMentoring(ctx.actor as Principal)) refuse("A mentor only sees teams their interns are in, so name at least one of their interns.");
      needActive(people); await notInATeam(ctx, people); await freeName(ctx, input.name, inBatch);
      return {
        params: { name: input.name, batch: inBatch, members: people.map(person => person.id), ...testMode(ctx) }, people: toPeople(people), title: `Create the team ${input.name}`,
        fields: [{ label: "Team", value: input.name }, { label: "Batch", value: inBatch }, ...(people.length ? [who(toPeople(people))] : [{ label: "People", value: "Nobody yet" }]), told(people.length, `"You joined team ${input.name}"`)],
      };
    },
    outcome: (result, plan) => `The team ${plan.params.name} was created. Its team_id is ${str(result?.ids?.[0])}.`,
  },

  create_teams: {
    page: PAGE, title: "Create several teams", level: "approve", test: "scoped", repeat: "key",
    description: "Creates several teams in one batch, each with its members and, if given, a mentor (admins only) and a project. solo is one intern working alone. Get balanced groups from team_plan first and use them as they are. Standups are set up afterwards.",
    words: "build teams split batch groups individual solo", methods: ["team.createMany", "staff.mentors"],
    params: { batch, role_id: roleId, teams: listOf({ type: "object", required: ["name", "application_ids"], fields: { name: text(80), application_ids: listOf({ type: "id" }, TEAM_SIZE_MAX), solo: bool("One intern on their own."), mentor: text(120, "The mentor's name."), project_id: id("The project the team works on.") } }, 100) }, required: ["batch", "teams"],
    async plan(input, ctx) {
      const teams = input.teams as Row[], ids: string[] = teams.flatMap(team => team.application_ids);
      if (new Set(ids).size !== ids.length) throw invalid("Each intern can be in only one team.");
      if (new Set(teams.map(team => sameName(team.name))).size !== teams.length) throw invalid("Each team needs its own name.");
      if (teams.some(team => team.solo && team.application_ids.length !== 1)) throw invalid("A \"solo\" team is exactly one intern.");
      if (teams.some(team => team.mentor) && !isAdmin(ctx.actor as Principal)) refuse("Only an admin can assign mentors. Leave the mentors out.");
      const people = await internsFor(ctx, ids), inBatch = await knownBatch(ctx, input.batch), role = input.role_id ? await roleNamed(ctx, input.role_id) : null;
      needActive(people); await notInATeam(ctx, people);
      for (const team of teams) await freeName(ctx, team.name, inBatch);
      const mentors = new Map<string, { id: string; name: string }>(), projects = new Map<string, Project>();
      for (const name of new Set(teams.map(team => team.mentor).filter(Boolean))) mentors.set(name, await mentorNamed(ctx, name));
      for (const one of new Set(teams.map(team => team.project_id).filter(Boolean))) projects.set(one, await projectOf(ctx, one));
      const byId = new Map(people.map(person => [person.id, person])), of = (team: Row) => (team.application_ids as string[]).map(one => byId.get(one)!);
      const emails = teams.reduce((sum, team) => sum + (team.project_id ? joins([projects.get(team.project_id)!.row], of(team)) : 0), 0), withProject = teams.filter(team => team.project_id).reduce((sum, team) => sum + team.application_ids.length, 0);
      return {
        params: { batch: inBatch, program: role?.name ?? "", teams: teams.map(team => ({ name: team.name, members: team.application_ids, ...(team.solo ? { solo: true } : {}), ...(team.mentor ? { mentorId: mentors.get(team.mentor)!.id } : {}), ...(team.project_id ? { projectId: team.project_id } : {}) })), ...testMode(ctx) },
        people: toPeople(people), records: [...projects.keys()].map(one => ({ kind: "project" as const, id: one })), title: `Create ${plural(teams.length, "team")} in ${inBatch}`,
        fields: [{ label: "Batch", value: inBatch }, ...(role ? [{ label: "Role", value: role.name }] : []), who(toPeople(people)), { label: `Teams (${teams.length})`, value: teams.map(team => `${team.name}${team.solo ? " (on their own)" : ""}: ${names(toPeople(of(team)), 50)}${team.mentor ? `. Mentor: ${mentors.get(team.mentor)!.name}` : ""}${team.project_id ? `. Project: ${projects.get(team.project_id)!.name}` : ""}`).join("\n") },
          newProjectEmails(emails), inPortal(people.length + withProject), ...(projects.size ? [GITHUB] : [])],
        ...(mentors.size ? { note: "A team's mentor replaces the mentor each member has now." } : {}),
      };
    },
    outcome: (result, plan) => `${plural(Number(result?.created) || 0, "team")} created in ${plan.params.batch}.`,
  },

  rename_team: {
    page: PAGE, title: "Rename a team", level: "approve", test: "people", repeat: "key",
    description: "Changes a team's name. Its members see the new name; nobody is notified.", methods: ["team.update"], params: { team_id: teamId, name: text(80) }, required: ["team_id", "name"],
    async plan(input, ctx) {
      const team = await teamOf(ctx, input.team_id);
      if (team.name === input.name) refuse(`The team is already called ${input.name}.`);
      await freeName(ctx, input.name, str(team.row.batch), team.id);
      return { params: { id: team.id, patch: { name: input.name } }, ...teamRecord(team), detail: { before: team.name }, title: `Rename ${team.name}`, fields: [onTeam(team), turns("Name", team.name, input.name), seen] };
    },
    outcome: (_result, plan) => `${plan.detail?.before} is now called ${plan.params.patch.name}.`,
  },

  set_team_lead: {
    page: PAGE, title: "Set a team's lead", level: "approve", test: "people", repeat: "key",
    description: "Makes one member the team lead, or removes the lead with clear. The team sees who leads; nobody is notified.", words: "leader captain", methods: ["team.update"],
    params: { team_id: teamId, application_id: applicationId, clear: bool("Have no lead.") }, required: ["team_id"],
    async plan(input, ctx) {
      if (Boolean(input.application_id) === (input.clear === true)) throw invalid("Give either an \"application_id\" or \"clear\": true.");
      const team = await teamOf(ctx, input.team_id), lead = input.application_id ? memberIn(team, input.application_id) : null, before = team.members.find(person => person.id === team.row.leadId);
      if ((team.row.leadId ?? null) === (lead?.id ?? null)) refuse(lead ? `${lead.name} already leads ${team.name}.` : `${team.name} has no lead.`);
      return { params: { id: team.id, patch: { leadId: lead?.id ?? null } }, ...teamRecord(team), detail: { team: team.name, lead: lead?.name ?? "" }, title: lead ? `Make ${lead.name} the lead of ${team.name}` : `Remove the lead of ${team.name}`, fields: [onTeam(team), turns("Lead", before?.name, lead?.name), seen] };
    },
    outcome: (_result, plan) => plan.detail?.lead ? `${plan.detail.lead} now leads ${plan.detail.team}.` : `${plan.detail?.team} has no lead now.`,
  },

  add_people_to_team: {
    page: PAGE, title: "Add interns to a team", level: "approve", test: "people", repeat: "key",
    description: "Adds active interns who are in no team to one. They get a portal notification, join the team's projects (with a new-project email for each) and get the team's mentor. Someone in another team is moved with move_person_to_team.",
    words: "join member assign", methods: ["team.addMembers"], params: { team_id: teamId, application_ids: applicationIds }, required: ["team_id", "application_ids"],
    async plan(input, ctx) {
      const team = await teamOf(ctx, input.team_id), all = await internsFor(ctx, input.application_ids), people = all.filter(person => !team.row.members?.includes(person.id));
      if (!people.length) refuse(`They are already in ${team.name}.`);
      needActive(people); await notInATeam(ctx, people);
      if ((team.row.members?.length ?? 0) + people.length > TEAM_SIZE_MAX) refuse(`A team can have at most ${TEAM_SIZE_MAX} members.`);
      const projects = await projectsOf(ctx, team), record = teamRecord(team);
      return {
        params: { id: team.id, members: people.map(person => person.id) }, people: toPeople([...people, ...team.members]), records: record.records, detail: { team: team.name }, title: `Add ${people.length === 1 ? people[0]!.name : `${people.length} interns`} to ${team.name}`,
        fields: [who(toPeople(people)), onTeam(team), { label: "Projects they join", value: projects.map(project => str(project.name)).join(", ") || "None" }, ...(team.row.mentorId ? [{ label: "Their mentor becomes", value: str(team.row.mentorName) || "The team's mentor" }] : []), newProjectEmails(joins(projects, people)), inPortal(people.length), ...await standupField(ctx, team.id, `${plural(people.length, "calendar invite")} to the team's standup, by email.`, SETS_UP), ...(projects.length ? [GITHUB] : [])],
      };
    },
    outcome: (result, plan) => `${plural(Number(result?.added) || 0, "intern")} added to ${plan.detail?.team}.`,
  },

  move_person_to_team: {
    page: PAGE, title: "Move an intern to another team", level: "approve", test: "people", repeat: "key",
    description: "Moves one intern from their team to another. They leave projects only the old team put them on, join the new team's, get its mentor and a notification. Unfinished tasks on a project they'd leave block it.",
    words: "switch transfer change team", methods: ["team.moveMember"], params: { application_id: applicationId, to_team_id: id("team_id of the new team.") }, required: ["application_id", "to_team_id"],
    async plan(input, ctx) {
      const person = await internFor(ctx, input.application_id), from = await teamOfPerson(ctx, person), to = await teamOf(ctx, input.to_team_id);
      if (from.id === to.id) refuse(`${person.name} is already in ${to.name}.`);
      if ((to.row.members?.length ?? 0) >= TEAM_SIZE_MAX) refuse(`${to.name} already has ${TEAM_SIZE_MAX} members.`);
      const [old, next] = await Promise.all([projectsOf(ctx, from), projectsOf(ctx, to)]), stays = next.map(project => String(project._id)), left = leaving(from, old, person, stays);
      await finished(ctx, from, left, [person]);
      const joined = next.filter(project => !project.team?.includes(person.id));
      return {
        params: { id: from.id, applicationId: person.id, toId: to.id }, ...teamRecord(from, to), detail: { name: person.name, to: to.name }, title: `Move ${person.name} to ${to.name}`,
        fields: [who(toPeople([person])), turns("Team", from.name, to.name), { label: "Leaves projects", value: left.map(project => str(project.name)).join(", ") || "None" }, { label: "Joins projects", value: joined.map(project => str(project.name)).join(", ") || "None" }, ...(to.row.mentorId ? [turns("Mentor", person.intern!.mentorName, to.row.mentorName)] : []), newProjectEmails(joined.length), inPortal(1), ...await standupField(ctx, from.id, `1 email takes ${from.name}'s standup off their calendar.`), ...await standupField(ctx, to.id, `1 calendar invite to ${to.name}'s standup, by email.`), ...(old.length || next.length ? [GITHUB] : [])],
      };
    },
    outcome: (_result, plan) => `${plan.detail?.name} is now in ${plan.detail?.to}.`,
  },

  remove_person_from_team: {
    page: PAGE, title: "Take an intern out of a team", level: "approve", test: "people", repeat: "key",
    description: "Removes one intern from their team. They leave the projects the team put them on and keep their mentor. They get a portal notification. Unfinished tasks on those projects block it.",
    words: "remove member leave", methods: ["team.removeMember"], params: { application_id: applicationId }, required: ["application_id"],
    async plan(input, ctx) {
      const person = await internFor(ctx, input.application_id), team = await teamOfPerson(ctx, person), projects = await projectsOf(ctx, team), left = leaving(team, projects, person);
      await finished(ctx, team, left, [person]);
      return {
        params: { id: team.id, applicationId: person.id }, ...teamRecord(team), detail: { name: person.name, team: team.name }, title: `Take ${person.name} out of ${team.name}`,
        fields: [who(toPeople([person])), { label: "Team", value: team.name }, { label: "Leaves projects", value: left.map(project => str(project.name)).join(", ") || "None" }, ...(team.row.leadId === person.id ? [{ label: "Team lead", value: "They lead the team, so it has no lead afterwards." }] : []), told(1, `"You're no longer in team ${team.name}"`, ""), ...await standupField(ctx, team.id, "1 email takes the team's standup off their calendar."), ...(projects.length ? [GITHUB] : [])],
      };
    },
    outcome: (_result, plan) => `${plan.detail?.name} is no longer in ${plan.detail?.team}.`,
  },

  assign_project_to_team: {
    page: PAGE, title: "Put a team on a project", level: "approve", test: "people", repeat: "key",
    description: "Puts a team on a project: its active members join it. Each member new to the project is emailed, and all of them get a portal notification.",
    words: "give project assign", methods: ["team.assignProject"], params: { team_id: teamId, project_id: projectId }, required: ["team_id", "project_id"],
    async plan(input, ctx) {
      const team = await teamOf(ctx, input.team_id), project = await projectOf(ctx, input.project_id), active = team.members.filter(person => person.status === "Active");
      if (team.row.projectIds?.includes(project.id)) refuse(`${team.name} is already on ${project.name}.`);
      const fresh = active.filter(person => !project.row.team?.includes(person.id));
      if ((project.row.team?.length ?? 0) + fresh.length > 100) refuse(`${project.name} can have at most 100 interns.`);
      const record = teamRecord(team);
      return {
        params: { id: team.id, projectId: project.id }, people: record.people, records: [...record.records, { kind: "project", id: project.id }], detail: { team: team.name, project: project.name }, title: `Put ${team.name} on ${project.name}`,
        fields: [onTeam(team), { label: "Project", value: `${project.name}, due ${onDay(project.row.dueOn)}` }, { label: "New to the project", value: fresh.length ? names(toPeople(fresh)) : "Nobody" }, newProjectEmails(fresh.length), inPortal(active.length), ...await standupField(ctx, team.id, "Stays as it is.", SETS_UP), ...((project.row.links ?? []).some((link: Row) => link.kind === "repository") ? [GITHUB] : [])],
      };
    },
    outcome: (_result, plan) => `${plan.detail?.team} is now on ${plan.detail?.project}.`,
  },

  take_team_off_project: {
    page: PAGE, title: "Take a team off a project", level: "approve", test: "people", repeat: "key",
    description: "Takes a team off a project. Members the team put on it leave it; people added on their own stay. Links shared with the team are taken back. Nobody is notified. Unfinished tasks on the project block it.",
    words: "unassign remove project", methods: ["team.unassignProject"], params: { team_id: teamId, project_id: projectId }, required: ["team_id", "project_id"],
    async plan(input, ctx) {
      const team = await teamOf(ctx, input.team_id), project = await projectOf(ctx, input.project_id), record = teamRecord(team);
      if (!team.row.projectIds?.includes(project.id)) refuse(`${team.name} isn't on ${project.name}.`);
      await finished(ctx, team, [project.row], team.members);
      const gone = team.members.filter(person => leaving(team, [project.row], person).length);
      return {
        params: { id: team.id, projectId: project.id }, people: record.people, records: [...record.records, { kind: "project", id: project.id }], detail: { team: team.name, project: project.name }, title: `Take ${team.name} off ${project.name}`,
        fields: [onTeam(team), { label: "Project", value: project.name }, { label: "Leave the project", value: gone.length ? names(toPeople(gone)) : "Nobody: they were added on their own" }, told(0, ""), ...((project.row.links ?? []).some((link: Row) => link.kind === "repository") ? [GITHUB] : [])],
      };
    },
    outcome: (_result, plan) => `${plan.detail?.team} is off ${plan.detail?.project}.`,
  },

  set_team_mentor: {
    page: PAGE, title: "Set a team's mentor", level: "approve", test: "people", repeat: "key",
    description: "Makes a staff member the mentor of a team and of every member (admins only), or removes the team's mentor with clear. Clearing leaves each member's own mentor. Nobody is notified.",
    words: "assign mentor team", methods: ["team.setMentor", "staff.mentors"], params: { team_id: teamId, mentor: text(120, "The mentor's name, from the mentors lookup."), clear: bool("Remove the team's mentor instead.") }, required: ["team_id"],
    async plan(input, ctx) {
      mentorOrClear(input);
      const team = await teamOf(ctx, input.team_id), mentor = input.mentor ? await mentorNamed(ctx, input.mentor) : null, before = str(team.row.mentorName);
      if (!mentor && !team.row.mentorId) refuse(`${team.name} has no mentor.`);
      const other = mentor ? team.members.filter(person => person.intern?.mentorId !== mentor.id) : [];
      if (mentor && team.row.mentorId === mentor.id && !other.length) refuse(`${mentor.name} is already the mentor of ${team.name} and everyone in it.`);
      return {
        params: { id: team.id, mentorId: mentor?.id ?? null }, ...teamRecord(team), detail: { team: team.name, before }, title: mentor ? `Make ${mentor.name} the mentor of ${team.name}` : `Remove the mentor of ${team.name}`,
        fields: [onTeam(team), turns("Team's mentor", before, mentor?.name), { label: "Members' own mentor", value: other.length ? other.map(person => `${person.name}: ${str(person.intern?.mentorName) || "None"} → ${mentor!.name}`).join("\n") : "Stays as it is" }, told(0, ""), ...await standupField(ctx, team.id, "If the portal runs it, the new mentor gets a calendar invite by email and it comes off the old mentor's calendar.", SETS_UP)],
      };
    },
    outcome: (result, plan) => `${plan.detail?.team} ${result?.mentorName ? `now has ${result.mentorName} as mentor` : "has no mentor now"}. Before: ${plan.detail?.before || "nobody"}.`,
  },

  archive_team: {
    page: PAGE, title: "Archive a team", level: "approve", test: "people", repeat: "key",
    description: "Closes a team and frees its members to join another. The team and its projects stay on record, and members stay on their projects. Its standup stops. No portal notification. restore_team brings it back.",
    words: "close disband delete end team", methods: ["team.archive"], params: { team_id: teamId }, required: ["team_id"],
    async plan(input, ctx) {
      const team = await teamOf(ctx, input.team_id), shared = (await projectsOf(ctx, team)).flatMap(project => project.links ?? []).filter((link: Row) => link.teamIds?.includes(team.id));
      return {
        params: { id: team.id }, ...teamRecord(team), detail: { team: team.name }, title: `Archive ${team.name}`,
        fields: [onTeam(team), turns("Status", "Active", "Archived"), { label: "Links shared with the team", value: shared.length ? `${plural(shared.length, "link")}: members lose them until the team is restored` : "None" }, told(0, ""), ...await standupField(ctx, team.id, `It stops. Everyone in the team, and the mentor if the portal runs it, gets an email that takes it off their calendar. Its Zoom meeting is removed.`), ...(shared.some((link: Row) => link.kind === "repository") ? [GITHUB] : [])],
      };
    },
    outcome: (_result, plan) => `${plan.detail?.team} is archived. Its members can join other teams.`,
  },

  restore_team: {
    page: PAGE, title: "Restore an archived team", level: "approve", test: "people", repeat: "key",
    description: "Makes an archived team active again with the members it had. It is refused while one of them is in another team or the name is taken. No portal notification.", words: "unarchive reopen bring back", methods: ["team.restore"],
    params: { team_id: teamId }, required: ["team_id"],
    async plan(input, ctx) {
      const team = await teamOf(ctx, input.team_id, "Archived");
      await freeName(ctx, team.name, str(team.row.batch), team.id); await notInATeam(ctx, team.members);
      return { params: { id: team.id }, ...teamRecord(team), detail: { team: team.name }, title: `Restore ${team.name}`, fields: [onTeam(team), turns("Status", "Archived", "Active"), { label: "Comes back with it", value: "Links shared with the team. If it had a standup, that starts again with a new Zoom meeting and calendar invites by email." }, told(0, ""), GITHUB] };
    },
    outcome: (_result, plan) => `${plan.detail?.team} is active again.`,
  },

  save_team_announcement: {
    page: PAGE, title: "Post or edit a team announcement", level: "approve", test: "people", repeat: "key",
    description: "Posts an announcement on a team's dashboard, or edits one when announcement_id is given. Its members see it; nobody is emailed or notified.", words: "news message post pin notice", methods: ["team.announcement.save"],
    params: { team_id: teamId, announcement_id: id("To edit one. From the team_updates lookup."), title: text(120), message: prose(2000), pinned: bool("Keep it on top.") }, required: ["team_id"],
    async plan(input, ctx) {
      const team = await teamOf(ctx, input.team_id), old: Row | null = input.announcement_id ? (team.row.announcements ?? []).find((row: Row) => row.id === input.announcement_id) ?? missing(`${team.name} has no announcement ${input.announcement_id}. Look them up with team_updates.`) : null;
      const title = input.title || str(old?.title), body = input.message || str(old?.body), pinned = input.pinned ?? old?.pinned === true;
      if (!title || !body) throw invalid("A new announcement needs a \"title\" and a \"message\".");
      if (old && title === old.title && body === old.body && pinned === old.pinned) refuse("Nothing would change in the announcement.");
      return {
        params: { id: team.id, announcement: { ...(old ? { id: old.id } : {}), title, body, pinned } }, ...teamRecord(team), detail: { team: team.name, title, edited: Boolean(old) }, title: `${old ? "Edit" : "Post"} an announcement for ${team.name}`,
        fields: [onTeam(team), ...(old ? [{ label: "Now", value: `${str(old.title)}\n${str(old.body)}` }] : []), { label: "Title", value: title }, { label: "Message", value: body }, { label: "Pinned", value: yesNo(pinned) }, seen],
      };
    },
    outcome: (_result, plan) => `"${plan.detail?.title}" was ${plan.detail?.edited ? "changed" : "posted"} for ${plan.detail?.team}.`,
  },

  delete_team_announcement: {
    page: PAGE, title: "Delete a team announcement", level: "approve", test: "people", repeat: "key",
    description: "Removes one announcement from a team's dashboard. Nobody is notified.", words: "remove news", methods: ["team.announcement.delete"], params: { team_id: teamId, announcement_id: id("From the team_updates lookup.") }, required: ["team_id", "announcement_id"],
    async plan(input, ctx) {
      const team = await teamOf(ctx, input.team_id), old: Row = (team.row.announcements ?? []).find((row: Row) => row.id === input.announcement_id) ?? missing(`${team.name} has no announcement ${input.announcement_id}. Look them up with team_updates.`);
      return { params: { id: team.id, announcementId: old.id }, ...teamRecord(team), detail: { team: team.name, title: str(old.title) }, title: `Delete an announcement of ${team.name}`, fields: [onTeam(team), { label: "Announcement", value: `${str(old.title)}\n${str(old.body)}` }, gone] };
    },
    outcome: (_result, plan) => `"${plan.detail?.title}" was deleted from ${plan.detail?.team}.`,
  },

  save_team_milestone: {
    page: PAGE, title: "Add or edit a team milestone", level: "approve", test: "people", repeat: "key",
    description: "Adds a milestone to a team, or edits one when milestone_id is given: title, due date, status, project and owner. Only what is given changes. Its members see it; nobody is emailed or notified.", words: "goal target deadline", methods: ["team.milestone.save"],
    params: { team_id: teamId, milestone_id: id("To edit one. From the team_updates lookup."), title: text(120), due_on: day(), status: oneOf(STATUSES, "Default Planned."), project_id: id("One of the team's projects."), owner_application_id: id("application_id of the member who owns it."), clear_project: bool(), clear_owner: bool() }, required: ["team_id"],
    async plan(input, ctx) {
      const team = await teamOf(ctx, input.team_id), old: Row | null = input.milestone_id ? (team.row.milestones ?? []).find((row: Row) => row.id === input.milestone_id) ?? missing(`${team.name} has no milestone ${input.milestone_id}. Look them up with team_updates.`) : null, projects = await projectsOf(ctx, team);
      if ((input.project_id && input.clear_project) || (input.owner_application_id && input.clear_owner)) throw invalid("Set a project or owner, or clear it, not both.");
      if (input.project_id && !projects.some(project => project._id === input.project_id)) refuse(`${team.name} isn't on that project. Choose one of its projects${projects.length ? `: ${projects.map(project => str(project.name)).join(", ")}` : ", or leave the project out"}.`);
      if (input.owner_application_id) memberIn(team, input.owner_application_id);
      const next: Row = { title: input.title || str(old?.title), dueOn: input.due_on ?? str(old?.dueOn), status: input.status ?? old?.status ?? "Planned", projectId: input.clear_project ? null : input.project_id ?? old?.projectId ?? null, ownerId: input.clear_owner ? null : input.owner_application_id ?? old?.ownerId ?? null };
      if (!next.title || !next.dueOn) throw invalid("A new milestone needs a \"title\" and \"due_on\".");
      const before = old ? milestoneText(old, team, projects) : "", after = milestoneText(next, team, projects);
      if (before === after) refuse("Nothing would change in the milestone.");
      return { params: { id: team.id, milestone: { ...(old ? { id: old.id } : {}), ...next } }, ...teamRecord(team), detail: { team: team.name, title: next.title }, title: `${old ? "Edit" : "Add"} a milestone for ${team.name}`, fields: [onTeam(team), ...(old ? [{ label: "Now", value: before }] : []), { label: old ? "Becomes" : "Milestone", value: after }, seen] };
    },
    outcome: (_result, plan) => `The milestone "${plan.detail?.title}" is saved for ${plan.detail?.team}.`,
  },

  delete_team_milestone: {
    page: PAGE, title: "Delete a team milestone", level: "approve", test: "people", repeat: "key",
    description: "Removes one milestone from a team. Nobody is notified.", words: "remove goal", methods: ["team.milestone.delete"], params: { team_id: teamId, milestone_id: id("From the team_updates lookup.") }, required: ["team_id", "milestone_id"],
    async plan(input, ctx) {
      const team = await teamOf(ctx, input.team_id), old: Row = (team.row.milestones ?? []).find((row: Row) => row.id === input.milestone_id) ?? missing(`${team.name} has no milestone ${input.milestone_id}. Look them up with team_updates.`);
      return { params: { id: team.id, milestoneId: old.id }, ...teamRecord(team), detail: { team: team.name, title: str(old.title) }, title: `Delete a milestone of ${team.name}`, fields: [onTeam(team), { label: "Milestone", value: milestoneText(old, team, await projectsOf(ctx, team)) }, gone] };
    },
    outcome: (_result, plan) => `The milestone "${plan.detail?.title}" was deleted from ${plan.detail?.team}.`,
  },

  // Only the values "Build teams" starts with (teams.service.ts, readSettings): no team changes, and no intern sees it.
  change_team_defaults: {
    page: PAGE, title: "Change the team size default", level: "now", test: "refuse", repeat: "key",
    description: "Sets the team size and what happens to leftover interns that Build teams starts with. It changes no existing team. Nobody is notified.", words: "settings size leftover build", methods: ["team.settings.save", "team.settings"],
    params: { size: { type: "int", min: TEAM_SIZE_MIN, max: TEAM_SIZE_MAX }, leftover: oneOf(LEFTOVERS, "smaller: a smaller last team. spread: over the other teams. individual: on their own.") },
    async plan(input, ctx) {
      const now = await ctx.read("team.settings"), next = { size: input.size ?? now.size, leftover: input.leftover ?? now.leftover };
      if (next.size === now.size && next.leftover === now.leftover) refuse("The team defaults are already like that.");
      return { params: next, detail: { size: now.size, leftover: now.leftover }, title: "Change the team size default", fields: [turns("Team size", String(now.size), String(next.size)), turns("Leftover interns", LEFTOVER[now.leftover], LEFTOVER[next.leftover]), { label: "Who sees it", value: "Staff only" }] };
    },
    outcome: (result, plan) => `Team size is now ${result?.size}, leftover interns: ${LEFTOVER[result?.leftover]?.toLowerCase()}. Before: ${plan.detail?.size}, ${LEFTOVER[plan.detail?.leftover]?.toLowerCase()}.`,
  },
};
