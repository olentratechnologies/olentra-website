// The "Agent proposals" page: projects AI agents planned for interns, waiting for staff to decide.
// Pure helpers (no React), tested in scripts/intern-agent-proposals-model.test.mjs.

export const STATUS_FILTERS = [
  { value: "pending", label: "Waiting" },
  { value: "approving", label: "Being created" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Rejected" },
  { value: "all", label: "All" },
];
const LABELS = { pending: "Waiting", approving: "Being created", approved: "Approved", rejected: "Rejected", withdrawn: "Withdrawn", expired: "Expired" };
const TONES = { pending: "purple", approving: "blue", approved: "green", rejected: "danger", withdrawn: "neutral", expired: "warning" };
export const statusLabel = (status) => LABELS[status] || status || "";
export const statusTone = (status) => TONES[status] || "neutral";
export const PAGE_SIZE = 20;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (value) => ISO_DAY.test(value || "") && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

/** The list's state, kept in the address bar: ?status=&program=&q=&page=&open=. */
export function readListState(search) {
  const params = new URLSearchParams(search || "");
  const status = params.get("status");
  const page = Number(params.get("page"));
  return {
    status: STATUS_FILTERS.some((item) => item.value === status) ? status : "pending",
    program: params.get("program") || "all",
    q: (params.get("q") || "").slice(0, 80),
    page: Number.isInteger(page) && page > 1 ? page : 1,
    open: /^AGP-[0-9a-f-]{36}$/.test(params.get("open") || "") ? params.get("open") : "",
    tab: params.get("tab") === "keys" ? "keys" : "proposals",
  };
}
export function writeListState(state) {
  const params = new URLSearchParams();
  if (state.tab === "keys") params.set("tab", "keys");
  if (state.status && state.status !== "pending") params.set("status", state.status);
  if (state.program && state.program !== "all") params.set("program", state.program);
  if (state.q) params.set("q", state.q);
  if (state.page > 1) params.set("page", String(state.page));
  if (state.open) params.set("open", state.open);
  return params.toString();
}

/** Query parameters for `agentProposal.list`. */
export const listParams = (state) => ({ status: state.status, programId: state.program, search: state.q, page: state.page, pageSize: PAGE_SIZE });

/** Who the proposal goes to, in a few words. */
export function assigneeLabel(item) {
  if (item.teamName) return `Team ${item.teamName}`;
  return item.interns === 1 ? "1 intern" : `${item.interns} interns`;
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

/** The light-edit form for approving, filled from the proposal. */
export function editForm(detail) {
  return {
    name: detail.title,
    dueOn: detail.dueOn,
    people: detail.teamId ? [] : detail.people.filter((person) => (detail.applicationIds || detail.people.map((p) => p.id)).includes(person.id)).map((person) => person.id),
    tasks: (detail.tasks || []).map((task, index) => ({ index, include: true, title: task.title, dueOn: task.dueOn })),
  };
}

/** Only what the reviewer changed, as `agentProposal.approve` expects it; undefined when nothing changed. */
export function editsFor(detail, form, originalPeople = editForm(detail).people) {
  const edits = {};
  if (form.name.trim() !== detail.title) edits.name = form.name.trim();
  if (form.dueOn !== detail.dueOn) edits.dueOn = form.dueOn;
  if (!detail.teamId && (form.people.length !== originalPeople.length || form.people.some((id, i) => id !== originalPeople[i]))) edits.applicationIds = form.people;
  const tasks = form.tasks.flatMap((task) => {
    const original = detail.tasks[task.index];
    if (!task.include) return [{ index: task.index, include: false }];
    const change = { index: task.index };
    if (task.title.trim() !== original.title) change.title = task.title.trim();
    if (task.dueOn !== original.dueOn) change.dueOn = task.dueOn;
    return Object.keys(change).length > 1 ? [change] : [];
  });
  if (tasks.length) edits.tasks = tasks;
  return Object.keys(edits).length ? edits : undefined;
}

/** Problems that would stop the approval, checked before sending (the server checks again). */
export function editProblems(detail, form, today) {
  const problems = [];
  const name = form.name.trim();
  if (name.length < 3 || name.length > 200) problems.push("Give the project a name of 3 to 200 characters.");
  if (!validDay(form.dueOn) || form.dueOn < today) problems.push("Choose a project due date from today onwards.");
  if (!detail.teamId && !form.people.length) problems.push("Keep at least one intern on the project.");
  const kept = form.tasks.filter((task) => task.include);
  if (!kept.length) problems.push("Keep at least one task, or reject the proposal.");
  for (const task of kept) {
    const title = task.title.trim();
    if (title.length < 3 || title.length > 200) problems.push(`Task ${task.index + 1}: give it a title of 3 to 200 characters.`);
    if (!validDay(task.dueOn) || task.dueOn < today) problems.push(`"${title || `Task ${task.index + 1}`}": choose a due date from today onwards.`);
    else if (validDay(form.dueOn) && task.dueOn > form.dueOn) problems.push(`"${title}" is due after the project. Move it to ${form.dueOn} or earlier.`);
  }
  return problems;
}

/** What approving will do, said plainly, including the emails it sends (one per task per intern). */
export function approvalSummary(detail, form) {
  const tasks = form.tasks.filter((task) => task.include).length;
  const interns = detail.teamId ? detail.people.filter((person) => person.active).length : form.people.length;
  const emails = tasks * interns;
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return { tasks, interns, emails, text: `Creates 1 project and ${plural(tasks, "task")} for ${plural(interns, "intern")}, and sends ${plural(emails, "task email")}.` };
}

export function rejectProblem(reason) {
  const text = String(reason || "").trim();
  if (text.length < 3) return "Give the agent a reason (at least 3 characters); it uses it to improve the next plan.";
  if (text.length > 300) return "Keep the reason to 300 characters.";
  return null;
}

/** The steps of an approval in progress, for the progress list. */
export function approvalSteps(detail) {
  const approval = detail.approval;
  if (!approval) return [];
  const done = new Set(approval.tasksDone || []), skipped = new Set(approval.skippedTasks || []);
  const tasks = approval.final?.tasks || [];
  const failed = approval.error?.step;
  const state = (finished, step) => (finished ? "done" : failed === step ? "failed" : "waiting");
  return [
    { id: "project", label: "Create the project", state: state(Boolean(approval.projectId), "project") },
    ...(detail.teamId ? [{ id: "team", label: `Add team ${detail.teamName || ""}`.trim(), state: state(Boolean(approval.teamAssigned), "team") }] : []),
    ...tasks.map((task) => ({ id: `task-${task.index}`, label: `Assign "${task.title}"`, state: skipped.has(task.index) ? "skipped" : state(done.has(task.index), `task-${task.index}`) })),
  ];
}

/** Where a link really goes, so reviewers see the domain before anyone clicks it. */
export function linkHost(url) {
  try { return new URL(url).host; } catch { return ""; }
}
