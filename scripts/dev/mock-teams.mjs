// Teams for the database-free preview (scripts/dev/mock-intern-backend.mjs): teams of the sample
// interns (mock-overview-data.mjs), kept in memory so creating, building, editing, archiving and
// moving members stick until the mock restarts. "Build teams" uses the real team planner. Shapes
// follow the real teams service. Every person is synthetic (example.com).
import { planTeams } from "../../backend/realtime-server/src/modules/teams/team-planner.ts";

const COLLEGES = ["IIT Hyderabad", "BITS Pilani", "Osmania University", "NIT Warangal", "VIT Vellore"];

export function createTeamsMock({ sample, projects, mentors = () => [], planStandups = async () => undefined }) {
  const people = new Map(sample.applications.map((row, index) => [row.id, { ...row, college: COLLEGES[index % COLLEGES.length] }]));
  const active = sample.interns.filter((intern) => intern.status === "Active");
  const batchOf = (id) => sample.interns.find((intern) => intern.applicationId === id)?.batch || "";
  // Members as the real team.get sends them: open tasks from the sample tasks, and a GitHub login for some.
  const openTasks = (id) => sample.tasks.filter((task) => task.applicationId === id && task.status !== "Approved").length;
  const member = (id) => { const row = people.get(id) || {}; return { id, name: row.name || "Intern", email: row.email || "", initials: row.initials, avatarColor: row.avatarColor, college: row.college, program: row.program, batch: batchOf(id), github: "", githubLogin: id.endsWith("1") || id.endsWith("4") ? `${(row.name || "intern").split(" ")[0].toLowerCase()}-example` : null, openTasks: openTasks(id) }; };
  let settings = { size: 4, leftover: "smaller" };
  let seq = 0;
  const teams = [];
  const make = (name, members, extra = {}) => {
    const team = { id: `TEAM-MOCK-${++seq}`, name, batch: batchOf(members[0]) || "Batch 2", program: people.get(members[0])?.program || "", status: "Active", members, leadId: members[0] || null, mentorId: null, mentorName: "", projectIds: [], announcements: [], milestones: [], createdOn: new Date().toISOString(), ...extra };
    teams.push(team);
    return team;
  };
  // Two teams in the current batch, one archived; the rest of the active interns aren't in a team.
  const ids = active.map((intern) => intern.applicationId);
  make("Team Orbit", ids.slice(0, 4), { mentorId: "STAFF-MOCK-MENTOR", mentorName: "Priya Nair", projectIds: projects.slice(0, 1).map((row) => row.id) });
  make("Team Nova", ids.slice(4, 7), { mentorId: "STAFF-MOCK-MENTOR2", mentorName: "Arjun Mehta" });
  make("Team Pilot", ids.slice(7, 9), { status: "Archived" });
  const inTeam = () => new Set(teams.filter((team) => team.status === "Active").flatMap((team) => team.members));
  const projectOf = (id) => projects.find((row) => row.id === id);
  const view = (team) => {
    const taskRows = []; // progress from the sample tasks on the team's projects
    return {
      id: team.id, name: team.name, batch: team.batch, program: team.program, status: team.status, leadId: team.leadId, mentorId: team.mentorId, mentorName: team.mentorName,
      memberCount: team.members.length, members: team.members.map(member),
      projects: team.projectIds.map((id) => projectOf(id)).filter(Boolean).map((row) => ({ id: row.id, name: row.name, dueOn: row.dueOn, missing: team.members.filter((id) => !row.team.includes(id)) })),
      progress: team.projectIds.length ? { approved: 3, total: 8 } : { approved: 0, total: taskRows.length },
    };
  };
  const fail = (code, message) => Object.assign(new Error(message), { code });
  const find = (id) => teams.find((team) => team.id === id) || (() => { throw fail("NOT_FOUND", "Team not found."); })();
  function editContent(id, field, value, entryId) {
    const team = find(id);
    if (team.status !== "Active") throw fail("CONFLICT", "Restore this team before changing it.");
    const entries = team[field];
    const existing = entries.find((entry) => entry.id === entryId);
    if (entryId && !existing) throw fail("NOT_FOUND", "This item no longer exists.");
    if (!value) team[field] = entries.filter((entry) => entry.id !== entryId);
    else {
      const saved = { ...value, id: entryId || crypto.randomUUID(), createdOn: existing?.createdOn || new Date().toISOString() };
      team[field] = [saved, ...entries.filter((entry) => entry.id !== saved.id)];
    }
    return { id };
  }
  const text = (value) => String(value ?? "").trim().toLowerCase();
  const paged = (list, params, size) => {
    const pageSize = Math.max(1, Math.min(100, Math.trunc(Number(params.pageSize) || size)));
    const page = Math.max(1, Math.trunc(Number(params.page) || 1));
    return { items: list.slice((page - 1) * pageSize, page * pageSize), total: list.length, page, pageSize };
  };
  const unassigned = (params = {}) => {
    const taken = inTeam();
    let list = ids.filter((id) => !taken.has(id)).map(member);
    if (params.batch && params.batch !== "all") list = list.filter((row) => row.batch === params.batch);
    if (params.program && params.program !== "all") list = list.filter((row) => row.program === params.program);
    const term = text(params.search);
    if (term) list = list.filter((row) => `${row.name} ${row.email} ${row.college}`.toLowerCase().includes(term));
    return list;
  };

  return {
    /** The teams and their people, for the attendance mock (team standups). */
    standupTeams: () => teams.map((team) => ({ ...team, people: team.members.map(member) })),
    requests: {
      "team.list": (params = {}) => {
        let list = teams;
        if (params.projectId) list = list.filter((team) => team.projectIds.includes(params.projectId));
        if (params.batch && params.batch !== "all") list = list.filter((team) => team.batch === params.batch);
        const term = text(params.search);
        if (term) list = list.filter((team) => `${team.name} ${team.members.map((id) => people.get(id)?.name).join(" ")}`.toLowerCase().includes(term));
        const counts = list.reduce((all, team) => ({ ...all, [team.status]: (all[team.status] || 0) + 1 }), {});
        if (params.status && params.status !== "all") list = list.filter((team) => team.status === params.status);
        return { ...paged(list.map(view), params, 24), counts };
      },
      "team.batches": () => {
        const taken = inTeam();
        const batches = [...new Set(active.map((intern) => intern.batch || ""))].sort();
        return { batches: batches.map((batch) => { const members = active.filter((intern) => (intern.batch || "") === batch); return { batch, active: members.length, unassigned: members.filter((intern) => !taken.has(intern.applicationId)).length }; }) };
      },
      "team.settings": () => ({ ...settings }),
      "team.settings.save": (params = {}) => { settings = { size: Number(params.size) || settings.size, leftover: params.leftover || settings.leftover }; return { ...settings }; },
      "team.unassigned": (params = {}) => paged(unassigned(params), params, 10),
      "team.get": (params = {}) => {
        const team = find(params.id);
        return { ...view(team),
          announcements: [...team.announcements].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdOn.localeCompare(a.createdOn)),
          milestones: team.milestones.map((item) => ({ ...item, ownerName: team.members.includes(item.ownerId) ? member(item.ownerId).name : null })),
        };
      },
      "team.announcement.save": ({ id, announcement }) => editContent(id, "announcements", announcement, announcement.id),
      "team.announcement.delete": ({ id, announcementId }) => editContent(id, "announcements", null, announcementId),
      "team.milestone.save": ({ id, milestone }) => editContent(id, "milestones", milestone, milestone.id),
      "team.milestone.delete": ({ id, milestoneId }) => editContent(id, "milestones", null, milestoneId),
      "team.tasks": () => ({ items: [] }),
      "team.export": (params = {}) => ({
        rows: teams.filter((team) => !params.status || params.status === "all" || team.status === params.status).flatMap((team) => team.members.map((id) => { const row = member(id); return { team: team.name, batch: team.batch, program: team.program, status: team.status, member: row.name, email: row.email, college: row.college, github: "", lead: team.leadId === id ? "Yes" : "", mentor: team.mentorName, projects: team.projectIds.map((pid) => projectOf(pid)?.name).filter(Boolean).join("; ") }; })),
      }),
      "team.plan": (params = {}) => {
        const candidates = unassigned(params);
        const size = Number(params.size) || settings.size;
        const plan = planTeams(candidates, { size, leftover: params.leftover || settings.leftover, mix: params.mix || "random", seed: Number(params.seed) || 1, prefix: String(params.prefix || "Team"), startAt: teams.filter((team) => team.status === "Active").length + 1 });
        const byId = new Map(candidates.map((row) => [row.id, row]));
        return { size, leftover: params.leftover, mix: params.mix, seed: params.seed, total: candidates.length, teams: plan.teams.map((team) => ({ name: team.name, members: team.members.map((id) => byId.get(id)) })), individuals: plan.individuals.map((id) => byId.get(id)) };
      },
      "team.create": (params = {}) => view(make(String(params.name || "New team"), [...new Set(params.members || [])], { batch: params.batch || "" })),
      "team.createMany": async (params = {}, actor = null) => {
        const built = (params.teams || []).map((team) => make(team.name, team.members, {
          batch: params.batch || "", solo: team.solo === true, projectIds: team.projectId ? [team.projectId] : [],
          ...(team.mentorId ? { mentorId: team.mentorId, mentorName: mentors().find((mentor) => mentor.id === team.mentorId)?.name || "" } : {}),
        }));
        const standups = built.flatMap((team, index) => (params.teams[index].standup ? [{ teamId: team.id, title: `${team.name} standup`, memberCount: team.members.length, ...params.teams[index].standup }] : []));
        try { if (standups.length) await planStandups(standups, actor); } catch (error) { teams.splice(-built.length); throw error; }
        return { created: built.length, ids: built.map((team) => team.id), standups: standups.length };
      },
      "team.update": (params = {}) => { const team = find(params.id); Object.assign(team, { ...(params.name ? { name: params.name } : {}), ...(params.leadId !== undefined ? { leadId: params.leadId } : {}) }); return view(team); },
      "team.addMembers": (params = {}) => { const team = find(params.id); for (const id of params.members || []) if (!team.members.includes(id)) team.members.push(id); return view(team); },
      "team.removeMember": (params = {}) => { const team = find(params.id); team.members = team.members.filter((id) => id !== params.applicationId); return view(team); },
      "team.moveMember": (params = {}) => { const team = find(params.id), to = find(params.toTeamId); team.members = team.members.filter((id) => id !== params.applicationId); if (!to.members.includes(params.applicationId)) to.members.push(params.applicationId); return view(team); },
      "team.archive": (params = {}) => { const team = find(params.id); team.status = "Archived"; return view(team); },
      "team.restore": (params = {}) => { const team = find(params.id); team.status = "Active"; return view(team); },
      "team.setMentor": (params = {}) => { const team = find(params.id); team.mentorId = params.mentorId || null; team.mentorName = mentors().find((mentor) => mentor.id === params.mentorId)?.name || ""; return view(team); },
      "team.assignProject": (params = {}) => { const team = find(params.id); if (!team.projectIds.includes(params.projectId)) team.projectIds.push(params.projectId); return view(team); },
      "team.unassignProject": (params = {}) => { const team = find(params.id); team.projectIds = team.projectIds.filter((id) => id !== params.projectId); return view(team); },
      "task.createMany": (params = {}) => (params.applicationIds || []).map((id, index) => ({ id: `TSK-TEAM-${Date.now()}-${index}`, applicationId: id })),
    },
  };
}
