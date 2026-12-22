import type { Collection, Document } from "mongodb";
import { isProjectWork } from "./project-work";

type Row = Document & { _id: string };
const oneLine = (value: unknown) => String(value ?? "").replace(/[\r\n]+/g, " ").trim();

/**
 * The email an intern gets when their work is reviewed, built as it is sent. Null when it no longer
 * applies: the work was deleted, or they have already sent a newer version.
 */
export async function reviewEmail(collection: (name: string) => Collection<Row>, applicationId: string, submissionId: string) {
  const submission = await collection("submissions").findOne({ _id: submissionId, applicationId, status: { $in: ["Approved", "Changes requested"] } });
  if (!submission) return null;
  const [task, recipient] = await Promise.all([
    collection("tasks").findOne({ _id: submission.taskId, applicationId, submissionVersion: submission.version }),
    collection("applications").findOne({ _id: applicationId }, { projection: { name: 1, email: 1 } }),
  ]);
  const project = task && await collection("projects").findOne({ _id: task.projectId }, { projection: { name: 1 } });
  if (!task || !recipient?.email || !project) return null;
  const approved = submission.status === "Approved", whole = isProjectWork(task), projectName = oneLine(project.name);
  const work = whole ? `your project ${projectName}` : `“${oneLine(task.title)}” on ${projectName}`;
  const feedback = String(submission.feedback || "").trim();
  return {
    to: String(recipient.email),
    subject: `${approved ? "Approved" : "Changes requested"}: ${whole ? projectName : oneLine(task.title)}`,
    intro: `Hi ${recipient.name},\n\n${approved ? `Well done. We've approved ${work}.` : `We've reviewed ${work}, and it needs a few changes. Read the feedback, make the changes and submit it again.`}`,
    items: [...(feedback ? [`Feedback: ${feedback}`] : []), `Version reviewed: ${submission.version}`, ...(approved ? [] : [`Due date: ${task.dueOn}`])],
    ctaLabel: approved ? "Open project" : "Make the changes",
    ctaPath: `/intern/portal/projects/${encodeURIComponent(task.projectId)}`,
  };
}
