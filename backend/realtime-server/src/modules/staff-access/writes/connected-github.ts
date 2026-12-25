import { mentorScope } from "../../access/mentor-scope";
import { githubLogin } from "../../github/github-access";
import { parseGithubRepo } from "../../github/github-app";
import { effectiveAccess } from "../../github/repository-roles.mjs";
import { grantKey } from "../../github/team-revocations";
import { civilToday } from "../../programs/schedule.mjs";
import { invalid } from "../param-check";
import type { ChangeRule, PlanContext } from "../write-rules";
import { applicationId, applicationsFor, bool, everyone, id, missing, peopleOf, refuse, str, text } from "./helpers";
import { levelOf } from "./interns-common";

/**
 * Changes to GitHub access. Every handler is in modules/github/github-access.ts, read end to end
 * with the sync behind it (`reconcile`), which gives and takes repository access every two minutes.
 *
 * Projects show their repositories by name, not by link id, so an action takes "owner/repository".
 */
const PAGE = "Projects → Repositories";
type Row = Record<string, any>;
const projectId = id("project_id, from the projects tool."), repository = text(200, "owner/repository, as the project's link shows it. Only needed when the project has several.");
const SYNC = "Within a few minutes, at the next GitHub sync";
const login = (value: string) => { const name = githubLogin(value); if (!name) throw invalid("Give a GitHub username, such as octocat."); return name; };

