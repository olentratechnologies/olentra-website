import { DomainError } from "../../../shared/errors";
import { repositoryNameProblem } from "../../github/repositories";
import { invalid } from "../param-check";
import type { ChangeRule, PlanContext } from "../write-rules";
import { int } from "./content-shared";
import { bool, id, oneOf, refuse, str, text } from "./helpers";
import { ACCESS_LEVELS, GITHUB, levelOf, onProject, projectOf, projectRecord, roleKey, turns, usersText, wholeProject, type Row } from "./interns-common";

/**
 * GitHub repositories themselves. Every handler is in modules/github/repositories.ts, which says what
 * keeps it safe. Each one is asked for with GitHub's own id of the repository on the card, so it is
 * refused if another repository has taken the name since. GitHub remembers no request key, so none of
 * these is ever tried twice. Admins only.
 */
const PAGE = "Projects → Repositories", MAX_LINKS = 20;
const repository = text(200, "owner/name, or just the name, from the github_repositories lookup."), description = text(350, "One line."), homepage = { type: "url", about: "The website shown beside the repository." } as const;
const username = text(60, "Their GitHub username, as the person gave it.");
type Seen = { repository: Row; protection: Row; people: Row[]; invites: Row[]; projects: { id: string; name: string }[] };
const see = (ctx: PlanContext, name: string): Promise<Seen> => ctx.read("github.repository.get", { repository: name });
const at = (repo: Row) => ({ repository: repo.fullName, repositoryId: repo.id });
const named = (repo: Row) => ({ label: "Repository", value: `${repo.fullName} (${repo.private ? "private" : "public"}${repo.archived ? ", archived" : ""})` });
const usedBy = (seen: Seen) => ({ label: "Projects that link to it", value: seen.projects.map(project => project.name).join(", ") || "None" });
const access = (seen: Seen) => ({ label: `People with access (${seen.people.length})`, value: seen.people.slice(0, 20).map(person => `@${person.login} (${levelOf(person.role)})`).join(", ") + (seen.people.length > 20 ? ` and ${seen.people.length - 20} more` : "") || "Nobody" });
const open = (repo: Row) => { if (repo.archived) refuse(`${repo.fullName} is archived, so it is read-only. restore_repository opens it again.`); };
const rulesOf = (rules: Row) => rules.state === "on" ? `Pull requests only, ${rules.approvals ? `with ${rules.approvals} approval${rules.approvals === 1 ? "" : "s"}` : "no approval needed"}. ${rules.admins ? "Admins too" : "Admins can go around it"}. No deleting it or rewriting its history` : "Not protected: anyone with Write access can push to it";
const protectable = ({ repository: repo, protection: rules }: Seen) => {
  open(repo);
  if (rules.state === "unavailable") refuse(`${repo.fullName} can't be protected. ${rules.why}`);
  if (rules.custom) refuse(`${repo.defaultBranch} in ${repo.fullName} has rules set on GitHub that the portal can't keep. Change them on GitHub.`);
};
const onOff = (value: boolean) => value ? "On" : "Off";
const plain = (value: string) => value.replace(/^@/, "").replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "").replace(/\/$/, "");

