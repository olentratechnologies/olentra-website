import { DomainError } from "../../shared/errors";
import { MAX_QUOTE, MIN_QUOTE } from "../stories/stories.service";
import type { ActionTool, EditableField, InputSchema, Preview, ToolAnnotations } from "./tools";

/**
 * Changes the assistant can make in the portal, each only after the person approves its card.
 * `prepare` reads the person's real data (as them) to check the change is possible and to fill
 * in what the model must not choose: the application, the offer version, task titles. The card's
 * preview is built from the exact command that will run, never from the model's own words.
 *
 * Left out on purpose, so they stay in the portal:
 *   handbook acknowledgement (the person must read to the end and sign with their name),
 *   onboarding details and documents (personal data and uploads), name, phone and college,
 *   and anything staff do.
 */
const WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true };
const SERIOUS: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: true };
const schema = (properties: Record<string, unknown>, required: string[] = []): InputSchema => ({ type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false });
const text = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";
const fail = (message: string): never => { throw new DomainError("CONFLICT", message); };
const shown = (value: unknown) => value === undefined || value === null || value === "" ? "—" : String(value);
const day = (iso: unknown) => {
  const value = String(iso || "");
  if (!/^\d{4}-\d{2}-\d{2}/.test(value)) return shown(value);
  const at = value.length === 10 ? new Date(`${value}T12:00:00+05:30`) : new Date(value);
  return Number.isNaN(at.getTime()) ? value : new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(at);
};
const url = (value: unknown) => { const link = text(value, 2000); if (link && !/^https?:\/\/\S+$/i.test(link)) throw new DomainError("INVALID_REQUEST", "Use an http or https link."); return link; };
const snapshot = async (read: (method: string, params?: Record<string, unknown>) => Promise<any>) => (await read("intern.snapshot", {}))?.my ?? {};
const ownTask = (my: any, taskId: unknown) => {
  const task = (my.tasks ?? []).find((row: any) => row.id === taskId);
  if (!task) throw new DomainError("NOT_FOUND", "That isn't one of your tasks.");
  if (["Under review", "Approved"].includes(String(task.status))) fail(`"${task.title}" is already submitted or approved.`);
  return task;
};
const pendingOffer = (my: any) => {
  const offer = my.offer;
  if (!offer || offer.status !== "Sent") fail("There's no offer waiting for your decision.");
  return offer;
};
/** Only the terms of an offer are kept with an action (never the name, email or college on it). */
const terms = (o: any) => ({ version: o?.version, startOn: o?.startOn, endOn: o?.endOn, durationLabel: o?.durationLabel, payType: o?.payType, stipend: o?.stipend, stipendPeriod: o?.stipendPeriod, workMode: o?.workMode, expiresOn: o?.expiresOn });
const offerFields = (o: Record<string, any>): Preview["fields"] => [
  { label: "Dates", value: `${day(o.startOn)} to ${day(o.endOn)}` },
  ...(o.durationLabel ? [{ label: "Length", value: String(o.durationLabel) }] : []),
  ...(o.payType === "commission" ? [{ label: "Compensation", value: "Commission-based" }]
    : o.stipend !== undefined ? [{ label: "Stipend", value: Number(o.stipend) ? `₹${Number(o.stipend).toLocaleString("en-IN")} a ${o.stipendPeriod || "month"}` : "Unpaid" }] : []),
  ...(o.workMode ? [{ label: "Work mode", value: String(o.workMode) }] : []),
  ...(o.expiresOn ? [{ label: "Decide by", value: day(o.expiresOn) }] : []),
];
const reasonField: EditableField = { name: "reason", label: "Reason (optional)", type: "textarea", max: 1000, optional: true };

const HELP_PAGES = new Map([
  ["/intern/portal", "Dashboard"], ["/intern/portal/application", "My Application"],
  ["/intern/portal/onboarding", "Onboarding"], ["/intern/portal/projects", "My Projects"],
  ["/intern/portal/performance", "Performance"],
  ["/intern/portal/team", "My Team"], ["/intern/portal/attendance", "Attendance"],
  ["/intern/portal/submissions", "Submissions"], ["/intern/portal/certificates", "Certificates & Documents"],
  ["/intern/portal/profile", "My Profile"], ["/intern/portal/handbook", "Handbook"],
]);