/** The project and one of its repository links. A mentor finds only projects their own interns are on. */
async function linkOf(ctx: PlanContext, id: string, wanted?: string): Promise<{ project: Row; link: Row; owner: string; repo: string; name: string }> {
  const project = await ctx.collection("projects").findOne({ _id: id }), mine = await mentorScope(ctx.actor, ctx.collection("interns"));
  if (!project || (mine && !(project.team ?? []).some((one: string) => mine.includes(one)))) return missing(`There is no project ${id}. Use the projects tool to find its project_id.`);
  if (project.test === true || await ctx.collection("applications").findOne({ _id: { $in: project.team ?? [] }, test: true }, { projection: { _id: 1 } })) refuse("GitHub access isn't managed for test projects.");
  const links: Row[] = (project.links ?? []).filter((link: Row) => link.kind === "repository").map((link: Row) => ({ link, at: parseGithubRepo(link.url) })).filter((item: Row) => item.at);
  if (!links.length) refuse(`${project.name} has no GitHub repository.`);
  const key = wanted ? str(wanted).toLowerCase().replace(/^https?:\/\/github\.com\//, "").replace(/\.git$|\/$/g, "") : null, found = key ? links.filter(item => `${item.at.owner}/${item.at.repo}`.toLowerCase() === key) : links;
  const all = links.map(item => `${item.at.owner}/${item.at.repo}`).join(", ");
  if (!found.length) missing(`${project.name} has no repository ${wanted}. It has ${all}.`);
  if (found.length > 1) refuse(`Say which repository: ${project.name} has ${all}.`);
  const { link, at } = found[0]!;
  return { project, link, owner: at.owner, repo: at.repo, name: `${at.owner}/${at.repo}` };
}
async function grantOf(ctx: PlanContext, input: Row) {
  const [row] = await applicationsFor(ctx, [input.application_id]), found = await linkOf(ctx, input.project_id, input.repository);
  if (!(found.project.team ?? []).includes(row!.id)) refuse(`${row!.name} isn't on ${found.project.name}.`);
  if (!await ctx.collection("interns").findOne({ applicationId: row!.id, status: "Active" })) refuse(`${row!.name}'s internship isn't active, so they can't be given repository access.`);
  return { ...found, row: row!, people: peopleOf([row!]), grant: await ctx.collection("github_grants").findOne({ _id: grantKey(found.owner, found.repo, row!.id) }) as Row | null };
}

export const GITHUB_CHANGES: Record<string, ChangeRule> = {
  link_github_account: {
    page: "Applications", title: "Link someone's GitHub account", level: "approve", test: "people", repeat: "key",
    description: "Links an intern to their own GitHub account by username, so the portal can give them repository access. Interns can also connect it themselves in their portal.",
    words: "connect username login set replace",
    methods: ["github.linkAccount"], params: { application_id: applicationId, github_username: text(60, "Their GitHub username, as the person gave it.") }, required: ["application_id", "github_username"],
    async plan(input, ctx) {
      const [row] = await applicationsFor(ctx, [input.application_id]), name = login(input.github_username), now = str(row!.row.githubAccount?.login), people = peopleOf([row!]);
      if (now.toLowerCase() === name.toLowerCase()) refuse(`${row!.name} is already linked to @${now}.`);
      const taken = await ctx.collection("applications").findOne({ "githubAccount.login": { $regex: `^${name}$`, $options: "i" }, _id: { $ne: row!.id } }, { projection: { _id: 1 } });
      if (taken) refuse(`@${name} is already connected to another intern.`);
      return { params: { applicationId: row!.id, login: name }, people, detail: { name: row!.name }, title: `Link ${row!.name} to @${name} on GitHub`, fields: [everyone(people), { label: "Now", value: now ? `@${now}` : "No GitHub account" }, { label: "Becomes", value: `@${name}` }, { label: "In GitHub", value: `${SYNC}, @${name} is invited to the repositories of their projects${now ? `, and @${now} loses the access the portal gave` : ""}` }, { label: "Emails", value: "None from the portal. GitHub emails an invite for each repository." }], note: "Check the spelling: whoever owns that username gets the access." };
    },
    outcome: (result, plan) => `${plan.detail!.name} is linked to @${result.login}${result.name ? ` (${result.name})` : ""} on GitHub.`,
  },
  unlink_github_account: {
    page: "Applications", title: "Unlink someone's GitHub account", level: "typed", test: "people", repeat: "never",
    description: "Removes the link to an intern's GitHub account. At the next sync they lose access to every repository the portal gave them. link_github_account puts it back.",
    words: "disconnect remove revoke",
    methods: ["github.unlinkAccount"], params: { application_id: applicationId }, required: ["application_id"],
    async plan(input, ctx) {
      const [row] = await applicationsFor(ctx, [input.application_id]), name = str(row!.row.githubAccount?.login), people = peopleOf([row!]);
      if (!name) refuse(`${row!.name} has no GitHub account linked.`);
      const grants: Row[] = await ctx.collection("github_grants").find({ applicationId: row!.id, status: { $in: ["granted", "invited"] } }).sort({ _id: 1 }).toArray();
      return { params: { applicationId: row!.id }, people, phrase: name, detail: { name: row!.name, login: name }, title: `Unlink @${name} from ${row!.name}`, fields: [everyone(people), { label: "Now", value: `@${name}` }, { label: "Becomes", value: "No GitHub account" }, { label: "In GitHub", value: grants.length ? `${SYNC}, access and open invites are removed from ${grants.map(grant => `${grant.owner}/${grant.repo}`).join(", ")}` : "They have no access from the portal" }, { label: "Emails", value: "None from the portal" }] };
    },
    outcome: (_result, plan) => `@${plan.detail!.login} is unlinked from ${plan.detail!.name}.`,
  },
  use_github_account: {
    page: PAGE, title: "Use or stop using a GitHub account", level: "approve", test: "refuse", repeat: "key", group: true,
    description: "Chooses whether the portal manages repositories in one GitHub account or organization. When it is off, nobody is invited or removed there, and access people have stays as it is.",
    words: "organization enable disable company account",
    methods: ["github.setAccount"], params: { account: text(60, "The account or organization's name on GitHub, as the person gave it."), use: bool() }, required: ["account", "use"],
    async plan(input, ctx) {
      const name = login(input.account).toLowerCase(), chosen = await ctx.collection("github_accounts").findOne({ _id: name });
      if (chosen && chosen.enabled === input.use) refuse(`${name} is already ${input.use ? "used" : "not used"}.`);
      const projects: Row[] = await ctx.collection("projects").find({ "links.kind": "repository", test: { $ne: true } }, { projection: { name: 1, links: 1, team: 1 } }).sort({ name: 1, _id: 1 }).toArray(), inside = projects.filter(project => project.links.some((link: Row) => link.kind === "repository" && parseGithubRepo(link.url)?.owner === name));
      const rows: Row[] = await ctx.collection("applications").find({ _id: { $in: inside.flatMap(project => project.team ?? []) }, test: { $ne: true } }).sort({ name: 1, _id: 1 }).toArray(), people = rows.map(row => ({ id: row._id, name: str(row.name), email: str(row.email) }));
      return { params: { account: name, enabled: input.use }, ...(people.length ? { people } : {}), title: `${input.use ? "Use" : "Stop using"} the GitHub account ${name}`, fields: [{ label: "Now", value: chosen ? chosen.enabled ? "Used" : "Not used" : "No choice made. The company's own accounts are used by default" }, { label: "Becomes", value: input.use ? "Used: the portal invites and removes people there" : "Not used: the portal changes nothing there, and access people have stays" }, { label: `Projects there (${inside.length})`, value: inside.slice(0, 10).map(project => project.name).join(", ") + (inside.length > 10 ? ` and ${inside.length - 10} more` : "") || "None" }, ...(people.length ? [everyone(people)] : []), { label: "Emails", value: input.use ? "None from the portal. GitHub emails people it invites." : "None" }], ...(input.use ? { note: "The portal's GitHub app must be installed on that account too." } : {}) };
    },
    outcome: result => `${result.account} is ${result.enabled ? "used" : "not used"}.${result.enabled && result.accounts?.some((row: Row) => row.key === result.account && !row.installed) ? " The portal's GitHub app isn't installed there yet, so nothing happens until someone installs it." : ""}`,
  },
  check_repository_link: {
    page: PAGE, title: "Check a project's repository", level: "approve", test: "refuse", repeat: "key",
    description: "Asks GitHub now whether the portal can manage a project's repository, and saves the answer. Nobody's access changes. The sync does the same every few minutes.",
    words: "status refresh installed app manual tracking",
    methods: ["github.checkLink"], params: { project_id: projectId, repository }, required: ["project_id"],
    async plan(input, ctx) {
      const { project, link, name } = await linkOf(ctx, input.project_id, input.repository);
      return { params: { projectId: project._id, linkId: link.id }, records: [{ kind: "project", id: project._id }], detail: { name }, title: `Check ${name} on GitHub`, fields: [{ label: "Project", value: project.name }, { label: "Now", value: !link.github ? "Not checked yet" : link.github.installed ? "Managed by the portal" : "Not managed by the portal" }, { label: "What happens", value: "The portal asks GitHub once and saves the answer. Nobody is invited or removed" }] };
    },
    outcome: (result, plan) => result.link.github?.installed ? `The portal manages ${plan.detail!.name}.` : result.link.github?.accountOff ? `The portal doesn't manage ${plan.detail!.name}: its GitHub account is turned off. use_github_account turns it on.` : `The portal doesn't manage ${plan.detail!.name}: its GitHub app isn't installed there. Access is given by hand until it is.`,
  },
  resend_repository_invite: {
    page: PAGE, title: "Send a repository invite again", level: "approve", test: "refuse", repeat: "never",
    description: "Sends an intern a new GitHub invite to a project's repository when the first one is open or failed. It also invites someone again who was removed by hand on GitHub.",
    words: "github access retry reinvite",
    methods: ["github.resend"], params: { application_id: applicationId, project_id: projectId, repository }, required: ["application_id", "project_id"],
    async plan(input, ctx) {
      const { row, people, project, link, name, grant } = await grantOf(ctx, input), account = str(row.row.githubAccount?.login), removed = grant?.status === "granted" && grant.actualRole === "none";
      if (!account) refuse(`${row.name} hasn't connected a GitHub account, so there is nobody to invite.`);
      if (!grant || !(["invited", "error"].includes(grant.status) || removed)) refuse(grant?.status === "granted" || grant?.status === "preexisting" ? `${row.name} already has access to ${name}.` : `${row.name} has no open invite to ${name}. The next sync sends the first one.`);
      return { params: { applicationId: row.id, projectId: project._id, linkId: link.id }, people, detail: { name: row.name, repo: name }, title: `Invite ${row.name} to ${name} again`, fields: [everyone(people), { label: "Project", value: project.name }, { label: "Now", value: removed ? "Removed by hand on GitHub" : grant!.status === "error" ? `Failed: ${grant!.lastError || "GitHub refused"}` : "Invited, not accepted yet" }, { label: "In GitHub", value: `${SYNC}, @${account} gets a new invite` }, { label: "Emails", value: "None from the portal. GitHub emails the invite." }] };
    },
    outcome: (_result, plan) => `${plan.detail!.name} gets a new invite to ${plan.detail!.repo} within a few minutes.`,
  },
  take_over_repository_access: {
    page: PAGE, title: "Manage access added by hand", level: "approve", test: "refuse", repeat: "never",
    description: "Lets the portal manage repository access that someone gave an intern by hand on GitHub. From then on the portal removes it when they leave the project or their internship ends.",
    words: "adopt preexisting existing collaborator",
    methods: ["github.adopt"], params: { application_id: applicationId, project_id: projectId, repository }, required: ["application_id", "project_id"],
    async plan(input, ctx) {
      const { row, people, project, link, name, grant } = await grantOf(ctx, input);
      if (grant?.status !== "preexisting") return refuse(`${row.name}'s access to ${name} wasn't added by hand, so there is nothing to take over.`);
      // Without a role read from GitHub the sync takes it for Write (github-access.ts, `adopt` and `reconcile`).
      const has = grant.role || "push", gets = effectiveAccess(link, row.id, civilToday()).githubRole;
      return { params: { applicationId: row.id, projectId: project._id, linkId: link.id }, people, detail: { name: row.name, repo: name }, title: `Manage ${row.name}'s access to ${name}`, fields: [everyone(people), { label: "Project", value: project.name }, { label: "Now", value: `Added by hand, ${levelOf(has)} access. The portal never removes it` }, { label: "Becomes", value: `Managed by the portal, which sets it to ${levelOf(gets)}, as the project's link says, and removes it when they no longer need it` }, { label: "Told", value: has === gets ? "Nobody" : "They get the portal notification \"Repository access changed\"" }], note: "This can't be undone from here." };
    },
    outcome: (_result, plan) => `The portal now manages ${plan.detail!.name}'s access to ${plan.detail!.repo}.`,
  },
};