export const REPOSITORY_CHANGES: Record<string, ChangeRule> = {
  create_repository: {
    page: PAGE, title: "Create a GitHub repository", level: "approve", test: "refuse", repeat: "never",
    description: "Creates a new private repository in the company's GitHub organization, and links it to a project if one is given, which invites that project's interns to it. To make it public afterwards use set_repository_visibility.",
    words: "new repo github code make add project", methods: ["github.repository.create", "github.accounts", "project.link.save"],
    params: {
      name: text(100, "Letters, numbers, dots, hyphens and underscores, such as habit-tracker."), description, account: text(60, "Which organization. Only needed when the portal uses several."), readme: bool("Start it with a README, so it can be cloned right away. Default true."),
      template: text(200, "A repository marked as a template, as owner/name. The new one starts with a copy of its files."),
      project_id: id("project_id, from the projects lookup, to link it to that project."), access_level: oneOf(ACCESS_LEVELS, "What the project's interns get. Default Write. Only with project_id."),
    },
    required: ["name"],
    async plan(input, ctx) {
      const problem = repositoryNameProblem(input.name);
      if (problem) throw invalid(problem);
      if (input.access_level && !input.project_id) throw invalid("\"access_level\" is for a project's interns, so give \"project_id\" too.");
      const { accounts }: { accounts: Row[] } = await ctx.read("github.accounts"), places = accounts.filter(row => row.enabled && row.installed && !row.suspended && row.type === "Organization");
      const chosen = input.account ? accounts.filter(row => row.key === plain(input.account).toLowerCase()) : places;
      if (input.account && chosen[0] && !places.includes(chosen[0])) refuse(chosen[0].type === "User" ? `${chosen[0].login} is a personal account. GitHub lets the portal create repositories in an organization only.` : `The portal doesn't use ${chosen[0].login} right now, or its GitHub app isn't installed there.`);
      if (!chosen.length) refuse(input.account ? `The portal doesn't know the GitHub account ${input.account}.` : "The portal has no GitHub organization to create repositories in. Install its GitHub app on one first.");
      if (chosen.length > 1) refuse(`Say which organization: ${chosen.map(row => row.login).join(", ")}.`);
      const account = chosen[0]!, full = `${account.login}/${input.name}`;
      if (await see(ctx, full).then(() => true, error => { if (error instanceof DomainError && error.code === "NOT_FOUND") return false; throw error; })) refuse(`${full} exists already.`);
      if (input.template && input.readme !== undefined) throw invalid("A repository made from a template starts with the template's files, so leave \"readme\" out.");
      const template = input.template ? (await see(ctx, input.template)).repository : null;
      if (template && !template.template) refuse(`${template.fullName} isn't a template yet. change_repository can mark it as one.`);
      if (template && !account.readsCode) refuse(`The portal's GitHub app may not read code in ${account.login}, which copying a template needs. On GitHub, open the app's settings, set the repository permission "Contents" to read-only, and approve it for the organization.`);
      const project = input.project_id ? wholeProject(await projectOf(ctx, input.project_id)) : null, role = roleKey(input.access_level ?? "Write");
      if (project && (project.row.links ?? []).length >= MAX_LINKS) refuse(`${project.name} already has ${MAX_LINKS} links, which is the most it can hold.`);
      return {
        params: { account: account.login, name: input.name, description: input.description ?? "", ...(template ? { template: template.fullName, templateId: template.id } : { readme: input.readme !== false }) }, ...(project ? projectRecord(project) : {}), detail: { full, ...(project ? { projectId: project.id, project: project.name, role } : {}) }, title: `Create the repository ${full}`,
        fields: [
          { label: "Repository", value: full }, { label: "Description", value: input.description || "None" }, { label: "Who can see it", value: "Private: only people given access, and the organization's owners" }, { label: "Starts with", value: template ? `A copy of ${template.fullName}'s files` : input.readme === false ? "Nothing in it" : "A README" },
          ...(project ? [onProject(project), { label: "Who gets access", value: usersText({ visibleToInterns: true }, project.team) }, { label: "Access level", value: levelOf(role) }, GITHUB] : [{ label: "Who gets access", value: "Nobody yet. Link it to a project, or add people one by one" }]),
          { label: "Emails", value: project?.team.length ? "None from the portal. GitHub emails an invite to interns who connected their account" : "None" },
        ],
      };
    },
    async run(plan, ctx) {
      const made = await ctx.execute("github.repository.create", plan.params, ctx.key), { projectId, role } = plan.detail as Row;
      if (!projectId) return made;
      // The repository exists now. If linking fails, that is said, and nothing is undone.
      try { await ctx.execute("project.link.save", { projectId, link: { kind: "repository", label: made.repository.name, url: made.repository.url, note: "", visibleToInterns: true, role } }, `${ctx.key}-link`); return { ...made, linked: true }; }
      catch (error) { return { ...made, linked: false, why: error instanceof DomainError ? error.message : "The portal didn't confirm it." }; }
    },
    outcome: (result, plan) => `${result.repository.fullName} was created as a private repository.${result.linked === true ? ` It is linked to ${plan.detail!.project}, and its interns are invited within a few minutes.` : result.linked === false ? ` It could not be linked to ${plan.detail!.project}: ${result.why} Add it with add_project_link.` : ""}`,
  },
  change_repository: {
    page: PAGE, title: "Change a repository's details", level: "approve", test: "refuse", repeat: "never",
    description: "Renames a GitHub repository, or changes its description, website, whether it has issues and a wiki, or whether new repositories can be started from it as a template. Only what is given changes. Nobody's access changes.",
    words: "rename repo github settings issues wiki template", methods: ["github.repository.update", "github.repository.get"],
    params: { repository, name: text(100, "The new name."), description, clear_description: bool(), homepage, clear_homepage: bool(), issues: bool(), wiki: bool(), template: bool("Whether new repositories can be started from it.") }, required: ["repository"],
    async plan(input, ctx) {
      const seen = await see(ctx, input.repository), repo = seen.repository, patch: Row = {}, changes: { label: string; value: string }[] = [];
      open(repo);
      const set = (key: string, label: string, before: any, after: any, show = (value: any) => str(value)) => { if (after === undefined || after === before) return; patch[key] = after; changes.push(turns(label, show(before), show(after))); };
      if (input.name) { const problem = repositoryNameProblem(input.name); if (problem) throw invalid(problem); }
      set("name", "Name", repo.name, input.name || undefined);
      set("description", "Description", repo.description, input.clear_description ? "" : input.description || undefined);
      set("homepage", "Website", repo.homepage, input.clear_homepage ? "" : input.homepage);
      set("issues", "Issues", repo.issues, input.issues, onOff);
      set("wiki", "Wiki", repo.wiki, input.wiki, onOff);
      set("template", "Template for new repositories", repo.template, input.template, onOff);
      if (!changes.length) refuse(`Nothing would change on ${repo.fullName}.`);
      return { params: { ...at(repo), ...patch }, title: `Change ${repo.fullName}`, fields: [named(repo), ...changes, usedBy(seen), { label: "Emails", value: "None" }], ...(patch.name ? { note: "GitHub sends the old address on to the new one, but anything set up with the old name, such as a deployment, may need the new one." } : {}) };
    },
    outcome: result => `${result.repository.fullName} is saved.`,
  },
  set_repository_visibility: {
    page: PAGE, title: "Make a repository public or private", level: "typed", test: "refuse", repeat: "never",
    description: "Makes a GitHub repository public, so anyone on the internet can read all its code and history, or private again.",
    words: "github repo open source hide visible", methods: ["github.repository.setVisibility", "github.repository.get"], params: { repository, visibility: oneOf(["public", "private"]) }, required: ["repository", "visibility"],
    async plan(input, ctx) {
      const seen = await see(ctx, input.repository), repo = seen.repository, hide = input.visibility === "private";
      open(repo);
      if (repo.private === hide) refuse(`${repo.fullName} is already ${input.visibility}.`);
      return { params: { ...at(repo), private: hide }, phrase: repo.fullName, title: `Make ${repo.fullName} ${input.visibility}`, fields: [named(repo), turns("Who can see it", hide ? "Anyone on the internet" : "Only people with access", hide ? "Only people with access" : "Anyone on the internet"), usedBy(seen)], note: hide ? "Copies people already made stay where they are." : "Everything ever saved in it becomes public, including old versions. Check that it holds no passwords or keys: once public, they can't be taken back." };
    },
    outcome: result => `${result.repository.fullName} is ${result.repository.private ? "private" : "public"}.`,
  },
  protect_main_branch: {
    page: PAGE, title: "Protect a repository's main branch", level: "approve", test: "refuse", repeat: "never",
    description: "Protects a GitHub repository's main branch: changes reach it only through pull requests, with as many approvals as you say, and nobody can delete it or rewrite its history. Also changes those two settings. GitHub offers it for private repositories on a paid plan only.",
    words: "github repo branch protection rules pull request review approvals force push lock", methods: ["github.repository.setProtection", "github.repository.get"],
    params: { repository, approvals: int(0, 6, "How many people must approve a pull request. Default 1, or what it has now."), include_admins: bool("Whether admins of the repository have to follow it too. Default false, or what it has now.") }, required: ["repository"],
    async plan(input, ctx) {
      const seen = await see(ctx, input.repository), repo = seen.repository, now = seen.protection, approvals = input.approvals ?? (now.state === "on" ? now.approvals : 1), admins = input.include_admins ?? (now.state === "on" && now.admins);
      protectable(seen);
      if (now.state === "on" && now.approvals === approvals && now.admins === admins) refuse(`${repo.defaultBranch} in ${repo.fullName} is protected that way already.`);
      return { params: { ...at(repo), on: true, approvals, admins }, title: `Protect ${repo.defaultBranch} in ${repo.fullName}`, fields: [named(repo), { label: "Branch", value: repo.defaultBranch }, { label: "Now", value: rulesOf(now) }, { label: "Becomes", value: rulesOf({ state: "on", approvals, admins }) }, usedBy(seen), { label: "Emails", value: "None" }], note: "People who push straight to this branch today will have to open a pull request instead." };
    },
    outcome: result => `${result.branch} in ${result.repository.fullName} is protected.`,
  },
  unprotect_main_branch: {
    page: PAGE, title: "Stop protecting a repository's main branch", level: "approve", test: "refuse", repeat: "never",
    description: "Takes the protection off a GitHub repository's main branch, so people with Write access can push straight to it, rewrite its history or delete it.",
    words: "github repo branch protection rules remove unlock", methods: ["github.repository.setProtection", "github.repository.get"], params: { repository }, required: ["repository"],
    async plan(input, ctx) {
      const seen = await see(ctx, input.repository), repo = seen.repository;
      protectable(seen);
      if (seen.protection.state === "off") refuse(`${repo.defaultBranch} in ${repo.fullName} isn't protected.`);
      return { params: { ...at(repo), on: false }, title: `Stop protecting ${repo.defaultBranch} in ${repo.fullName}`, fields: [named(repo), { label: "Branch", value: repo.defaultBranch }, { label: "Now", value: rulesOf(seen.protection) }, { label: "Becomes", value: rulesOf({ state: "off" }) }, access(seen), { label: "Emails", value: "None" }] };
    },
    outcome: result => `${result.branch} in ${result.repository.fullName} is no longer protected.`,
  },
  archive_repository: {
    page: PAGE, title: "Archive a repository", level: "approve", test: "refuse", repeat: "never",
    description: "Makes a GitHub repository read-only: everyone keeps their access and nobody can push. restore_repository undoes it.",
    words: "github repo close freeze read-only", methods: ["github.repository.setArchived", "github.repository.get"], params: { repository }, required: ["repository"],
    async plan(input, ctx) {
      const seen = await see(ctx, input.repository), repo = seen.repository;
      if (repo.archived) refuse(`${repo.fullName} is archived already.`);
      return { params: { ...at(repo), archived: true }, title: `Archive ${repo.fullName}`, fields: [named(repo), { label: "Becomes", value: "Read-only: nobody can push, open issues or merge" }, usedBy(seen), access(seen), { label: "Emails", value: "None" }], note: "It can be restored at any time." };
    },
    outcome: result => `${result.repository.fullName} is archived and read-only.`,
  },
  restore_repository: {
    page: PAGE, title: "Restore an archived repository", level: "approve", test: "refuse", repeat: "never",
    description: "Opens an archived GitHub repository again, so people with access can push to it.",
    words: "github repo unarchive reopen", methods: ["github.repository.setArchived", "github.repository.get"], params: { repository }, required: ["repository"],
    async plan(input, ctx) {
      const seen = await see(ctx, input.repository), repo = seen.repository;
      if (!repo.archived) refuse(`${repo.fullName} isn't archived.`);
      return { params: { ...at(repo), archived: false }, title: `Restore ${repo.fullName}`, fields: [named(repo), { label: "Becomes", value: "Open for changes again" }, access(seen), { label: "Emails", value: "None" }] };
    },
    outcome: result => `${result.repository.fullName} is open for changes again.`,
  },
  delete_repository: {
    page: PAGE, title: "Delete a repository", level: "typed", test: "refuse", repeat: "never",
    description: "Deletes a GitHub repository with all its code. Works only for one the portal created and no project links to. For any other, or to keep the code, use archive_repository.",
    words: "github repo remove erase", methods: ["github.repository.delete", "github.repository.get"], params: { repository }, required: ["repository"],
    async plan(input, ctx) {
      const seen = await see(ctx, input.repository), repo = seen.repository;
      if (!repo.createdByPortal) refuse(`${repo.fullName} wasn't created by the portal, so it can only be deleted on GitHub. archive_repository makes it read-only.`);
      if (seen.projects.length) refuse(`${repo.fullName} is linked to ${seen.projects.map(project => project.name).join(", ")}. Remove the link first.`);
      return { params: at(repo), phrase: repo.fullName, title: `Delete ${repo.fullName}`, fields: [named(repo), { label: "Last change", value: repo.updatedAt ? new Date(repo.updatedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }) : "Unknown" }, { label: "Deleted", value: "All code and history, issues, pull requests and everyone's access" }, access(seen)], note: "The portal can't undo this." };
    },
    outcome: result => `${result.repository.fullName} was deleted from GitHub.`,
  },
  add_person_to_repository: {
    page: PAGE, title: "Give someone access to a repository", level: "approve", test: "refuse", repeat: "never",
    description: "Invites one person to a GitHub repository by username, or changes the level they have. For staff and outside helpers. An intern gets access through their project: use add_project_link or set_repository_access.",
    words: "github repo collaborator invite share permission role", methods: ["github.repository.addPerson", "github.repository.get"], params: { repository, github_username: username, access_level: oneOf(ACCESS_LEVELS, "Ask when it wasn't said.") }, required: ["repository", "github_username", "access_level"],
    async plan(input, ctx) {
      const seen = await see(ctx, input.repository), repo = seen.repository, login = plain(input.github_username), same = (row: Row) => row.login.toLowerCase() === login.toLowerCase();
      open(repo);
      const now = seen.people.find(same), invited = seen.invites.find(same), role = roleKey(input.access_level);
      if (now?.role === role) refuse(`@${now.login} already has ${input.access_level} access to ${repo.fullName}.`);
      if (invited?.role === role && !invited.expired) refuse(`@${invited.login} is already invited to ${repo.fullName} with ${input.access_level} access.`);
      if (repo.ownerType === "User" && role !== "push") refuse(`${repo.fullName} belongs to a personal account, where GitHub gives everyone Write access.`);
      return { params: { ...at(repo), login, role }, title: `${now ? "Change" : "Give"} @${login}'s access to ${repo.fullName}`, fields: [named(repo), { label: "GitHub account", value: `@${login}` }, turns("Access", now ? levelOf(now.role) : invited ? "Invited, not accepted yet" : "None", input.access_level), { label: "Emails", value: now ? "None" : "None from the portal. GitHub emails them an invite" }], note: `Check the spelling: whoever owns that username gets the access.${["maintain", "admin"].includes(role) ? ` ${input.access_level} can change the repository's settings${role === "admin" ? " and delete it" : ""}.` : ""}` };
    },
    outcome: result => result.invited ? `@${result.login} was invited to ${result.repository.fullName}. They have access once they accept on GitHub.` : `@${result.login}'s access to ${result.repository.fullName} is saved.`,
  },
  remove_person_from_repository: {
    page: PAGE, title: "Take away someone's access to a repository", level: "approve", test: "refuse", repeat: "never",
    description: "Removes a person's access to a GitHub repository, or takes back an invite they haven't accepted. An intern who has it through a project is changed on the project's link instead.",
    words: "github repo collaborator revoke remove cancel invite", methods: ["github.repository.removePerson", "github.repository.get"], params: { repository, github_username: username }, required: ["repository", "github_username"],
    async plan(input, ctx) {
      const seen = await see(ctx, input.repository), repo = seen.repository, login = plain(input.github_username), same = (row: Row) => row.login.toLowerCase() === login.toLowerCase();
      const now = seen.people.find(same), invited = seen.invites.find(same);
      if (!now && !invited) refuse(`@${login} has no access to ${repo.fullName}.`);
      if (!invited && !now!.direct) refuse(`@${now!.login} has access because they belong to the organization, so it can only be taken away on GitHub.`);
      return { params: { ...at(repo), login: now?.login ?? invited!.login }, title: `Take away @${login}'s access to ${repo.fullName}`, fields: [named(repo), turns("Access", now ? levelOf(now.role) : "Invited, not accepted yet", now && !now.direct ? "What the organization gives them" : "None"), { label: "Emails", value: "None" }], note: "Copies they already made stay with them." };
    },
    outcome: result => `@${result.login} no longer has access to ${result.repository.fullName}.`,
  },
};
