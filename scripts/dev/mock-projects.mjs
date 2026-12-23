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
    teamIds: [], plan: { markdown: PLAN, revision: 1 }, planHidden: false, handIn: "tasks",
  }));
  // Finished projects of the batch before, to copy from.
  [["Campus events app", "Let students find, book and share events on campus."], ["Library kiosk", "A touch-screen kiosk to search the library and borrow books."], ["Customer portal revamp", DESCRIPTIONS[0]]].forEach(([name, description], index) => projects.push({
    ...projects[0], id: `PRJ-MOCK-B1-${index + 1}`, name, description, batch: "Batch 1", status: "Completed", progress: 100, team: [], dueOn: "2026-10-30", createdOn: "2026-09-28T09:00:00.000Z",
  }));
  const tasks = sample.tasks.map((row) => ({ ...row, description: "", reminderAfterDays: 1 }));
  const submissions = sample.submissions.map((row) => ({ ...row, version: 1, url: "https://github.com/example/intern-task", notes: "Ready for a look." }));
  let seq = projects.length;
  let taskSeq = 0;
  /** One hand-in per intern on a project submitted whole, kept in step with it, as the real service does. */
  const sync = (project) => {
    for (let at = tasks.length - 1; at >= 0; at--) { const row = tasks[at]; if (row.projectId === project.id && row.kind === "project" && !row.submissionVersion && (project.handIn !== "project" || !project.team.includes(row.applicationId))) tasks.splice(at, 1); }
    if (project.handIn !== "project") return project;
    for (const id of project.team) {
      let row = tasks.find((item) => item.projectId === project.id && item.kind === "project" && item.applicationId === id);
      if (!row) tasks.push(row = { id: `TSK-WHOLE-${++taskSeq}`, kind: "project", projectId: project.id, applicationId: id, description: "", links: [], status: "Todo", submissionVersion: 0, createdOn: new Date().toISOString() });
      if (row.status !== "Approved") Object.assign(row, { title: `Submit project: ${project.name}`, dueOn: (row.extendedDueOn || "") > project.dueOn ? row.extendedDueOn : project.dueOn, required: project.handInRequired !== false });
    }
    return project;
  };
  // One sample project is submitted whole, with someone at each stage.
  const whole = projects[0];
  if (whole) {
    for (let at = tasks.length - 1; at >= 0; at--) if (tasks[at].projectId === whole.id) tasks.splice(at, 1);
    sync(Object.assign(whole, { handIn: "project", team: [...new Set([...whole.team, ...sample.interns.filter((row) => row.status === "Active").map((row) => row.applicationId)])].slice(0, 8) }));
    ["Submitted", "Changes requested", "Approved", "Submitted", "Submitted", "Submitted"].forEach((status, index) => {
      const row = tasks.filter((item) => item.projectId === whole.id)[index];
      if (!row) return;
      const submittedOn = new Date(Date.now() - (index + 1) * 20 * 3_600_000).toISOString(), late = index === 3;
      const versions = index === 0 ? 2 : 1;
      for (let version = 1; version <= versions; version++) submissions.push({ id: `SUB-${row.id}-${version}`, taskId: row.id, applicationId: row.applicationId, version, status: version < versions ? "Replaced" : status, notes: version < versions ? "First try." : "Everything in the plan is working. The README explains how to run it.", url: index === 5 ? "" : "https://github.com/example/customer-portal", ...(index === 5 ? { attachmentId: "ATT-MOCK-work" } : {}),
        links: index === 5 ? [] : index === 4 ? [{ label: "", url: "https://customer-portal-revamp-preview-branch-7f3a.example-hosting.app/dashboard/overview" }, { label: "Design file", url: "https://www.figma.com/file/example" }, { label: "Demo video", url: "https://video.example.com/watch" }] : [{ label: "Live site", url: "https://portal.example.com" }], ...(late ? { late } : {}), submittedOn, feedback: status === "Submitted" ? "" : status === "Approved" ? "Great work." : "Please add the search page.", reviewedOn: status === "Submitted" ? null : new Date().toISOString() });
      Object.assign(row, { status: status === "Submitted" ? "Under review" : status, submissionVersion: versions, submittedOn, submittedLate: late });
    });
  }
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

  const reviewOne = (params = {}) => {
    const row = submissions.find((item) => item.id === params.id);
    if (row?.status === "Replaced") throw fail("CONFLICT", "The intern has sent a newer version. Refresh to review that one.");
    if (row?.status !== "Submitted") throw fail("CONFLICT", "This submission has already been reviewed.");
    Object.assign(row, { status: params.decision, feedback: params.feedback || "", reviewedOn: new Date().toISOString() });
    const task = tasks.find((item) => item.id === row.taskId); if (task) task.status = params.decision;
    return row;
  };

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
        const project = { id: `PRJ-MOCK-${++seq}`, name: String(input.name || "New project"), description: String(input.description || ""), status: "In progress", progress: 0, dueOn: input.dueOn, batch: input.batch || "", art: input.art || "planet", team: [...new Set(input.team || [])], teamIds: [], programId: input.programId, program: role?.program || input.programId, createdOn: new Date().toISOString(), plan: { markdown: String(input.plan || ""), revision: 1 }, planHidden: input.planVisibleToInterns === false, handIn: input.handIn || "project", handInRequired: input.handInRequired !== false };
        projects.unshift(sync(project));
        return view(project);
      },
      "project.copyMany": (params = {}) => {
        const key = (name) => text(name).replace(/\s+/g, " "), copied = [], skipped = [];
        const taken = new Set(projects.filter((row) => (row.batch ? row.batch === params.batch : row.team.some((id) => internOf(id)?.batch === params.batch))).map((row) => key(row.name)));
        for (const projectId of params.projectIds || []) {
          const source = projects.find((row) => row.id === projectId);
          if (!source || taken.has(key(source.name))) { skipped.push({ projectId, name: source?.name || "", reason: source ? `${params.batch} already has a project with this name.` : "This project is no longer available." }); continue; }
          taken.add(key(source.name));
          const copy = { ...source, id: `PRJ-MOCK-${++seq}`, team: [], teamIds: [], links: undefined, status: "In progress", progress: 0, dueOn: params.dueOn, batch: params.batch, createdOn: new Date().toISOString(), plan: { ...source.plan, revision: 1 }, copiedFrom: projectId };
          projects.unshift(copy);
          copied.push({ id: copy.id, name: copy.name, from: projectId });
        }
        return { copied, skipped, batch: params.batch };
      },
      "project.update": (params = {}) => {
        const project = find(params.id), patch = params.patch || {}, sent = tasks.filter((row) => row.projectId === project.id && row.kind === "project" && row.submissionVersion).length;
        if (patch.handIn === "tasks" && project.handIn === "project" && sent) throw fail("CONFLICT", `${sent} ${sent === 1 ? "intern has" : "interns have"} already submitted this project, so it can't change to task by task. You can still add tasks to it.`);
        return view(sync(Object.assign(project, patch)));
      },
      "project.removeMember": (params = {}) => {
        const project = find(params.projectId), id = params.applicationId, mine = (row) => row.projectId === project.id && row.applicationId === id && !(row.kind === "project" && !row.submissionVersion);
        const doomed = tasks.filter((row) => mine(row) && (params.work === "deleteAll" || row.status !== "Approved")), kept = tasks.filter(mine).length - doomed.length;
        for (const row of doomed) tasks.splice(tasks.indexOf(row), 1);
        project.team = project.team.filter((member) => member !== id);
        return { ...view(sync(project)), deletedTasks: doomed.length, keptTasks: kept };
      },
      "task.create": (params = {}) => { const input = params.task || params, row = { id: `TSK-NEW-${++taskSeq}`, links: [], ...input, status: "Todo", submissionVersion: 0, createdOn: new Date().toISOString() }; tasks.push(row); return row; },
      "task.update": (params = {}) => {
        const row = tasks.find((item) => item.id === params.id), patch = params.patch || {};
        if (!row) throw fail("NOT_FOUND", "Task not found.");
        if (row.kind === "project" && patch.dueOn <= find(row.projectId).dueOn) throw fail("INVALID_REQUEST", "Choose a later date than the project's due date, from today on.");
        return Object.assign(row, patch, row.kind === "project" ? { extendedDueOn: patch.dueOn } : {});
      },
      "task.remind": () => ({ queued: true }),
      "submission.review": reviewOne,
      "submission.reviewMany": (params = {}) => {
        const taskIds = [], skipped = [];
        for (const item of params.items || []) {
          const row = submissions.find((entry) => entry.taskId === item.taskId && entry.version === item.version);
          try { reviewOne({ ...params, id: row?.id }); taskIds.push(item.taskId); } catch (error) { skipped.push({ taskId: item.taskId, reason: error.message }); }
        }
        return { reviewed: taskIds.length, taskIds, skipped };
      },
      "project.delete": (params = {}) => { const index = projects.findIndex((row) => row.id === params.id); if (index >= 0) projects.splice(index, 1); return { ok: true }; },
      "project.assign": (params = {}) => { const project = find(params.projectId); if (!project.team.includes(params.applicationId)) project.team.push(params.applicationId); return view(sync(project)); },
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
        if (params.kind === "project") list = list.filter((row) => row.kind === "project");
        else if (params.kind === "task") list = list.filter((row) => row.kind !== "project");
        else if (params.kind === "work") list = list.filter((row) => row.kind !== "project" || row.submissionVersion);
        const statuses = list.reduce((counts, row) => ({ ...counts, [row.status]: (counts[row.status] || 0) + 1 }), {});
        if (params.status && params.status !== "all") list = list.filter((row) => row.status === params.status);
        const key = (row) => params.sortField === "name" ? person(row.applicationId).name : String(row[params.sortField || "dueOn"] || ""), dir = params.sortDirection === "desc" ? -1 : 1;
        list = [...list].sort((a, b) => key(a).localeCompare(key(b)) * dir);
        const sent = (row) => (params.kind === "project" && submissions.find((item) => item.taskId === row.id && item.version === row.submissionVersion)) || null;
        return { ...page(list.map((row) => ({ ...row, ...(sent(row) ? { submission: { url: sent(row).url, links: sent(row).links || [], attachmentId: sent(row).attachmentId || null } } : {}), application: person(row.applicationId), project: { id: row.projectId, name: projects.find((item) => item.id === row.projectId)?.name } })), params, 10), counts: { statuses } };
      },
      "submission.list": (params = {}) => {
        let list = submissions;
        if (params.taskId) list = list.filter((row) => row.taskId === params.taskId);
        if (params.applicationId) list = list.filter((row) => row.applicationId === params.applicationId);
        if (params.sortField === "version") list = [...list].sort((a, b) => (a.version - b.version) * (params.sortDirection === "asc" ? 1 : -1));
        return page(list, params, 20);
      },
    },
  };
}
