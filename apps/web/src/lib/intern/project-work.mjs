// Handing in a whole project. The server gives each intern one task of kind "project" on projects that
// are submitted whole; these helpers say how it reads and what can be done with it, on every screen.

const TITLE = "Submit project: ";
export const MAX_SUBMISSION_LINKS = 6;

export const isProjectWork = (task) => task?.kind === "project";
/** What to call a piece of work beside its project's name: a task's title, or "Whole project". */
export const workTitle = (task, fallback = "Task submission") => (isProjectWork(task) ? "Whole project" : task?.title || fallback);
/** The project's name from its hand-in's title ("Submit project: Supermarket" → "Supermarket"). */
export const projectWorkName = (task) => { const title = String(task?.title || ""); return title.startsWith(TITLE) ? title.slice(TITLE.length) : title; };
/** A status as people read it. A whole project isn't "to do": it's either handed in or not. */
export const workStatus = (task) => (isProjectWork(task) && ["Todo", "In progress"].includes(task.status) ? "Not submitted" : task?.status || "");
/** A submission's own status, for the intern and staff: "Submitted" means it is waiting for a review. */
export const submissionStatus = (submission) => (submission?.status === "Submitted" ? "Under review" : submission?.status || "");

/** One intern's work on one project: the whole-project hand-in (if it has one), its tasks, and how far along they are. */
export function projectProgress(tasks = [], projectId) {
  const mine = tasks.filter((task) => task.projectId === projectId);
  const whole = mine.find(isProjectWork) || null, list = mine.filter((task) => !isProjectWork(task));
  const approved = mine.filter((task) => task.status === "Approved").length;
  const approvedTasks = list.filter((task) => task.status === "Approved").length;
  const taskLabel = `${approvedTasks} of ${list.length} task${list.length === 1 ? "" : "s"} approved`;
  const status = whole ? workStatus(whole) : "";
  const wholeLabel = { "Not submitted": "Project not submitted yet", "Under review": "Project under review", "Changes requested": "Changes requested on your project", Approved: "Project approved" }[status] || "";
  return {
    whole, tasks: list, approved, approvedTasks, total: mine.length, percent: mine.length ? Math.round((approved / mine.length) * 100) : 0,
    label: whole ? (list.length ? `${taskLabel} · ${wholeLabel}` : wholeLabel) : list.length ? taskLabel : "No tasks yet",
  };
}

const SUPPORT = "intern.support@olentratechnologies.com";
/**
 * What the intern can do with their project now: `can` is "submit", "revise" (changes were asked for),
 * "change" (it's waiting for a review, so it can still be replaced) or null, with a `reason` when
 * something is in the way.
 */
export function projectWorkAction({ task, application, intern, handbookLocked = false } = {}) {
  if (!task) return { can: null, label: "", reason: "" };
  if (task.status === "Approved") return { can: null, label: "", reason: "" };
  if (intern?.status === "Paused") return { can: null, label: "", reason: `Your internship is suspended, so you can’t submit work now. Write to ${SUPPORT}.` };
  if (intern?.status === "Completed") return { can: null, label: "", reason: "Your internship is complete, so submissions are closed." };
  if (application?.status !== "Joined" || intern?.status !== "Active") return { can: null, label: "", reason: "You can submit once your internship is active." };
  if (handbookLocked) return { can: null, label: "", reason: "Read and acknowledge the handbook to submit your work.", href: "/intern/portal/handbook", cta: "Open handbook" };
  if (task.status === "Under review") return { can: "change", label: "Change submission", reason: "" };
  if (task.status === "Changes requested") return { can: "revise", label: "Submit revision", reason: "" };
  return { can: "submit", label: "Submit project", reason: "" };
}

/** "https://www.github.com/me/app/" → "github.com/me/app", shortened when it's long. */
const shortUrl = (url) => { try { const { hostname, pathname } = new URL(url), name = `${hostname.replace(/^www\./, "")}${pathname.replace(/\/$/, "")}`; return name.length > 48 ? `${name.slice(0, 47)}…` : name; } catch { return ""; } };
const web = (url) => { try { return ["http:", "https:"].includes(new URL(url).protocol); } catch { return false; } };
/** Every link on a submission, the main one first: `{ url, label }`, web addresses only. */
export function submissionLinks(submission) {
  return [{ url: submission?.url, label: "" }, ...(Array.isArray(submission?.links) ? submission.links : [])]
    .filter((link) => web(link?.url)).map((link) => ({ url: link.url, label: link.label || shortUrl(link.url) }));
}

/** A code repository, going by its address: staff look for these first. */
export const isRepository = (url) => { try { return /(^|\.)(github\.com|gitlab\.com|bitbucket\.org)$/.test(new URL(url).hostname); } catch { return false; } };

/** The newest version of one task's submissions. */
export const latestSubmission = (submissions = [], taskId) => submissions.filter((item) => item.taskId === taskId).sort((a, b) => Number(b.version) - Number(a.version))[0] || null;