/** The help menu shares a fixed page label. The person can add any other context on the card. */
export function helpDraft(kind: unknown, context: unknown): { subject: string; body: string } {
  const path = typeof context === "string" ? context.replace(/\/$/, "") : "";
  const page = HELP_PAGES.get(path) ?? (/^\/intern\/portal\/projects\/[\w-]+$/.test(path) ? "My Projects" : null);
  const where = page ? `\n\nPortal page: ${page}` : "";
  if (kind === "report_problem") return { subject: "Problem with the Olentra Assistant", body: `I ran into a problem with the Olentra Assistant and would appreciate help.${where}` };
  if (kind === "talk_to_person") return { subject: "I'd like to talk to the Olentra team", body: `I'd like to speak with someone from the Olentra team.${where}` };
  throw new DomainError("INVALID_REQUEST", "Choose how you'd like help.");
}

export const ACTION_TOOLS: ActionTool[] = [
  {
    kind: "action", name: "submit_daily_update", title: "Submit today's daily update", version: "1", method: "worklog.submit", annotations: WRITE,
    description: "Prepares today's daily update (what they worked on, optional hours, link and task) for the person to review and approve. Draft the summary from what the person told you; don't invent work. Submitting again replaces today's update.",
    inputSchema: schema({ summary: { type: "string", minLength: 15, maxLength: 2000 }, hours: { type: "number", minimum: 0.5, maximum: 16 }, link: { type: "string" }, taskId: { type: "string" } }, ["summary"]),
    prepare: async (input, _actor, read) => {
      const summary = text(input.summary, 2000);
      if (summary.length < 15) throw new DomainError("INVALID_REQUEST", "The daily update needs at least 15 characters about the work.");
      const my = input.taskId ? await snapshot(read) : null;
      const task = my ? (my.tasks ?? []).find((row: any) => row.id === input.taskId) : null;
      if (input.taskId && !task) throw new DomainError("NOT_FOUND", "That isn't one of your tasks.");
      const hours = input.hours === undefined || input.hours === null ? null : Number(input.hours);
      return { params: { summary, hours, link: url(input.link), taskId: task?.id ?? "" }, context: { taskTitle: task?.title ?? "" } };
    },
    preview: (p, c) => ({ title: "Submit today's daily update", fields: [{ label: "What I worked on", value: shown(p.summary) }, { label: "Hours", value: shown(p.hours) }, { label: "Link", value: shown(p.link) }, { label: "Task", value: shown(c.taskTitle) }], note: "If you already sent one today, this replaces it." }),
    editable: [{ name: "summary", label: "What I worked on", type: "textarea", min: 15, max: 2000 }, { name: "hours", label: "Hours", type: "number", min: 0.5, max: 16, optional: true }, { name: "link", label: "Link", type: "url", max: 2000, optional: true }],
    outcome: () => "Today's daily update is saved.",
  },
  {
    kind: "action", name: "submit_weekly_checkin", title: "Submit this week's check-in", version: "1", method: "checkin.submit", annotations: WRITE,
    description: "Prepares this week's check-in (what got done, blockers, and how the week felt from 1 to 5) for the person to approve. Use their own words; ask for the mood if they didn't say.",
    inputSchema: schema({ done: { type: "string", minLength: 1, maxLength: 2000 }, blockers: { type: "string", maxLength: 2000 }, mood: { type: "integer", minimum: 1, maximum: 5 } }, ["done", "mood"]),
    prepare: async input => {
      const mood = Number(input.mood);
      if (!Number.isInteger(mood) || mood < 1 || mood > 5) throw new DomainError("INVALID_REQUEST", "Ask how the week felt, from 1 to 5.");
      return { params: { done: text(input.done, 2000), blockers: text(input.blockers, 2000), mood } };
    },
    preview: p => ({ title: "Submit this week's check-in", fields: [{ label: "This week", value: shown(p.done) }, { label: "Blockers", value: shown(p.blockers) }, { label: "How the week felt", value: `${shown(p.mood)} of 5` }] }),
    editable: [{ name: "done", label: "This week", type: "textarea", max: 2000 }, { name: "blockers", label: "Blockers", type: "textarea", max: 2000, optional: true }, { name: "mood", label: "How the week felt (1–5)", type: "number", min: 1, max: 5, integer: true }],
    outcome: () => "This week's check-in is submitted.",
  },
  {
    kind: "action", name: "start_task", title: "Start a task", version: "1", method: "task.start", annotations: WRITE,
    description: "Marks one of the person's tasks as in progress, after they approve. Use the task id from the overview.",
    inputSchema: schema({ taskId: { type: "string" } }, ["taskId"]),
    prepare: async (input, _actor, read) => { const task = ownTask(await snapshot(read), input.taskId); return { params: { taskId: task.id }, context: { title: task.title, dueOn: task.dueOn } }; },
    preview: (_p, c) => ({ title: `Start "${c.title}"`, fields: [{ label: "Due", value: day(c.dueOn) }] }),
    outcome: (_r, _p, c) => `"${c.title}" is now in progress.`,
  },
  {
    kind: "action", name: "submit_task_work", title: "Submit work for a task", version: "1", method: "submission.create", annotations: WRITE,
    description: "Submits the person's work for one of their tasks, or a whole project (its open task has kind \"project\" and is titled \"Submit project: …\"): a link to the work and/or notes, after they approve. Files can only be attached on the task page. Never write the work itself for them.",
    inputSchema: schema({ taskId: { type: "string" }, url: { type: "string" }, notes: { type: "string", maxLength: 10000 } }, ["taskId"]),
    prepare: async (input, _actor, read) => {
      const task = ownTask(await snapshot(read), input.taskId);
      const params = { taskId: task.id, url: url(input.url), notes: text(input.notes, 10000) };
      if (!params.url && !params.notes) throw new DomainError("INVALID_REQUEST", "Ask for a link to the work or a note about it.");
      return { params, context: { title: task.title } };
    },
    preview: (p, c) => ({ title: String(c.title).startsWith("Submit project: ") ? String(c.title) : `Submit your work for "${c.title}"`, fields: [{ label: "Link", value: shown(p.url) }, { label: "Notes", value: shown(p.notes) }], note: "Staff will review it. Until they do, you can still change it in the portal." }),
    editable: [{ name: "url", label: "Link to the work", type: "url", max: 2000, optional: true }, { name: "notes", label: "Notes", type: "textarea", max: 10000, optional: true }],
    outcome: (_r, _p, c) => `Your work for "${c.title}" is submitted for review.`,
  },
  {
    kind: "action", name: "acknowledge_warning", title: "Acknowledge a warning", version: "2", method: "warnings.acknowledge", annotations: WRITE,
    description: "Acknowledges one of the person's warnings, optionally with a reply to staff, after they approve. Get the warning id from get_my_warnings.",
    inputSchema: schema({ warningId: { type: "string" }, response: { type: "string", maxLength: 1000 } }, ["warningId"]),
    prepare: async (input, _actor, read) => {
      const warning = ((await read("warnings.mine", {}))?.warnings ?? []).find((row: any) => row.id === input.warningId);
      if (!warning) throw new DomainError("NOT_FOUND", "That warning isn't on your record.");
      if (warning.acknowledgedAt || warning.acknowledged) fail("You've already acknowledged that warning.");
      // warnings.mine gives a level label, a list of reasons and an optional note (modules/warnings shapeRow).
      const reasons = (warning.reasons ?? []).map((row: any) => [row?.label, row?.detail].filter(Boolean).join(": ")).filter(Boolean);
      const reason = [warning.label, ...reasons, warning.note].filter(Boolean).join(" · ");
      return { params: { id: warning.id, response: text(input.response, 1000) }, context: { reason, issuedAt: warning.issuedAt ?? "" } };
    },
    preview: (p, c) => ({ title: `Acknowledge the warning from ${day(c.issuedAt)}`, fields: [{ label: "Warning", value: shown(c.reason) }, { label: "My reply to staff", value: shown(p.response) }] }),
    editable: [{ name: "response", label: "Reply to staff (optional)", type: "textarea", max: 1000, optional: true }],
    outcome: (_r, p) => p.response ? "Warning acknowledged, and your reply was sent to staff." : "Warning acknowledged.",
  },
  {
    kind: "action", name: "update_my_profile", title: "Update my profile", version: "1", method: "profile.update", annotations: WRITE,
    description: "Updates the person's bio, GitHub link, LinkedIn link, or skills (add or remove), after they approve. Name, phone and college can only be changed on the My Profile page.",
    inputSchema: schema({ bio: { type: "string", maxLength: 1000 }, github: { type: "string" }, linkedin: { type: "string" }, addSkills: { type: "array", items: { type: "string" }, maxItems: 20 }, removeSkills: { type: "array", items: { type: "string" }, maxItems: 20 } }),
    prepare: async (input, actor, read) => {
      const app = await read("application.get", { id: actor.applicationId });
      const params: Record<string, unknown> = {}, before: Record<string, unknown> = {};
      for (const name of ["bio", "github", "linkedin"]) if (input[name] !== undefined) { params[name] = name === "bio" ? text(input[name], 1000) : url(input[name]); before[name] = app?.[name] ?? ""; }
      const add = Array.isArray(input.addSkills) ? input.addSkills.map(skill => text(skill, 60)).filter(Boolean) : [];
      const remove = new Set((Array.isArray(input.removeSkills) ? input.removeSkills : []).map(skill => text(skill, 60).toLowerCase()));
      if (add.length || remove.size) {
        const current: string[] = Array.isArray(app?.skills) ? app.skills.map(String) : [];
        const next = [...current.filter(skill => !remove.has(skill.toLowerCase())), ...add.filter(skill => !current.some(old => old.toLowerCase() === skill.toLowerCase()))].slice(0, 50);
        params.skills = next; before.skills = current;
      }
      if (!Object.keys(params).length) throw new DomainError("INVALID_REQUEST", "Say what to change: bio, GitHub, LinkedIn or skills.");
      return { params, context: { before } };
    },
    preview: (p, c) => {
      const before = (c.before ?? {}) as Record<string, unknown>, label: Record<string, string> = { bio: "Bio", github: "GitHub", linkedin: "LinkedIn", skills: "Skills" };
      const value = (v: unknown) => Array.isArray(v) ? (v.length ? v.join(", ") : "—") : shown(v);
      return { title: "Update your profile", fields: Object.keys(p).map(name => ({ label: label[name] ?? name, value: `${value(before[name])} → ${value(p[name])}` })) };
    },
    editable: [{ name: "bio", label: "Bio", type: "textarea", max: 1000, optional: true }, { name: "github", label: "GitHub link", type: "url", max: 300, optional: true }, { name: "linkedin", label: "LinkedIn link", type: "url", max: 300, optional: true }],
    outcome: () => "Your profile is updated.",
  },
  {
    kind: "action", name: "mark_notifications_read", title: "Mark notifications as read", version: "1", method: "notification.markRead", annotations: WRITE,
    description: "Marks all of the person's unread notifications as read, after they approve.",
    inputSchema: schema({}),
    prepare: async (_input, _actor, read) => {
      const items = (await read("notification.list", { page: 1, pageSize: 100 }))?.items ?? [];
      const ids = items.filter((row: any) => row.unread === true).map((row: any) => row.id).filter(Boolean);
      if (!ids.length) fail("You have no unread notifications.");
      return { params: { ids }, context: { count: ids.length } };
    },
    preview: (_p, c) => ({ title: `Mark ${c.count} ${c.count === 1 ? "notification" : "notifications"} as read`, fields: [] }),
    outcome: (_r, _p, c) => `Marked ${c.count} ${c.count === 1 ? "notification" : "notifications"} as read.`,
  },
  {
    kind: "action", name: "ask_staff", title: "Message the Olentra team", version: "1", method: "message.send", annotations: WRITE,
    description: "Sends the person's question or request to Olentra staff as a portal message, after they approve. Use it when the answer isn't in their data, or for things only staff can do (an interview reschedule, a deadline extension, a correction). Write a short subject and a clear message in their words; add context from the chat only if it helps.",
    inputSchema: schema({ subject: { type: "string", minLength: 3, maxLength: 140 }, body: { type: "string", minLength: 10, maxLength: 3000 } }, ["subject", "body"]),
    prepare: async (input, actor) => {
      const subject = text(input.subject, 140), body = text(input.body, 3000);
      if (!subject || body.length < 10) throw new DomainError("INVALID_REQUEST", "Write a subject and a message of at least 10 characters.");
      return { params: { applicationId: actor.applicationId, subject, body } };
    },
    preview: p => ({ title: "Send a message to the Olentra team", fields: [{ label: "Subject", value: shown(p.subject) }, { label: "Message", value: shown(p.body) }], note: "Staff reply in the portal; you'll get a notification." }),
    editable: [{ name: "subject", label: "Subject", type: "text", max: 140 }, { name: "body", label: "Message", type: "textarea", min: 10, max: 3000 }],
    outcome: () => "Your message is sent. Staff reply in the portal, and you'll get a notification.",
  },
  {
    kind: "action", name: "mark_resource_done", title: "Mark a learning resource done", version: "1", method: "resource.complete", annotations: WRITE,
    description: "Marks one of the person's learning resources as done, after they approve. Use the resource id from the overview.",
    inputSchema: schema({ resourceId: { type: "string" } }, ["resourceId"]),
    prepare: async (input, _actor, read) => {
      const row = ((await snapshot(read)).resources ?? []).find((item: any) => item.id === input.resourceId);
      if (!row) throw new DomainError("NOT_FOUND", "That resource isn't in your learning list.");
      return { params: { resourceId: row.id, done: true }, context: { title: row.title } };
    },
    preview: (_p, c) => ({ title: `Mark "${c.title}" as done`, fields: [] }),
    outcome: (_r, _p, c) => `"${c.title}" is marked as done.`,
  },
  {
    kind: "action", name: "submit_feedback", title: "Give end-of-internship feedback", version: "1", method: "feedback.submit", annotations: WRITE,
    description: "Submits the person's end-of-internship feedback: program rating and mentoring rating (1 to 5), whether they'd recommend it, and an optional comment, after they approve. Only once the internship is completed; ask for each rating rather than guessing.",
    inputSchema: schema({ programRating: { type: "integer", minimum: 1, maximum: 5 }, mentorRating: { type: "integer", minimum: 1, maximum: 5 }, recommend: { type: "boolean" }, comment: { type: "string", maxLength: 2000 } }, ["programRating", "mentorRating", "recommend"]),
    prepare: async (input, _actor, read) => {
      const status = await read("feedback.mine", {});
      if (status?.submitted) fail("You've already given your feedback. Thank you!");
      if (!status?.eligible) fail("Feedback opens when your internship is completed.");
      const rate = (value: unknown) => { const n = Number(value); if (!Number.isInteger(n) || n < 1 || n > 5) throw new DomainError("INVALID_REQUEST", "Ratings go from 1 to 5."); return n; };
      return { params: { programRating: rate(input.programRating), mentorRating: rate(input.mentorRating), recommend: input.recommend === true, comment: text(input.comment, 2000) } };
    },
    preview: p => ({ title: "Submit your internship feedback", fields: [{ label: "The program", value: `${p.programRating} of 5` }, { label: "Mentoring", value: `${p.mentorRating} of 5` }, { label: "Would recommend", value: p.recommend ? "Yes" : "No" }, { label: "Comment", value: shown(p.comment) }], note: "Feedback can be given once." }),
    editable: [{ name: "programRating", label: "The program (1–5)", type: "number", min: 1, max: 5, integer: true }, { name: "mentorRating", label: "Mentoring (1–5)", type: "number", min: 1, max: 5, integer: true }, { name: "comment", label: "Comment", type: "textarea", max: 2000, optional: true }],
    outcome: () => "Thank you, your feedback is submitted.",
  },
  {
    kind: "action", name: "submit_story", title: "Submit my success story", version: "3", method: "story.submit", annotations: SERIOUS, confirmPhrase: "PUBLISH",
    description: `Submits the person's success-story quote (${MIN_QUOTE} to ${MAX_QUOTE} characters) for the careers page, after they approve and type PUBLISH; stories open once their certificate is issued. Use their own words. Approving is their consent to show it publicly, and the card says so.`,
    inputSchema: schema({ quote: { type: "string", minLength: MIN_QUOTE, maxLength: MAX_QUOTE } }, ["quote"]),
    prepare: async (input, _actor, read) => {
      const quote = text(input.quote, 2000).replace(/\s+/g, " ");
      if (quote.length < MIN_QUOTE || quote.length > MAX_QUOTE) throw new DomainError("INVALID_REQUEST", `A story needs ${MIN_QUOTE} to ${MAX_QUOTE} characters (this one has ${quote.length}).`);
      const existing = await read("story.mine", {});
      // The portal needs explicit consent to show the story publicly: the typed PUBLISH on this card is that consent.
      return { params: { quote, consent: true }, context: { replaces: existing?.status ?? "" } };
    },
    preview: (p, c) => ({
      title: c.replaces ? "Replace your success story" : "Submit your success story", fields: [{ label: "Your words", value: shown(p.quote) }],
      note: `By typing PUBLISH and approving, you agree Olentra may show your story publicly on the careers page. Staff review it first.${c.replaces ? " This replaces your current story, which comes off the careers page until the new one is approved." : ""}`,
    }),
    editable: [{ name: "quote", label: "Your words", type: "textarea", min: MIN_QUOTE, max: MAX_QUOTE }],
    outcome: () => "Your story is submitted for review.",
  },

  // Hand-offs and access (phase 3).
  {
    kind: "action", name: "request_project_suggestion", title: "Ask the research team for a project", version: "1", method: "projectRequest.ask", annotations: WRITE,
    description: "Asks Olentra's AI research team to suggest a project that fits the intern's skills and role, when they have no project. Check get_my_project_request first. Use a research area only if the person chose one; otherwise the program director chooses. Staff review the project before it's assigned.",
    inputSchema: schema({ area: { type: "string", maxLength: 120 }, lengthDays: { type: "integer", minimum: 7, maximum: 120 } }),
    prepare: async (input, _actor, read) => {
      const view = await read("projectRequest.mine", {});
      if (!view?.canAsk) fail(view?.why ?? "You can't ask for a project right now.");
      const areas: { id: string; label: string }[] = view.areas ?? [];
      const wanted = text(input.area, 120).toLowerCase();
      const area = wanted ? areas.find(row => row.label.toLowerCase() === wanted) ?? areas.find(row => row.label.toLowerCase().includes(wanted)) : areas.find(row => row.id.startsWith("director:")) ?? areas[0];
      if (!area) throw new DomainError("INVALID_REQUEST", `Choose one of the research areas: ${areas.map(row => row.label).join(", ")}.`);
      const bounds = view.length;
      const length = input.lengthDays === undefined || input.lengthDays === null ? bounds.default : Number(input.lengthDays);
      if (!Number.isInteger(length) || length < bounds.min || length > bounds.max) throw new DomainError("INVALID_REQUEST", `Choose a length of ${bounds.min} to ${bounds.max} days.`);
      return { params: { categoryId: area.id, lengthDays: length }, context: { area: area.label } };
    },
    preview: (p, c) => ({ title: "Ask the research team for a project", fields: [{ label: "Research area", value: shown(c.area) }, { label: "Length", value: `${p.lengthDays} days` }], note: "The research agents get only your role, skills and internship dates, never your name or contact details. The Olentra team reviews the project before assigning it to you, usually within a day." }),
    outcome: () => "Sent to the research team. You'll get an update here and a notification when your project is ready.",
  },
  {
    kind: "action", name: "resend_repository_invite", title: "Send my GitHub invite again", version: "2", method: "github.resendMine", annotations: WRITE,
    description: "Sends the person's GitHub repository invite for one of their projects again, when the invite is still open or failed (for example it expired or got lost). An open invite they can't find is the usual reason, so when they ask, prepare the card. Check get_my_access first. Access that was removed needs staff.",
    inputSchema: schema({ projectId: { type: "string" } }, ["projectId"]),
    prepare: async (input, _actor, read) => {
      const result = await read("intern.snapshot", {}), my = result?.my ?? {};
      if (result?.data?.githubIntegration?.enabled === false) fail("GitHub access isn't set up yet. Your mentor will add you to the repository.");
      const project = (my.projects ?? []).find((row: any) => row.id === input.projectId);
      if (!project) throw new DomainError("NOT_FOUND", "That isn't one of your projects.");
      const repos = (project.links ?? []).filter((link: any) => link.kind === "repository");
      if (!repos.length) fail("This project has no GitHub repository.");
      const login = my.application?.githubAccount?.login;
      if (!login) fail("Connect your GitHub account on the project page first; the invite goes to that account.");
      if (repos.every((link: any) => link.myAccess === "granted")) fail("You already have access to this project's repository.");
      if (repos.every((link: any) => ["paused", "ended"].includes(link.myAccess))) fail("Your repository access is paused or has ended. Message the team if you need it back.");
      return { params: { projectId: project.id }, context: { project: project.name, repositories: repos.map((link: any) => link.label || link.url).join(", "), login } };
    },
    preview: (_p, c) => ({ title: "Send your GitHub invite again", fields: [{ label: "Project", value: shown(c.project) }, { label: "Repository", value: shown(c.repositories) }, { label: "GitHub account", value: `@${c.login}` }] }),
    outcome: (_r, _p, c) => `A fresh invite is on its way to @${c.login}; it usually arrives within a few minutes. Accept it on GitHub.`,
  },
  {
    kind: "action", name: "get_slack_invite_link", title: "Get my Slack invite link", version: "1", method: "intern.snapshot", annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true }, approveLabel: "Get the link",
    description: "Shows the person the Slack workspace invite link on a card only they see, when they aren't in Slack yet. You never see the link.",
    inputSchema: schema({}),
    prepare: async (_input, _actor, read) => {
      const slack = (await read("intern.snapshot", {}))?.data?.slackIntegration;
      if (!slack?.enabled) fail("Slack isn't set up yet. Message the team for an invite.");
      if (slack.status === "in_slack") fail("You're already in Olentra's Slack workspace.");
      if (!slack.inviteUrl) fail("There's no Slack invite link right now. Message the team for one.");
      return { params: {}, context: { until: slack.expiresOn ?? "" } };
    },
    preview: (_p, c) => ({ title: "Your Slack invite link", fields: c.until ? [{ label: "Valid until", value: day(c.until) }] : [], note: "Use it to join Olentra's Slack workspace. Don't share it." }),
    outcome: () => "Your Slack invite link is ready on this card.",
    link: result => {
      const url = result?.data?.slackIntegration?.inviteUrl;
      return typeof url === "string" && /^https:\/\//.test(url) ? { label: "Join Olentra's Slack", url } : null;
    },
  },
  {
    kind: "action", name: "get_meeting_link", title: "Get my meeting link", version: "1", method: "attendance.join", annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true }, approveLabel: "Get my link",
    description: "Gives the person their own personal Zoom link for one of their meetings (from get_my_attendance), on a card only they see. You never see the link.",
    inputSchema: schema({ meetingId: { type: "string" } }),
    prepare: async (input, _actor, read) => {
      const meetings = ((await read("attendance.mine", { peek: true }))?.meetings ?? []).filter((row: any) => row.canJoin);
      const meeting = input.meetingId ? meetings.find((row: any) => row.seriesId === input.meetingId) : meetings[0];
      if (!meeting) fail(meetings.length || !input.meetingId ? "You have no meeting with a link right now." : "That meeting isn't one of yours.");
      return { params: { seriesId: meeting.seriesId }, context: { title: meeting.title, startTime: meeting.startTime, timezone: meeting.timezone } };
    },
    preview: (_p, c) => ({ title: `Your link for "${c.title}"`, fields: [{ label: "Starts", value: `${shown(c.startTime)}${c.timezone ? ` (${c.timezone})` : ""}` }], note: "This link signs you in as you. Don't share it." }),
    outcome: (_r, _p, c) => `Your personal link for "${c.title}" is ready on this card.`,
    link: result => typeof result?.joinUrl === "string" && /^https:\/\//.test(result.joinUrl) ? { label: "Join the meeting", url: result.joinUrl } : null,
  },

  // Serious: each needs the person to type a word to confirm.
  {
    kind: "action", name: "accept_offer", title: "Accept my internship offer", version: "1", method: "offer.accept", annotations: SERIOUS, confirmPhrase: "ACCEPT",
    description: "Accepts the person's internship offer, after they review the terms and type ACCEPT. Only when they clearly ask to accept.",
    inputSchema: schema({}),
    prepare: async (_input, actor, read) => {
      const offer = pendingOffer(await snapshot(read));
      if (offer.pendingRevision) fail("Your offer has a schedule change waiting. Accept or decline that change instead.");
      if (offer.policy) fail("Review the policies and confirm your name in My Application at /intern/portal/application#internship-offer.");
      return { params: { applicationId: actor.applicationId, version: Number(offer.currentVersion || offer.version || 1) }, context: { terms: terms(offer) } };
    },
    preview: (_p, c) => ({ title: "Accept your internship offer", fields: offerFields(c.terms as Record<string, unknown>), note: "This is your formal acceptance of the offer and its terms." }),
    outcome: () => "Offer accepted. Welcome aboard! Your next step is onboarding in the portal.",
  },
  {
    kind: "action", name: "decline_offer", title: "Decline my internship offer", version: "1", method: "offer.decline", annotations: SERIOUS, confirmPhrase: "DECLINE",
    description: "Declines the person's internship offer, after they type DECLINE. Only when they clearly ask to decline; suggest messaging staff first if they're unsure.",
    inputSchema: schema({ reason: { type: "string", maxLength: 1000 } }),
    prepare: async (input, actor, read) => {
      const offer = pendingOffer(await snapshot(read));
      return { params: { applicationId: actor.applicationId, version: Number(offer.currentVersion || offer.version || 1), reason: text(input.reason, 1000) }, context: { terms: terms(offer) } };
    },
    preview: (p, c) => ({ title: "Decline your internship offer", fields: [...offerFields(c.terms as Record<string, unknown>), { label: "Reason", value: shown(p.reason) }], note: "Declining closes this offer and your application. You can't undo it." }),
    editable: [reasonField],
    outcome: () => "Offer declined. Thank you for letting us know.",
  },
  {
    kind: "action", name: "accept_offer_change", title: "Accept a change to my offer", version: "1", method: "offer.revision.accept", annotations: SERIOUS, confirmPhrase: "ACCEPT",
    description: "Accepts a schedule change Olentra proposed to the person's offer, after they type ACCEPT.",
    inputSchema: schema({}),
    prepare: async (_input, actor, read) => {
      const offer = (await snapshot(read)).offer, change = offer?.pendingRevision;
      if (!change) fail("There's no change to your offer waiting for a decision.");
      if (change.policy) fail("Review the revised policies and confirm your name in My Application at /intern/portal/application#schedule-revision.");
      return { params: { applicationId: actor.applicationId, version: Number(change.version) }, context: { terms: terms(change), current: terms(offer) } };
    },
    preview: (_p, c) => ({ title: "Accept the change to your offer", fields: [{ label: "Now", value: `${day((c.current as any)?.startOn)} to ${day((c.current as any)?.endOn)}` }, ...offerFields(c.terms as Record<string, unknown>)], note: "The new schedule replaces the current one." }),
    outcome: () => "The new schedule is accepted.",
  },
  {
    kind: "action", name: "decline_offer_change", title: "Decline a change to my offer", version: "1", method: "offer.revision.decline", annotations: SERIOUS, confirmPhrase: "DECLINE",
    description: "Declines a schedule change Olentra proposed to the person's offer, after they type DECLINE. Their current terms stay.",
    inputSchema: schema({ reason: { type: "string", maxLength: 1000 } }),
    prepare: async (input, actor, read) => {
      const offer = (await snapshot(read)).offer, change = offer?.pendingRevision;
      if (!change) fail("There's no change to your offer waiting for a decision.");
      return { params: { applicationId: actor.applicationId, version: Number(change.version), reason: text(input.reason, 1000) }, context: { terms: terms(change) } };
    },
    preview: (p, c) => ({ title: "Decline the change to your offer", fields: [...offerFields(c.terms as Record<string, unknown>), { label: "Reason", value: shown(p.reason) }], note: "Your current schedule stays as it is." }),
    editable: [reasonField],
    outcome: () => "The change is declined; your current schedule stays.",
  },
  {
    kind: "action", name: "withdraw_application", title: "Withdraw my application", version: "1", method: "application.withdraw", annotations: SERIOUS, confirmPhrase: "WITHDRAW",
    description: "Withdraws the person's application, after they type WITHDRAW. Only when they clearly ask; any open offer closes with it.",
    inputSchema: schema({ reason: { type: "string", maxLength: 1000 } }),
    prepare: async (input, actor, read) => {
      const app = await read("application.get", { id: actor.applicationId });
      if (!["Applied", "Under Review", "Shortlisted", "Selected"].includes(String(app?.status))) fail("This application can no longer be withdrawn.");
      return { params: { applicationId: actor.applicationId, reason: text(input.reason, 1000) }, context: { role: app?.program ?? app?.programName ?? "", status: app?.status } };
    },
    preview: (p, c) => ({ title: "Withdraw your application", fields: [{ label: "Role", value: shown(c.role) }, { label: "Status now", value: shown(c.status) }, { label: "Reason", value: shown(p.reason) }], note: "This ends your application, and any open offer closes with it. You can't undo it." }),
    editable: [reasonField],
    outcome: () => "Your application is withdrawn.",
  },
  {
    kind: "action", name: "withdraw_story", title: "Withdraw my success story", version: "1", method: "story.withdraw", annotations: SERIOUS, confirmPhrase: "WITHDRAW",
    description: "Removes the person's success story, after they type WITHDRAW.",
    inputSchema: schema({}),
    prepare: async (_input, _actor, read) => { if (!(await read("story.mine", {}))) fail("You haven't submitted a story."); return { params: {} }; },
    preview: () => ({ title: "Withdraw your success story", fields: [], note: "It's removed from review and from the careers page." }),
    outcome: () => "Your story is withdrawn.",
  },
];
