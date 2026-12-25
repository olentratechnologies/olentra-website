import type { Principal } from "../../../shared/principal";
import { can, isAdmin } from "../../access/policy";
import { MAX_ACCESS_DAYS, isElevated } from "../../github/repository-roles.mjs";
import { addDays } from "../../warnings/policy";
import { invalid } from "../param-check";
import type { ChangeRule } from "../write-rules";
import { applicationId, bool, listOf, missing, names, oneOf, plural, refuse, str, testMode, text, who } from "./helpers";
import { ACCESS_LEVELS, GITHUB, LINK_KINDS, audiences, day, githubFor, levelOf, linkId, linkOf, linkText, memberOf, onDay, onProject, projectId, projectOf, projectRecord, roleKey, safeUrl, teamId, toPeople, today, told, turns, usersText, wholeProject, type Intern, type Link, type Project, type Row } from "./interns-common";
import { newLink, toLink } from "./interns-projects";

/**
 * Changes to a project's links and who can use them. File notes are relative to src/.
 *
 * Handlers read end to end: project.link.save, .delete, .members, .overrides and .access
 * (modules/lifecycle/lifecycle.service.ts), .shareTeam and .unshareTeam (modules/lifecycle/team-links.ts).
 * None of them calls GitHub: the access sync (modules/github/github-access.ts) follows what they saved.
 */
const PAGE = "Projects";
const level = oneOf(ACCESS_LEVELS, "Repositories only.");
const version = (link: Row) => link.audienceVersion ?? 0;
const repository = (link: Link) => { if (link.kind !== "repository") refuse(`${str(link.label)} isn't a repository. Access levels are only for repositories.`); };
const mayGive = (role: string | undefined, actor: Principal) => { if (role && isElevated(role) && !isAdmin(actor)) refuse("Only an admin can give Maintain or Admin access."); };
/** The whole link as project.link.save takes it: saving replaces it, so what isn't changing is sent back as it is. */
const asSaved = (link: Link): Row => ({ id: link.id, kind: link.kind, label: link.label, url: link.url, note: link.note ?? "", visibleToInterns: link.visibleToInterns !== false, ...(Array.isArray(link.members) ? { members: link.members } : {}), ...(link.teamIds ? { teamIds: link.teamIds } : {}), ...(link.kind === "repository" ? { role: link.role ?? "push" } : {}), audienceVersion: version(link) });
const linkField = (link: Link) => ({ label: "Link", value: linkText(link) });
const chosen = (project: Project, ids: readonly string[]) => ids.map(one => memberOf(project, one));

