import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { isTeamMethod, TEAM_WRITE_METHODS } from "../teams/team-methods";

export const isAdmin = (actor: Principal | null) => actor?.role === "company" && actor.staffRole === "admin";
export const can = (actor: Principal | null, permission: string) => !!actor && actor.role === "company" && (isAdmin(actor) || !!actor.staffRole && !!actor.permissions?.includes(permission));
export function requirePermission(actor: Principal | null, ...permissions: string[]) {
  if (!permissions.every(permission => can(actor, permission))) throw new DomainError("FORBIDDEN", "Your internship staff role does not allow this action.");
}
export function requireAdmin(actor: Principal | null) {
  if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Internship admin access is required.");
}

/** All staff entry points must be listed here; unknown operations fail closed. */
export function authorizeStaff(method: string, params: Record<string, any>, actor: Principal) {
  if (!actor.staffRole) throw new DomainError("FORBIDDEN", "Your staff account has no role assigned.");
  if (isAdmin(actor)) return;
  if (((method === "publicAssignment.review" && params.decision === "Qualified") || method === "publicAssignment.qualifyMany") && can(actor, "assignments.qualify")) {
    return requirePermission(actor, "applications.read");
  }
  // "View intern résumés": a joined intern's résumé; the résumé service checks they joined.
  if (method === "application.resume" && can(actor, "interns.read") && can(actor, "interns.resumes")) return;
  const basic: Record<string, string[]> = {
    "intern.public": [], "intern.snapshot": [], "program.batches": [],
    "application.list": ["applications.read"], "application.get": ["applications.read"], "application.emails": ["applications.read"], "application.workflow": ["applications.read"], "application.resume": ["applications.read", "resumes.read"],
    "intern.list": ["interns.read"], "intern.skillProfile": ["interns.read", "interns.profiles"], "task.list": ["tasks.read"], "submission.list": ["submissions.read"], "certificate.list": ["certificates.read"], "story.list": ["certificates.read"], "certificate.verify": [], "story.public": [],
    "analytics.get": ["overview.read"], "insights.staff": ["overview.read"], "notification.list": ["notifications.read"], "notification.markRead": ["notifications.read"],
    "project.link.shareTeam": ["projects.read", "projects.manage"], "project.link.unshareTeam": ["projects.read", "projects.manage"],
    "project.plan.get": ["projects.read"], "project.link.save": ["projects.read", "projects.manage"], "project.link.delete": ["projects.read", "projects.manage"], "project.link.access": ["projects.read", "projects.manage"], "project.link.overrides": ["projects.read", "projects.manage"], "project.link.members": ["projects.read", "projects.manage"], "project.link.history": ["projects.read"], "github.resend": ["projects.read", "projects.manage"], "github.repositories": ["projects.read", "projects.manage"], "github.accounts": ["projects.read", "projects.manage"], "github.checkLink": ["projects.read", "projects.manage"], "github.repository.get": ["projects.read", "projects.manage"], "project.plan.save": ["projects.read", "projects.manage"],
    "project.assign": ["projects.read", "projects.manage"], "project.removeMember": ["projects.read", "projects.manage"], "project.create": ["projects.read", "projects.manage"], "project.copyMany": ["projects.read", "projects.manage"], "project.update": ["projects.read", "projects.manage"], "project.delete": ["projects.read", "projects.manage"],
    "task.remind": ["tasks.read", "tasks.manage"], "task.createMany": ["tasks.read", "tasks.manage"], "task.create": ["tasks.read", "tasks.manage"], "task.update": ["tasks.read", "tasks.manage"], "task.delete": ["tasks.read", "tasks.manage"],
    "application.update": ["applications.read", "applications.review"], "application.bulkUpdate": ["applications.read", "applications.review"], "review.list": ["applications.read"], "staff.reviewers": ["applications.read"], "template.list": [], "view.list": [], "resource.list": [], "checkin.list": [], "feedback.summary": ["overview.read"], "checkin.reply": [], "view.save": [], "view.delete": [], "application.assign": ["applications.read", "applications.review"], "application.bookmark": ["applications.read", "applications.review"], "application.aiReview": ["applications.read"], "application.aiQueue": ["applications.read"], "application.aiReviewRerun": ["applications.read", "applications.review"], "review.save": ["applications.read", "applications.review"], "interview.schedule": ["applications.read", "applications.review"], "interview.cancel": ["applications.read", "applications.review"], "submission.review": ["submissions.read", "submissions.feedback"], "submission.reviewMany": ["submissions.read", "submissions.feedback"],
    // Team standups: the attendance service lets in only that team's mentor (and admins).
    "attendance.standup.get": [], "attendance.standup.preview": [], "attendance.standup.save": [], "attendance.standup.switch": [], "attendance.standup.session": [],
    "attendance.standup.schedule": [], "attendance.standup.free": [], "attendance.standup.join": [], "attendance.standup.cancelPlan": [],
    "message.list": [], "message.send": [], "email.progress": [],
    // The staff assistant decides who may use it, its lookups run with this role, and so does each change it prepares. Its settings stay admin-only (not listed).
    ...Object.fromEntries(["status", "open", "send", "cancel", "history", "forget", "feedback", "list", "delete", "approve", "reject"].map(name => [`staffAssistant.${name}`, []])),
    // Internship roles. Deleting a never-published role stays admin-only (not listed).
    "program.list": ["programs.view"], "program.get": ["programs.view"], "program.revisions": ["programs.view"], "program.previewToken": ["programs.view"],
    "program.create": ["programs.view", "programs.edit"], "program.saveDraft": ["programs.view", "programs.edit"], "program.discardDraft": ["programs.view", "programs.edit"], "program.restore": ["programs.view", "programs.edit"], "program.reorder": ["programs.view", "programs.edit"],
    "program.publish": ["programs.view", "programs.edit", "programs.publish"], "program.archive": ["programs.view", "programs.edit", "programs.publish"], "program.unarchive": ["programs.view", "programs.edit", "programs.publish"],
    // Opening a role to applicants, and its fee and stipend, take effect immediately, like publishing.
    "program.configure": ["programs.view", "programs.edit", "programs.publish"], "program.setTerms": ["programs.view", "programs.edit", "programs.publish"],
    // Each track's application window (opening time, deadline, extensions) and launching tracks together.
    "program.setWindow": ["programs.view", "programs.edit", "programs.publish"], "program.extendWindow": ["programs.view", "programs.edit", "programs.publish"], "program.launch": ["programs.view", "programs.edit", "programs.publish"],
    // The careers page's own text: drafted and published like a role.
    "program.careers.get": ["programs.view"], "program.careers.previewToken": ["programs.view"],
    "program.careers.saveDraft": ["programs.view", "programs.edit"], "program.careers.discardDraft": ["programs.view", "programs.edit"], "program.careers.restore": ["programs.view", "programs.edit"],
    "program.careers.publish": ["programs.view", "programs.edit", "programs.publish"],
    // Careers images (uploads go through HTTP and check media.manage there).
    "media.list": ["programs.view"], "media.update": ["programs.view", "media.manage"], "media.delete": ["programs.view", "media.manage"],
    // Public assignments: reviewers see and score hand-ins; setting up, sending, reminding and extending stay admin-only (not listed).
    "publicAssignment.submissions": ["applications.read"], "publicAssignment.forApplication": ["applications.read"],
    // AI scores of hand-ins: reading needs applications.read; re-scoring needs review rights. "Score all" (aiBackfill) is admin-only.
    "publicAssignment.aiReview": ["applications.read"], "publicAssignment.aiQueue": ["applications.read"], "publicAssignment.aiRerun": ["applications.read", "applications.review"],
    "publicAssignment.review": ["applications.read", "applications.review"], "publicAssignment.qualifyMany": ["applications.read", "applications.review"], "publicAssignment.reopen": ["applications.read", "applications.review"],
    // Intern portal activity. Changing how long it is kept (activity.settings.save) stays admin-only.
    // Work standards: staff who see interns see their standing and daily updates; acting on it needs warnings.manage.
    // Changing the policy (warnings.policy.save) stays admin-only.
    "warnings.policy.get": ["interns.read"], "warnings.overview": ["interns.read"], "warnings.history": ["interns.read"], "warnings.check": ["interns.read"], "worklog.list": ["interns.read"],
    "warnings.issue": ["interns.read", "warnings.manage"], "warnings.withdraw": ["interns.read", "warnings.manage"], "warnings.pause": ["interns.read", "warnings.manage"], "warnings.resume": ["interns.read", "warnings.manage"], "warnings.excuse": ["interns.read", "warnings.manage"],
    // Project library (AI agents' and staff's reusable projects) and assigning it to interns.
    // Agent keys, skill-list edits and recovering a stuck assignment (take over, finish without,
    // cancel) stay admin-only (not listed).
    "skill.list": ["projects.read"],
    "library.list": ["projects.read"], "library.get": ["projects.read"],
    "library.approve": ["projects.read", "projects.manage"], "library.reject": ["projects.read", "projects.manage"], "library.save": ["projects.read", "projects.manage"],
    "library.retire": ["projects.read", "projects.manage"], "library.restore": ["projects.read", "projects.manage"],
    "automation.get": ["projects.read"],
    "assignment.suggest": ["projects.read", "interns.read"], "assignment.list": ["projects.read"], "assignment.dismiss": ["projects.read", "projects.manage"],
    "assignment.approve": ["projects.read", "projects.manage", "tasks.read", "tasks.manage"], "assignment.retry": ["projects.read", "projects.manage", "tasks.read", "tasks.manage"],
    // On-demand project requests for one intern. Setting up programs, categories, triggers and
    // automatic requests (requestSetup.*) stays admin-only (not listed).
    "projectRequest.options": ["projects.read", "interns.read"], "projectRequest.get": ["projects.read", "interns.read"], "projectRequest.list": ["projects.read", "interns.read"],
    "projectRequest.create": ["projects.read", "projects.manage", "interns.read"], "projectRequest.cancel": ["projects.read", "projects.manage", "interns.read"], "projectRequest.retry": ["projects.read", "projects.manage", "interns.read"],
    "projectRequest.approveAndAssign": ["projects.read", "projects.manage", "tasks.read", "tasks.manage"],
    "activity.live": ["activity.read"], "activity.feed": ["activity.read"], "activity.history": ["activity.read"], "activity.timeline": ["activity.read"], "activity.export": ["activity.read"], "activity.settings.get": ["activity.read"],
  };
  if (method === "project.list") {
    if (!can(actor, "projects.read") && !can(actor, "projects.summary")) throw new DomainError("FORBIDDEN", "Your internship staff role does not allow this action.");
    return;
  }
  // Teams: staff who can see projects can see teams, and project managers can manage them,
  // so roles created before teams existed keep working.
  if (isTeamMethod(method)) {
    // Mentors are assigned by admins only, as for single interns.
    if (method === "team.setMentor") return requireAdmin(actor);
    const write = TEAM_WRITE_METHODS.has(method);
    if (!(can(actor, write ? "teams.manage" : "teams.read") || can(actor, write ? "projects.manage" : "projects.read"))) throw new DomainError("FORBIDDEN", "Your internship staff role does not allow this action.");
    return;
  }
  if (!Object.hasOwn(basic, method)) return requireAdmin(actor);
  requirePermission(actor, ...basic[method]!);
  if (method === "application.update" || method === "application.bulkUpdate") {
    const patch = params.patch || {};
    const status = typeof (params.status || patch.status) === "string" ? String(params.status || patch.status).trim() : "";
    const steps = Array.isArray(params.path) ? params.path.map((step: unknown) => typeof step === "string" ? step.trim() : "") : [];
    if ([status, ...steps].some(step => step && !["Applied", "Under Review", "Shortlisted"].includes(step))) throw new DomainError("FORBIDDEN", "Only an admin can make final application decisions.");
  }
  if ((method === "submission.review" || method === "submission.reviewMany") && params.decision !== "Changes requested") throw new DomainError("FORBIDDEN", "Only an admin can approve submitted work.");
}
