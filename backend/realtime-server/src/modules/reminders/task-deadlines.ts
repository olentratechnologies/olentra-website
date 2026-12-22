import type { Collection, Document } from "mongodb";

import { isProjectWork } from "../lifecycle/project-work";

type Row = Document & { _id: string };
type CollectionFactory = (name: string) => Collection<Row>;
/** One task in an intern's deadline reminder, as it was when the reminder was queued. */
export type DeadlineItem = { taskId: string; dueOn: string; stage: "due-soon" | "overdue" };

/** A task still waiting on the intern (not handed in or approved). */
export const OPEN_TASK = ["Todo", "In progress", "Changes requested"];

/** "2 tasks overdue, 1 due soon"; or the task's own title when there is only one. A whole project counts as one task in a list. */
export function deadlineTitle(items: { stage: string; title: string; project?: string }[]) {
  const overdue = items.filter(item => item.stage === "overdue").length, soon = items.length - overdue;
  if (items.length === 1 && items[0]!.project) return `${overdue ? "Project overdue" : "Project due soon"}: ${items[0]!.project.replace(/[\r\n]+/g, " ")}`;
  if (items.length === 1) return `${overdue ? "Task overdue" : "Task due soon"}: ${items[0]!.title.replace(/[\r\n]+/g, " ")}`;
  if (!overdue) return `${soon} tasks due soon`;
  return `${overdue} ${overdue === 1 ? "task" : "tasks"} overdue${soon ? `, ${soon} due soon` : ""}`;
}

/**
 * An intern's one reminder about every task that is due or overdue, checked again just before it is
 * sent: tasks handed in, moved to another date or no longer theirs are left out. Null when none are left.
 */
export async function deadlineEmail(collection: CollectionFactory, applicationId: string, payload: Record<string, string>) {
  let queued: DeadlineItem[];
  try { queued = JSON.parse(payload.items || "[]"); } catch { return null; }
  if (!Array.isArray(queued) || !queued.length) return null;
  const [recipient, intern, rows] = await Promise.all([
    collection("applications").findOne({ _id: applicationId }, { projection: { name: 1, email: 1 } }),
    collection("interns").findOne({ applicationId, status: "Active" }, { projection: { _id: 1 } }),
    collection("tasks").find({ _id: { $in: queued.map(item => item.taskId) }, applicationId, status: { $in: OPEN_TASK } }).toArray(),
  ]);
  if (!recipient || !intern || !rows.length) return null;
  const projects = new Map((await collection("projects").find({ _id: { $in: [...new Set(rows.map(row => row.projectId))] }, team: applicationId, status: { $ne: "Completed" } }).toArray()).map(row => [row._id, row]));
  const items = queued.flatMap(item => {
    const task = rows.find(row => row._id === item.taskId), project = task && projects.get(task.projectId);
    return task && project && task.dueOn === item.dueOn ? [{ stage: item.stage, dueOn: item.dueOn, title: String(task.title), projectId: String(project._id), projectName: String(project.name), ...(isProjectWork(task) ? { project: String(project.name) } : {}) }] : [];
  }).sort((a, b) => a.dueOn.localeCompare(b.dueOn));
  if (!items.length) return null;
  const projectIds = new Set(items.map(item => item.projectId));
  return {
    to: String(recipient.email), subject: deadlineTitle(items),
    intro: `Hi ${recipient.name},\n\n${items.length === 1 ? items[0]!.project ? "This project needs your attention. Finish it, then open it and choose Submit project" : "This task needs your attention. Finish it and submit your work" : "These tasks need your attention. Finish each one and submit your work"} in the portal. If you're stuck or need more time, tell your mentor.`,
    items: items.map(item => `${item.stage === "overdue" ? "Overdue" : "Due soon"}: ${item.project ? `the whole project ${item.project.replace(/[\r\n]+/g, " ")}` : `${item.title.replace(/[\r\n]+/g, " ")} (${item.projectName.replace(/[\r\n]+/g, " ")})`}, due ${item.dueOn}`),
    ctaLabel: projectIds.size === 1 ? "Open project" : "Open your projects",
    ctaPath: projectIds.size === 1 ? `/intern/portal/projects/${encodeURIComponent(items[0]!.projectId)}` : "/intern/portal/projects",
  };
}