export const LINK_CHANGES: Record<string, ChangeRule> = {
  add_project_link: {
    page: PAGE, title: "Add a link to a project", level: "approve", test: "people", repeat: "key",
    description: "Adds one link (repository, document, design, board, environment) to a project: for everyone on it, for some interns, or for staff only. Nobody is emailed or notified. A repository also gives access on GitHub when that's connected. For a team use share_links_with_team.",
    words: "github repo resource url document figma", methods: ["project.link.save"],
    params: { project_id: projectId, link: newLink, only_for: listOf({ type: "id" }, 100, "application_id of the only interns who get it. Default: everyone on the project.") }, required: ["project_id", "link"],
    async plan(input, ctx) {
      const project = wholeProject(await projectOf(ctx, input.project_id)), link = toLink(input.link, ctx.actor as Principal), some = input.only_for ? chosen(project, input.only_for) : null;
      if (some && !link.visibleToInterns) throw invalid("A staff-only link can't also be for some interns.");
      if ((project.row.links ?? []).length >= 20) refuse(`${project.name} already has 20 links, which is the most it can hold.`);
      const saved = { ...link, ...(some ? { members: some.map(person => person.id) } : {}) }, users = !link.visibleToInterns ? [] : some ?? project.team;
      return {
        params: { projectId: project.id, link: saved, ...testMode(ctx) }, ...projectRecord(project), detail: { name: project.name, label: link.label }, title: `Add the link ${link.label} to ${project.name}`,
        fields: [onProject(project), { label: "Link", value: linkText(link) }, { label: "Who can use it", value: usersText(saved, users) }, ...(link.kind === "repository" ? [{ label: "Access level", value: levelOf(link.role) }] : []), told(0, ""), ...githubFor(users.length ? [link] : [])],
      };
    },
    outcome: (_result, plan) => `${plan.detail?.label} was added to ${plan.detail?.name}.`,
  },

  edit_project_link: {
    page: PAGE, title: "Edit a project link", level: "approve", test: "people", repeat: "key",
    description: "Changes a project link's name, address, note, type or, for a repository, the access level everyone gets. Who can use it stays the same: see set_link_audience. Nobody is notified.",
    words: "rename url address note repository role", methods: ["project.link.save", "project.list"],
    params: { project_id: projectId, link_id: linkId, label: text(120), url: { type: "url" }, note: text(500), clear_note: bool(), kind: oneOf(LINK_KINDS), access_level: level }, required: ["project_id", "link_id"],
    async plan(input, ctx) {
      const project = wholeProject(await projectOf(ctx, input.project_id)), { link, users } = await linkOf(ctx, project, input.link_id), next = asSaved(link);
      if (input.label) next.label = input.label;
      if (input.url) next.url = safeUrl(input.url);
      if (input.note) next.note = input.note; else if (input.clear_note) next.note = "";
      if (input.kind) next.kind = input.kind;
      if (next.kind !== "repository") { if (input.access_level) throw invalid("\"access_level\" is only for a repository."); delete next.role; }
      else { next.role = input.access_level ? roleKey(input.access_level) : next.role ?? "push"; if (next.role !== (link.role ?? "push") || next.url !== link.url) mayGive(next.role, ctx.actor as Principal); }
      const changes = [["Name", link.label, next.label], ["Address", link.url, next.url], ["Note", link.note, next.note], ["Type", link.kind, next.kind], ...(next.kind === "repository" ? [["Access level", link.kind === "repository" ? levelOf(link.role) : "", levelOf(next.role)]] : [])].filter(([, before, after]) => str(before) !== str(after));
      if (!changes.length) refuse(`Nothing would change on ${link.label}.`);
      return {
        params: { projectId: project.id, link: next, ...testMode(ctx) }, ...projectRecord(project), detail: { name: project.name, label: next.label }, title: `Edit the link ${link.label} on ${project.name}`,
        fields: [onProject(project), linkField(link), ...changes.map(([label, before, after]) => turns(label!, before, after)), { label: "Who can use it", value: usersText(link, users) }, told(0, ""), ...githubFor(users.length ? [link, next] : [])],
      };
    },
    outcome: (_result, plan) => `The link ${plan.detail?.label} on ${plan.detail?.name} is saved.`,
  },

  set_link_audience: {
    page: PAGE, title: "Set who can use a project link", level: "approve", test: "people", repeat: "key",
    description: "Opens a project link to everyone on the project, or makes it staff only. It replaces the list of people and teams it was shared with. To add or remove some interns use change_link_people. Nobody is notified.",
    words: "visibility share hide everyone staff only", methods: ["project.link.save", "project.list"],
    params: { project_id: projectId, link_id: linkId, audience: oneOf(["everyone_on_project", "staff_only"]) }, required: ["project_id", "link_id", "audience"],
    async plan(input, ctx) {
      const project = wholeProject(await projectOf(ctx, input.project_id)), { link, users } = await linkOf(ctx, project, input.link_id), open = input.audience === "everyone_on_project";
      const before = usersText(link, users), next = asSaved(link);
      delete next.members;
      if (link.teamIds) next.teamIds = [];
      next.visibleToInterns = open;
      const after = usersText({ visibleToInterns: open }, project.team);
      if (before === after) refuse(`${link.label} is already ${open ? "open to everyone on the project" : "for staff only"}.`);
      if (open) mayGive(link.kind === "repository" ? link.role : undefined, ctx.actor as Principal);
      return {
        params: { projectId: project.id, link: next, ...testMode(ctx) }, ...projectRecord(project), detail: { label: link.label, after: open ? "open to everyone on the project" : "for staff only" }, title: `${open ? "Open" : "Hide"} the link ${link.label} on ${project.name}`,
        fields: [onProject(project), linkField(link), { label: "Now", value: before }, { label: "Becomes", value: after }, told(0, ""), ...githubFor([link])],
      };
    },
    outcome: (_result, plan) => `${plan.detail?.label} is now ${plan.detail?.after}.`,
  },

  change_link_people: {
    page: PAGE, title: "Add or remove people on a project link", level: "approve", test: "people", repeat: "key",
    description: "Gives some interns on the project a link, or takes it from them. A link open to everyone becomes a list of the people who keep it. Nobody is notified. Someone who has it through a team is changed with unshare_links_from_team.",
    words: "access repository give revoke member", methods: ["project.link.members", "project.list"],
    params: { project_id: projectId, link_id: linkId, add: listOf({ type: "id" }, 100, "application_id of interns on the project."), remove: listOf({ type: "id" }, 100), access_level: oneOf(ACCESS_LEVELS, "For the people added. Default: the link's own level.") }, required: ["project_id", "link_id"],
    async plan(input, ctx) {
      if (!input.add && !input.remove) throw invalid("Say who to \"add\" or \"remove\".");
      const project = wholeProject(await projectOf(ctx, input.project_id)), { link, users, resourceTeams } = await linkOf(ctx, project, input.link_id);
      const add = chosen(project, input.add ?? []), remove = chosen(project, input.remove ?? []), role = input.access_level ? roleKey(input.access_level) : undefined;
      if (add.some(person => remove.includes(person))) throw invalid("The same person can't be added and removed.");
      if (role) { repository(link); if (!add.length) throw invalid("\"access_level\" is for the people added. To change it for others use set_repository_access."); }
      if (add.length) mayGive(role ?? (link.kind === "repository" ? link.role : undefined), ctx.actor as Principal);
      const already = add.filter(person => users.includes(person));
      if (already.length && !role) refuse(`${names(toPeople(already))} can already use ${link.label}.`);
      const without = remove.filter(person => !users.includes(person));
      if (without.length) refuse(`${names(toPeople(without))} can't use ${link.label} now, so there is nothing to remove.`);
      const inherited = remove.filter(person => resourceTeams.some(team => team.status === "Active" && link.teamIds?.includes(team.id) && team.members.includes(person.id)));
      if (inherited.length) refuse(`${names(toPeople(inherited))} can use ${link.label} through their team. Use unshare_links_from_team to take it from the team.`);
      const after = [...users.filter(person => !remove.includes(person)), ...add.filter(person => !users.includes(person))];
      return {
        params: { projectId: project.id, linkId: link.id, add: add.map(person => person.id), remove: remove.map(person => person.id), ...(role ? { role } : {}), expectedVersion: version(link), ...testMode(ctx) }, ...projectRecord(project), detail: { label: link.label, added: add.length, removed: remove.length },
        title: `Change who can use ${link.label}`,
        fields: [onProject(project), linkField(link), ...(add.length ? [{ label: `Added (${add.length})`, value: names(toPeople(add), 100) }] : []), ...(remove.length ? [{ label: `Removed (${remove.length})`, value: names(toPeople(remove), 100) }] : []), ...(add.length && link.kind === "repository" ? [{ label: "Access level", value: levelOf(role ?? link.role) }] : []), { label: "Can use it then", value: after.length ? names(toPeople(after)) : "Staff only" }, told(0, ""), ...githubFor([link])],
        ...(!Array.isArray(link.members) && !link.teamIds && link.visibleToInterns !== false ? { note: "It's open to everyone on the project now. From then on, interns who join later don't get it by themselves." } : {}),
      };
    },
    outcome: (_result, plan) => `${plan.detail?.label}: ${plural(plan.detail?.added ?? 0, "person", "people")} added, ${plan.detail?.removed ?? 0} removed.`,
  },

  set_repository_access: {
    page: PAGE, title: "Set interns' access to a repository", level: "approve", test: "people", repeat: "key",
    description: "Sets the access level, a pause or a last day of access for some interns who can use a project's repository, or resets them to the repository's own settings. The portal applies it on GitHub when connected and notifies them when access pauses or ends.",
    words: "github permission role write read pause expire collaborator", methods: ["project.link.overrides", "project.list"],
    params: { project_id: projectId, link_id: linkId, application_ids: listOf({ type: "id" }, 100), access_level: level, paused: bool("true pauses their access, false gives it back."), until: day("Last day of access."), no_end_date: bool("Remove the last day."), reset: bool("Drop everything set for them.") }, required: ["project_id", "link_id", "application_ids"],
    async plan(input, ctx) {
      const asked = ["access_level", "paused", "until", "no_end_date"].filter(name => input[name] !== undefined && input[name] !== false || name === "paused" && input.paused === false);
      if (input.reset ? asked.length : !asked.length) throw invalid(input.reset ? "\"reset\" can't be combined with other settings." : "Say what to change: \"access_level\", \"paused\", \"until\", \"no_end_date\" or \"reset\".");
      if (input.until && input.no_end_date) throw invalid("Give either \"until\" or \"no_end_date\".");
      const project = await projectOf(ctx, input.project_id), { link, users } = await linkOf(ctx, project, input.link_id), people = chosen(project, input.application_ids), date = today(ctx);
      repository(link);
      const outside = people.filter(person => !users.includes(person));
      if (outside.length) refuse(`${names(toPeople(outside))} can't use ${link.label}. Add them with change_link_people first.`);
      if (input.until && (input.until < date || input.until > addDays(date, MAX_ACCESS_DAYS))) throw invalid("\"until\" must be a day from today to two years ahead.");
      const role = input.access_level ? roleKey(input.access_level) : undefined;
      mayGive(role, ctx.actor as Principal);
      const change = { ...(role ? { role } : {}), ...(input.paused !== undefined ? { paused: input.paused } : {}), ...(input.until ? { until: input.until } : input.no_end_date ? { until: null } : {}) };
      const own = (person: Intern) => link.overrides?.[person.id] ?? {}, say = (value: Row) => [levelOf(value.role ?? link.role), value.paused ? "paused" : "", value.until ? `until ${onDay(value.until)}` : ""].filter(Boolean).join(", ");
      const now = [...new Set(people.map(person => say(own(person))))], then = [...new Set(people.map(person => say(input.reset ? {} : { ...own(person), ...change })))];
      if (now.length === 1 && then.length === 1 && now[0] === then[0]) refuse(`Their access to ${link.label} is already like that.`);
      return {
        params: { projectId: project.id, linkId: link.id, applicationIds: people.map(person => person.id), ...(input.reset ? { reset: true } : { change }) }, people: toPeople(people), records: [{ kind: "project", id: project.id }], detail: { label: link.label, count: people.length, after: then.join("; ") },
        title: `${input.reset ? "Reset" : "Change"} access to ${link.label}`,
        fields: [who(toPeople(people)), { label: "Repository", value: `${link.label}: ${link.url}` }, { label: "Now", value: people.length <= 10 ? people.map(person => `${person.name}: ${say(own(person))}`).join("; ") : now.join("; ") }, { label: "Becomes", value: then.join("; ") }, { label: "GitHub", value: "If GitHub is connected, the portal applies this there and notifies them in the portal if their access pauses or ends." }],
      };
    },
    outcome: (_result, plan) => `Access to ${plan.detail?.label} for ${plural(plan.detail?.count ?? 0, "intern")} is now: ${plan.detail?.after}.`,
  },

  mark_repository_access: {
    page: PAGE, title: "Mark repository access as given", level: "approve", test: "people", repeat: "key",
    description: "Records by hand whether one intern has been given access to a repository that the portal doesn't manage. \"granted\" notifies the intern. It changes nothing on GitHub: for that use change_link_people or set_repository_access.",
    words: "tracked manually granted pending invited", methods: ["project.link.access", "project.list"],
    params: { project_id: projectId, link_id: linkId, application_id: applicationId, status: oneOf(["pending", "granted"]) }, required: ["project_id", "link_id", "application_id", "status"],
    async plan(input, ctx) {
      const project = await projectOf(ctx, input.project_id), { link, users } = await linkOf(ctx, project, input.link_id), person = memberOf(project, input.application_id);
      repository(link);
      if (!users.includes(person)) refuse(`${person.name} can't use ${link.label}. Add them with change_link_people first.`);
      const before = str(link.access?.[person.id]?.status) || "pending";
      if (before === input.status) refuse(`${person.name}'s access to ${link.label} is already marked ${before}.`);
      return {
        params: { projectId: project.id, linkId: link.id, applicationId: person.id, status: input.status }, people: toPeople([person]), records: [{ kind: "project", id: project.id }], detail: { name: person.name, label: link.label },
        title: `Mark ${person.name}'s access to ${link.label} as ${input.status}`,
        fields: [who(toPeople([person])), { label: "Repository", value: `${link.label}: ${link.url}` }, turns("Access", before, input.status), input.status === "granted" ? told(1, "\"Repository access granted\"") : told(0, "")], note: "This is only a record in the portal. Nothing changes on GitHub.",
      };
    },
    outcome: (_result, plan) => `${plan.detail?.name}'s access to ${plan.detail?.label} is marked ${plan.params.status}.`,
  },

  remove_project_link: {
    page: PAGE, title: "Remove a project link", level: "approve", test: "people", repeat: "key",
    description: "Removes one link from a project for everyone. For a repository, access given through it ends on GitHub when connected. Nobody is notified. It can only be added again by hand.",
    words: "delete link resource repository", methods: ["project.link.delete", "project.list"], params: { project_id: projectId, link_id: linkId }, required: ["project_id", "link_id"],
    async plan(input, ctx) {
      const project = wholeProject(await projectOf(ctx, input.project_id)), { link, users } = await linkOf(ctx, project, input.link_id);
      return {
        params: { projectId: project.id, linkId: link.id, expectedVersion: version(link) }, ...projectRecord(project), detail: { name: project.name, label: link.label }, title: `Remove the link ${link.label} from ${project.name}`,
        fields: [onProject(project), linkField(link), { label: "Who can use it now", value: usersText(link, users) }, told(0, ""), ...(users.length ? githubFor([link]) : [])],
      };
    },
    outcome: (_result, plan) => `${plan.detail?.label} was removed from ${plan.detail?.name}.`,
  },

  share_links_with_team: {
    page: PAGE, title: "Share project links with a team", level: "approve", test: "people", repeat: "key",
    description: "Gives a team that is on the project some of its links, new links, or both. People who gain something get one portal notification; no email. Links already open to them are left as they are. Give link_ids, new_links or both.",
    words: "resources repository team access", methods: ["project.link.shareTeam", "project.list"],
    params: { project_id: projectId, team_id: teamId, link_ids: listOf(linkId, 20), new_links: listOf({ type: "object", required: ["kind", "label", "url"], fields: { kind: oneOf(LINK_KINDS), label: text(120), url: { type: "url" }, note: text(500), access_level: level } }, 20) }, required: ["project_id", "team_id"],
    async plan(input, ctx) {
      if (!input.link_ids && !input.new_links) throw invalid("Give \"link_ids\", \"new_links\" or both.");
      const { project, team, links, users } = await sharing(input, ctx), added = (input.new_links ?? []).map((link: Row) => toLink(link, ctx.actor as Principal));
      const same = added.find((link: Row) => (project.row.links ?? []).some((old: Row) => str(old.url).replace(/\/+$/, "").toLowerCase() === str(link.url).replace(/\/+$/, "").toLowerCase()));
      if (same) refuse(`${same.url} is already a link of ${project.name}. Share that one with link_ids; project_links has its id.`);
      const hidden = links.find(link => link.visibleToInterns === false);
      if (hidden) refuse(`${hidden.label} is for staff only. Open it with set_link_audience first.`);
      const has = links.filter(link => link.teamIds?.includes(team.id) || (!link.teamIds?.length && !Array.isArray(link.members))), rest = links.filter(link => !has.includes(link));
      if (!rest.length && !added.length) refuse(`${team.name} can already use ${links.map(link => link.label).join(", ")}.`);
      for (const link of rest) if (link.kind === "repository") mayGive(link.role, ctx.actor as Principal);
      if ((project.row.links ?? []).length + added.length > 20) refuse("A project can hold at most 20 links.");
      const gains = team.members.filter(one => added.length || rest.some(link => !users(link).some(person => person.id === one)));
      return {
        params: { projectId: project.id, teamId: team.id, linkIds: links.map(link => link.id), links: added.map(({ visibleToInterns: _shown, ...link }: Row) => link), expectedVersions: Object.fromEntries(links.map(link => [link.id, version(link)])), ...testMode(ctx) }, ...projectRecord(project), detail: { team: team.name },
        title: `Share ${plural(rest.length + added.length, "link")} with ${team.name}`,
        fields: [onProject(project), { label: "Team", value: `${team.name}: ${teamPeople(project, team.members)}` }, { label: `Links (${rest.length + added.length})`, value: [...rest.map(linkText), ...added.map((link: Row) => `New: ${linkText(link)}`)].join("\n") }, told(gains.length, "\"New project resources\""), ...githubFor([...rest, ...added])],
        ...(has.length ? { note: `They can already use ${has.map(link => link.label).join(", ")}.` } : {}),
      };
    },
    outcome: (result, plan) => `${plan.detail?.team} now has ${plural((Number(result?.created) || 0) + (Number(result?.shared) || 0), "more link")}. ${Number(result?.connectedCount) || 0} of its ${Number(result?.recipientCount) || 0} people have connected GitHub.`,
  },

  unshare_links_from_team: {
    page: PAGE, title: "Stop sharing project links with a team", level: "approve", test: "people", repeat: "key",
    description: "Takes project links back from a team they were shared with. People who also have a link on their own or through another team keep it. A link left with nobody becomes staff only. Nobody is notified.",
    words: "revoke remove resources team access", methods: ["project.link.unshareTeam", "project.list"],
    params: { project_id: projectId, team_id: teamId, link_ids: listOf(linkId, 20) }, required: ["project_id", "team_id", "link_ids"],
    async plan(input, ctx) {
      const { project, team, links } = await sharing(input, ctx), not = links.filter(link => !link.teamIds?.includes(team.id));
      if (not.length) refuse(`${not.map(link => link.label).join(", ")} ${not.length === 1 ? "isn't" : "aren't"} shared with ${team.name}.`);
      return {
        params: { projectId: project.id, teamId: team.id, linkIds: links.map(link => link.id), expectedVersions: Object.fromEntries(links.map(link => [link.id, version(link)])), ...testMode(ctx) }, ...projectRecord(project), detail: { team: team.name },
        title: `Stop sharing ${plural(links.length, "link")} with ${team.name}`,
        fields: [onProject(project), { label: "Team", value: `${team.name}: ${teamPeople(project, team.members)}` }, { label: `Links (${links.length})`, value: links.map(linkText).join("\n") }, told(0, ""), ...(links.some(link => link.kind === "repository") ? [GITHUB] : [])],
      };
    },
    outcome: (result, plan) => `${plural(Number(result?.unshared) || 0, "link")} no longer shared with ${plan.detail?.team}.`,
  },
};

const teamPeople = (project: Project, ids: readonly string[]) => names(toPeople(project.team.filter(person => ids.includes(person.id)))) || "nobody active on the project";
async function sharing(input: Row, ctx: Parameters<ChangeRule["plan"]>[1]) {
  if (!can(ctx.actor as Principal, "projects.manage")) refuse("This person's role can't manage projects.");
  const project = wholeProject(await projectOf(ctx, input.project_id)), { resourceTeams, users } = await audiences(ctx, project);
  const team = resourceTeams.find(row => row.id === input.team_id && row.status === "Active") ?? missing(`That team isn't on ${project.name}, or is archived. Put it on the project with assign_project_to_team first.`);
  const links: Link[] = (input.link_ids ?? []).map((one: string) => (project.row.links ?? []).find((link: Row) => link.id === one) ?? missing(`${project.name} has no link ${one}. Look up the project's links with project_links.`));
  return { project, team, links, users };
}
