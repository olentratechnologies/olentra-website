// The "Project library" page: reusable projects (from AI agents or staff), suggestions that match
// them to interns by skills, and bulk assignment. Pure helpers (no React), tested in
// scripts/intern-project-library-model.test.mjs.

export const TABS = ["assign", "review", "library", "history", "automation", "keys", "skills", "categories"];
export const FILTERS = [
  { value: "without", label: "Without a project" },
  { value: "low", label: "Light workload" },
  { value: "all", label: "Everyone" },
];
export const LIBRARY_STATUSES = ["approved", "pending", "retired", "rejected", "withdrawn", "expired"];
const LABELS = { pending: "Waiting for review", approved: "Approved", rejected: "Rejected", retired: "Retired", withdrawn: "Withdrawn", expired: "Expired", approving: "Being created", assigned: "Assigned", cancelled: "Cancelled" };
const TONES = { pending: "purple", approved: "green", rejected: "danger", retired: "neutral", withdrawn: "neutral", expired: "warning", approving: "blue", assigned: "green", cancelled: "neutral" };
export const statusLabel = (status) => LABELS[status] || status || "";
export const statusTone = (status) => TONES[status] || "neutral";
export const scoreTone = (score) => (score >= 75 ? "green" : score >= 50 ? "blue" : "warning");
export const PAGE_SIZE = 25;

/** The page's state, kept in the address bar. */
export function readState(search) {
  const params = new URLSearchParams(search || "");
  const tab = TABS.includes(params.get("tab")) ? params.get("tab") : "assign";
  const page = Number(params.get("page"));
  return {
    tab,
    view: params.get("view") === "team" ? "team" : "solo",
    filter: FILTERS.some((item) => item.value === params.get("filter")) ? params.get("filter") : "without",
    program: params.get("program") || "all",
    status: LIBRARY_STATUSES.includes(params.get("status")) ? params.get("status") : "approved",
    q: (params.get("q") || "").slice(0, 80),
    page: Number.isInteger(page) && page > 1 ? page : 1,
    open: /^LIB-[0-9a-f-]{36}$/.test(params.get("open") || "") ? params.get("open") : "",
  };
}
export function writeState(state) {
  const params = new URLSearchParams();
  if (state.tab !== "assign") params.set("tab", state.tab);
  if (state.view === "team") params.set("view", "team");
  if (state.filter !== "without") params.set("filter", state.filter);
  if (state.program && state.program !== "all") params.set("program", state.program);
  if (state.status && state.status !== "approved" && state.tab === "library") params.set("status", state.status);
  if (state.q) params.set("q", state.q);
  if (state.page > 1) params.set("page", String(state.page));
  if (state.open) params.set("open", state.open);
  return params.toString();
}
/** `batch` comes from the dashboard's top-bar batch picker. */
export const suggestParams = (state, batch = "all") => ({ view: state.view, filter: state.filter, programId: state.program, batch, page: state.page, pageSize: PAGE_SIZE });

/** The project chosen for each row: the suggestion, unless staff picked an alternative. */
export function chosenFor(row, picks) {
  const libraryId = picks[row.key];
  if (!libraryId) return row.suggestion || null;
  return [row.suggestion, ...(row.alternatives || [])].find((option) => option?.libraryId === libraryId) || row.suggestion || null;
}

/** What assigning the selected rows will do, said plainly, including the emails (one per intern, about their new project). */
export function assignSummary(rows, picks) {
  let projects = 0, tasks = 0, emails = 0;
  const people = new Set();
  for (const row of rows) {
    const choice = chosenFor(row, picks);
    if (!choice) continue;
    const count = choice.dates?.taskDue?.length || 0;
    projects += 1; tasks += count;
    for (const id of row.applicationIds) people.add(id);
  }
  emails = people.size;
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return { projects, tasks, emails, interns: people.size, text: `Creates ${plural(projects, "project")} with ${plural(tasks, "task")} for ${plural(people.size, "intern")}, and emails ${emails === 1 ? "them" : "each intern"} once about their new project.` };
}

