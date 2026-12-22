// Projects, tasks and submissions for the database-free preview (scripts/dev/mock-intern-backend.mjs):
// the sample interns' projects from mock-overview-data.mjs, kept in memory so creating, editing,
// assigning, deleting and plan edits stick until the mock restarts. Filters, counts, sorting and
// paging follow the real `project.list` / `task.list` / `submission.list`. Nothing reaches the real
// service, and every person is synthetic (example.com).
const DESCRIPTIONS = [
  "Rebuild the customer portal with a cleaner dashboard, faster search and accessible forms.",
  "Audit the careers site for search: page titles, structured data, Core Web Vitals and internal links.",
  "Automate lead capture into the CRM and send a weekly pipeline summary to the sales team.",
  "Plan, script and edit a short video series introducing the internship roles.",
  "Build an internal dashboard for application and intern metrics, with exports.",
];
const ARTS = ["planet", "cube", "sphere"];
const PLAN = "## Goal\nShip a first version in four weeks.\n\n## Milestones\n1. Week 1: research and plan\n2. Week 2–3: build\n3. Week 4: test and present\n";

export function createProjectsMock({ sample }) {
  const people = new Map(sample.applications.map((row) => [row.id, row]));
  const internOf = (id) => sample.interns.find((row) => row.applicationId === id);
  const person = (id) => { const row = people.get(id) || {}; return { id, name: row.name || "Intern", email: row.email || "", initials: row.initials, avatarColor: row.avatarColor, program: row.program }; };
  const projects = sample.projects.map((row, index) => ({
    ...row, description: DESCRIPTIONS[index % DESCRIPTIONS.length], art: ARTS[index % ARTS.length], createdOn: new Date(Date.now() - (30 - index * 4) * 86_400_000).toISOString(),
    teamIds: [], plan: { markdown: PLAN, revision: 1 }, planHidden: false,
  }));
  const tasks = sample.tasks.map((row) => ({ ...row, description: "", reminderAfterDays: 1 }));
  const submissions = sample.submissions.map((row) => ({ ...row, version: 1, links: { repoUrl: "https://github.com/example/intern-task" } }));
  let seq = projects.length;
  const view = (project) => ({
    ...project, plan: undefined, hasPlan: Boolean(project.plan?.markdown),
    members: project.team.map(person),
    teamInterns: project.team.map((id) => ({ applicationId: id, status: internOf(id)?.status || "Active", batch: internOf(id)?.batch || "" })),
  });
  const page = (list, params, size = 20) => {
    const pageSize = Math.max(1, Math.min(100, Math.trunc(Number(params.pageSize) || size)));
    const current = Math.max(1, Math.trunc(Number(params.page) || 1));
    return { items: list.slice((current - 1) * pageSize, current * pageSize), total: list.length, page: current, pageSize };
  };
  const text = (value) => String(value ?? "").trim().toLowerCase();
  const fail = (code, message) => Object.assign(new Error(message), { code });
  const find = (id) => projects.find((row) => row.id === id) || (() => { throw fail("NOT_FOUND", "Project not found."); })();
  const SORTS = { name: "name", status: "status", program: "program", dueOn: "dueOn", createdOn: "createdOn", progress: "progress" };

  return {
    projects,
    requests: {
      "project.list": (params = {}, account = null) => {
        // Like the real service: staff who may only see summaries get id, name, status, progress, due date and role.
        const summaryOnly = account && account.staffRole !== "admin" && !(account.permissions || []).includes("projects.read");
        let list = projects;
        if (params.id) list = list.filter((row) => row.id === params.id);
        if (params.programId && params.programId !== "all") list = list.filter((row) => row.programId === params.programId);
        if (!params.id && params.noBatch === true) list = list.filter((row) => !row.batch);
        else if (!params.id && params.batch && params.batch !== "all") list = list.filter((row) => row.batch ? row.batch === params.batch : row.team.some((id) => internOf(id)?.batch === params.batch));
        for (const term of [params.search, params.query].map(text).filter(Boolean)) list = list.filter((row) => `${row.name} ${row.description}`.toLowerCase().includes(term));
        const statuses = list.reduce((counts, row) => ({ ...counts, [row.status]: (counts[row.status] || 0) + 1 }), {});
        const programs = list.reduce((counts, row) => ({ ...counts, [row.programId]: (counts[row.programId] || 0) + 1 }), {});
        if (params.status && params.status !== "all") list = list.filter((row) => text(row.status) === text(params.status));
        const field = SORTS[params.sortField] || "createdOn", dir = params.sortDirection === "asc" ? 1 : -1;
        list = [...list].sort((a, b) => (a[field] > b[field] ? dir : a[field] < b[field] ? -dir : 0) || (a.id > b.id ? dir : -dir));
        const rows = summaryOnly ? list.map(({ id, name, status, progress, dueOn, program }) => ({ id, name, status, progress, dueOn, program })) : list.map(view);
        return { ...page(rows, params, 20), counts: { statuses, programs: summaryOnly ? {} : programs }, batches: [] };
      },
      "project.create": (params = {}) => {
        const input = params.project || {};
        const role = sample.projects.find((row) => row.programId === input.programId);
        const project = { id: `PRJ-MOCK-${++seq}`, name: String(input.name || "New project"), description: String(input.description || ""), status: "In progress", progress: 0, dueOn: input.dueOn, batch: input.batch || "", art: input.art || "planet", team: [...new Set(input.team || [])], teamIds: [], programId: input.programId, program: role?.program || input.programId, createdOn: new Date().toISOString(), plan: { markdown: String(input.plan || ""), revision: 1 }, planHidden: input.planVisibleToInterns === false };
        projects.unshift(project);
        return view(project);
      },
      "project.update": (params = {}) => { const project = find(params.id); Object.assign(project, params.patch || {}); return view(project); },
      "project.delete": (params = {}) => { const index = projects.findIndex((row) => row.id === params.id); if (index >= 0) projects.splice(index, 1); return { ok: true }; },
      "project.assign": (params = {}) => { const project = find(params.projectId); if (!project.team.includes(params.applicationId)) project.team.push(params.applicationId); return view(project); },
      "project.plan.get": (params = {}) => { const project = find(params.projectId); return { markdown: project.plan.markdown, revision: project.plan.revision, visibleToInterns: !project.planHidden }; },
      "project.plan.save": (params = {}) => {
        const project = find(params.projectId);
        if (Number(params.revision) !== project.plan.revision) throw fail("CONFLICT", "Someone else changed this plan. Reload it, then try again.");
        project.plan = { markdown: String(params.markdown || ""), revision: project.plan.revision + 1 };
        if (typeof params.visibleToInterns === "boolean") project.planHidden = !params.visibleToInterns;
        return { markdown: project.plan.markdown, revision: project.plan.revision, visibleToInterns: !project.planHidden };
      },
      "task.list": (params = {}) => {
        let list = tasks;
        if (params.projectId) list = list.filter((row) => row.projectId === params.projectId);
        if (params.applicationId) list = list.filter((row) => row.applicationId === params.applicationId);
        const statuses = list.reduce((counts, row) => ({ ...counts, [row.status]: (counts[row.status] || 0) + 1 }), {});
        if (params.status && params.status !== "all") list = list.filter((row) => row.status === params.status);
        return { ...page(list.map((row) => ({ ...row, application: person(row.applicationId) })), params, 10), counts: { statuses } };
      },
      "submission.list": (params = {}) => {
        let list = submissions;
        if (params.taskId) list = list.filter((row) => row.taskId === params.taskId);
        if (params.applicationId) list = list.filter((row) => row.applicationId === params.applicationId);
        return page(list, params, 20);
      },
    },
  };
}