/** What a revision or a change starts from: everything sent last time, so nothing has to be typed again. */
export function submissionDraft(previous) {
  const links = [{ url: previous?.url || "", label: "" }, ...(Array.isArray(previous?.links) ? previous.links : []).map((link) => ({ url: link.url || "", label: link.label || "" }))];
  return { notes: previous?.notes || "", links: links.slice(0, MAX_SUBMISSION_LINKS), attachment: previous?.attachmentId ? { id: previous.attachmentId, name: `File from version ${previous.version}` } : null };
}
/** "github.com/me/app" → "https://github.com/me/app"; anything with a scheme is left as typed. */
export const withScheme = (value) => { const url = String(value || "").trim(); return !url || /^[a-z][a-z\d+.-]*:/i.test(url) ? url : `https://${url}`; };
/** The form as the server takes it: the first link is the main one, empty rows are dropped. */
export function submissionPayload({ notes = "", links = [], attachment = null, replace = false }) {
  const filled = links.map((link) => ({ label: String(link.label || "").trim(), url: withScheme(link.url) })).filter((link) => link.url);
  return { notes: String(notes).trim(), url: filled[0]?.url || "", ...(filled.length > 1 ? { links: filled.slice(1) } : {}), ...(attachment ? { attachmentId: attachment.id } : {}), ...(replace ? { replace: true } : {}) };
}

/** "1 task", "2 projects", or "3 pieces of work" for a mix, for the home page. */
export function countWork(items = []) {
  const count = items.length, whole = items.filter(isProjectWork).length;
  const noun = !whole ? "task" : whole === count ? "project" : null;
  return noun ? `${count} ${noun}${count === 1 ? "" : "s"}` : `${count} pieces of work`;
}

// ---- Staff: everyone's hand-in for one project ----
/** The list's filters, in the order staff act on them. `status` is what the server stores. */
export const HAND_IN_FILTERS = [
  { id: "all", label: "Everyone" },
  { id: "review", label: "Waiting for review", status: "Under review" },
  { id: "missing", label: "Not submitted", status: "Todo" },
  { id: "changes", label: "Changes requested", status: "Changes requested" },
  { id: "approved", label: "Approved", status: "Approved" },
];
/** How many interns each filter holds, from task.list `counts.statuses`. */
export function handInCounts(statuses = {}) {
  const at = (name) => Number(statuses?.[name]) || 0;
  const counts = { review: at("Under review"), missing: at("Todo") + at("In progress"), changes: at("Changes requested"), approved: at("Approved") };
  const all = counts.review + counts.missing + counts.changes + counts.approved;
  return { ...counts, all, submitted: all - counts.missing };
}
/** How many submissions one bulk review request carries, so progress shows and no request runs long. */
export const BULK_REVIEW_CHUNK = 20;
/**
 * The ticked submissions, out of everything `waiting` for a review. `chosen` maps each intern's task to
 * the version that was on screen when it was ticked: one that has been replaced since is in `replaced`,
 * not `picked`, so nobody approves work they haven't had the chance to see.
 */
export function pickedSubmissions(waiting = [], chosen = new Map()) {
  const ticked = waiting.filter((task) => chosen.has(task.id));
  return { picked: ticked.filter((task) => chosen.get(task.id) === task.submissionVersion), replaced: ticked.filter((task) => chosen.get(task.id) !== task.submissionVersion) };
}
/** Sends one decision for many submissions, in chunks. Stops at the first request that fails, with what was done by then. */
export async function runBulkReview(tasks, send, onProgress = () => {}) {
  const reviewed = [], skipped = [];
  for (let start = 0; start < tasks.length; start += BULK_REVIEW_CHUNK) {
    const chunk = tasks.slice(start, start + BULK_REVIEW_CHUNK);
    const result = await Promise.resolve(send(chunk.map((task) => ({ taskId: task.id, version: task.submissionVersion })))).catch(() => null);
    if (!result?.ok) return { reviewed, skipped, error: typeof result?.error === "string" && result.error ? result.error : "The connection was lost. Please try again." };
    reviewed.push(...(result.data?.taskIds || []));
    skipped.push(...(result.data?.skipped || []));
    onProgress(start + chunk.length);
  }
  return { reviewed, skipped, error: "" };
}
/** India's calendar day, like every due date here. */
const indiaDay = (now) => new Date(now + 5.5 * 3_600_000).toISOString().slice(0, 10);
/** Sent after its due date, or still open past it. */
export const isLate = (task, now = Date.now()) => (["Todo", "In progress"].includes(task?.status) ? Boolean(task.dueOn) && indiaDay(now) > task.dueOn : Boolean(task?.submittedLate));
export const canGiveMoreTime = (task) => ["Todo", "In progress", "Changes requested"].includes(task?.status);
/** The first date one intern can be given: after the project's own, and not in the past. */
export function earliestExtension(task, project, now = Date.now()) {
  const due = String(project?.dueOn || ""), today = indiaDay(now);
  const next = /^\d{4}-\d{2}-\d{2}$/.test(due) ? new Date(Date.parse(`${due}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10) : today;
  return next > today ? next : today;
}