/** The request for `assignment.approve`. */
export function approveItems(rows, picks) {
  return rows.flatMap((row) => {
    const choice = chosenFor(row, picks);
    if (!choice) return [];
    return [row.kind === "team" ? { libraryId: choice.libraryId, teamId: row.teamId } : { libraryId: choice.libraryId, applicationIds: row.applicationIds }];
  });
}

/** The library editor's form, from an item (or empty for a new one). */
export function libraryForm(item = null) {
  return {
    title: item?.title || "", summary: item?.summary || "", plan: item?.plan || "", category: item?.category || "",
    programIds: item?.programIds || [], required: item?.skills?.required || [], nice: item?.skills?.nice || [],
    level: item?.level || "beginner", mode: item?.mode || "solo", teamMin: item?.teamSize?.min || 2, teamMax: item?.teamSize?.max || 4,
    schedules: item?.schedules || ["full_time", "part_time"], durationDays: item?.durationDays || 21, maxPerBatch: item?.maxPerBatch || 3,
    tasks: (item?.tasks || [{ title: "", description: "", dayOffset: 7 }]).map((task) => ({ title: task.title || "", description: task.description || "", dayOffset: task.dayOffset || 1, required: task.required !== false })),
  };
}
export function formToItem(form) {
  return {
    title: form.title.trim(), summary: form.summary.trim(), plan: form.plan, category: form.category.trim(), programIds: form.programIds,
    skills: { required: form.required, nice: form.nice.filter((slug) => !form.required.includes(slug)) }, level: form.level, mode: form.mode,
    ...(form.mode === "team" ? { teamSize: { min: Number(form.teamMin), max: Number(form.teamMax) } } : {}),
    schedules: form.schedules, durationDays: Number(form.durationDays), maxPerBatch: Number(form.maxPerBatch),
    tasks: form.tasks.map((task) => ({ title: task.title.trim(), description: task.description.trim(), dayOffset: Number(task.dayOffset), required: task.required })),
  };
}
/** Problems to fix before saving (the server checks everything again). */
export function formProblems(form) {
  const problems = [];
  const duration = Number(form.durationDays);
  if (form.title.trim().length < 3) problems.push("Give the project a title of at least 3 characters.");
  if (form.summary.trim().length < 12) problems.push("Write a summary of at least 12 characters.");
  if (!form.programIds.length) problems.push("Choose at least one internship role.");
  if (!form.schedules.length) problems.push("Choose full-time, part-time or both.");
  if (!Number.isInteger(duration) || duration < 7 || duration > 120) problems.push("Duration must be 7 to 120 days.");
  if (form.mode === "team" && !(Number(form.teamMin) >= 2 && Number(form.teamMax) >= Number(form.teamMin) && Number(form.teamMax) <= 8)) problems.push("Team size must be 2 to 8, with max at least min.");
  if (!form.tasks.length) problems.push("Add at least one task.");
  form.tasks.forEach((task, index) => {
    if (task.title.trim().length < 3) problems.push(`Task ${index + 1}: give it a title.`);
    if (!task.description.trim()) problems.push(`Task ${index + 1}: describe it.`);
    const offset = Number(task.dayOffset);
    if (!Number.isInteger(offset) || offset < 1 || (Number.isInteger(duration) && offset > duration)) problems.push(`Task ${index + 1}: due on day 1 to ${Number.isInteger(duration) ? duration : "the last day"}.`);
  });
  return problems;
}

/** "3 days ago" style age, from an ISO time. */
export function ageLabel(iso, now = Date.now()) {
  const at = Date.parse(iso || "");
  if (!Number.isFinite(at)) return "";
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}
export function linkHost(url) {
  try { return new URL(url).host; } catch { return ""; }
}

/** The steps of an assignment being created, for the progress list. */
export function assignmentSteps(item) {
  const approval = item.approval;
  if (!approval) return [];
  const done = new Set(approval.tasksDone || []), skipped = new Set(approval.skippedTasks || []);
  const failed = approval.error?.step;
  const state = (finished, step) => (finished ? "done" : failed === step ? "failed" : "waiting");
  return [
    { id: "project", label: "Create the project", state: state(Boolean(approval.projectId), "project") },
    ...(item.target?.kind === "team" ? [{ id: "team", label: `Add team ${item.target.teamName || ""}`.trim(), state: state(Boolean(approval.teamAssigned), "team") }] : []),
    ...(item.tasks || []).map((task) => ({ id: `task-${task.index}`, label: `Assign "${task.title}"`, state: skipped.has(task.index) ? "skipped" : state(done.has(task.index), `task-${task.index}`) })),
  ];
}

// ---- Automation --------------------------------------------------------------------------------

export const AUTOMATION_MODES = [
  { value: "off", label: "Off", help: "Never assigned automatically." },
  { value: "suggest", label: "Suggest only", help: "Shown in Assign and the daily summary; staff decide." },
  { value: "auto", label: "Auto above a score", help: "Assigned automatically when the best match scores at least the threshold." },
  { value: "all", label: "Auto for every match", help: "Any suitable project is assigned automatically." },
];
/** "Auto at 75+", for a role's rule. */
export function modeLabel(setting) {
  if (!setting) return "";
  if (setting.mode === "auto") return `Auto at ${setting.threshold}+`;
  if (setting.mode === "all") return "Auto for every match";
  if (setting.mode === "suggest") return "Suggest only";
  return "Off";
}
/** The editable copy of the settings (role overrides only; the rest follow the default). */
export function automationDraft(view) {
  return {
    enabled: Boolean(view?.enabled), runAs: view?.runAs?.id || "", defaults: { ...(view?.defaults || { mode: "auto", threshold: 75 }) },
    roles: Object.fromEntries((view?.roles || []).filter((role) => role.override).map((role) => [role.id, { ...role.override }])),
    summary: view?.summary !== false, maxPerSweep: view?.maxPerSweep ?? 50,
  };
}
export const automationChanged = (draft, view) => Boolean(draft && view) && JSON.stringify(draft) !== JSON.stringify(automationDraft(view));
/** The request for `automation.save`. */
export function automationInput(draft) {
  return { enabled: draft.enabled, runAs: draft.runAs || null, defaults: { mode: draft.defaults.mode, threshold: Number(draft.defaults.threshold) }, roles: draft.roles, summary: draft.summary, maxPerSweep: Number(draft.maxPerSweep) };
}
/** Problems to fix before saving (the server checks everything again). */
export function automationProblems(draft) {
  const problems = [];
  if (draft.enabled && !draft.runAs) problems.push("Choose whose name projects are assigned under.");
  const max = Number(draft.maxPerSweep);
  if (!Number.isInteger(max) || max < 1 || max > 100) problems.push("Assign 1 to 100 projects per sweep.");
  return problems;
}
/** One line about the last sweep. */
export function sweepText(sweep) {
  if (!sweep) return "No sweep yet.";
  if (sweep.paused) return `Paused: ${sweep.paused}`;
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const parts = [`${sweep.assigned || 0} assigned`];
  if (sweep.belowThreshold) parts.push(`${sweep.belowThreshold} below the threshold`);
  if (sweep.suggestOnly) parts.push(`${sweep.suggestOnly} left for staff`);
  if (sweep.noMatch) parts.push(`${sweep.noMatch} with no suitable project`);
  if (sweep.deferred) parts.push(`${sweep.deferred} waiting for the next sweep`);
  return `${plural(sweep.needWork || 0, "intern")} needed work: ${parts.join(", ")}.`;
}
/** Whether the sweep will give this suggestion automatically (for the Assign tab's hint). */
export function willAutoAssign(row, choice, automation) {
  if (!automation?.enabled || !choice || row.kind === "team" || !row.needsWork) return false;
  const setting = (automation.roles || []).find((role) => role.id === row.programId)?.effective || automation.defaults;
  return setting?.mode === "all" || (setting?.mode === "auto" && choice.score >= setting.threshold);
}
