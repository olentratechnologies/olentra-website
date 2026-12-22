/**
 * Plain-language names for what an intern does in the portal. Only the portal's own pages and an
 * allow-list of portal actions are ever named: message text, form contents and anything outside
 * the portal are never recorded.
 */
export type PortalPage = { path: string; label: string; projectId?: string };

const SECTIONS: Record<string, string> = {
  "": "Dashboard",
  application: "My Application",
  attendance: "Attendance",
  certificates: "Certificates & Documents",
  handbook: "Handbook",
  onboarding: "Onboarding",
  profile: "My Profile",
  projects: "My Projects",
  team: "My Team",
  submissions: "Submissions",
  github: "GitHub connection",
};

const PORTAL_PATH = /^\/intern\/portal(?:\/[A-Za-z0-9._~%-]{1,120}){0,3}$/;

/** A portal path without its query or fragment, or null when it isn't a portal page. */
export function normalizePortalPath(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 300) return null;
  const path = value.split(/[?#]/, 1)[0]!.replace(/\/+$/, "") || "/";
  if (path.length > 200 || !PORTAL_PATH.test(path) || path.split("/").some(segment => segment === "." || segment === "..")) return null;
  return path;
}

/** The page's name. A project is named only when it is one of the intern's own projects. */
export function portalPage(path: string, projects: Record<string, string> = {}): PortalPage {
  const [section = "", item] = path.slice("/intern/portal".length).split("/").filter(Boolean);
  if (section === "projects" && item) {
    let projectId = item;
    try { projectId = decodeURIComponent(item); } catch { /* keep the raw segment */ }
    const name = Object.hasOwn(projects, projectId) ? projects[projectId] : "";
    return { path, label: name ? `Project · ${name}` : "A project", projectId };
  }
  return { path, label: Object.hasOwn(SECTIONS, section) ? SECTIONS[section]! : "Portal" };
}

type ActionContext = { title: string; params: Record<string, unknown> };

/** Portal actions worth an entry in the activity log, and how each reads. */
export const ACTION_LABELS: Record<string, (context: ActionContext) => string> = {
  "task.start": ({ title }) => title ? `Started task “${title}”` : "Started a task",
  "submission.create": ({ title }) => title.startsWith("Submit project: ") ? `Submitted the project “${title.slice("Submit project: ".length)}”` : title ? `Submitted work for “${title}”` : "Submitted work",
  "onboarding.save": () => "Saved onboarding details",
  "onboarding.submit": () => "Submitted onboarding",
  "onboarding.document": () => "Uploaded an onboarding document",
  "offer.accept": () => "Accepted the internship offer",
  "offer.confirmPolicy": () => "Confirmed the internship policies",
  "offer.decline": () => "Declined the internship offer",
  "offer.revision.accept": () => "Accepted a schedule change",
  "offer.revision.decline": () => "Declined a schedule change",
  "application.withdraw": () => "Withdrew the application",
  "handbook.acknowledge": () => "Acknowledged the handbook",
  "checkin.submit": () => "Submitted a weekly check-in",
  "worklog.submit": () => "Posted a daily work update",
  "warnings.acknowledge": () => "Acknowledged a warning",
  "feedback.submit": () => "Submitted feedback",
  "story.submit": () => "Submitted a success story",
  "message.send": () => "Sent a message to the internship team",
  "profile.update": () => "Updated their profile",
  "resource.complete": ({ params }) => params.done === false ? "Marked a learning resource as not done" : "Completed a learning resource",
  "attendance.join": () => "Opened the stand-up meeting link",
  "account.changePassword": () => "Changed their password",
  "github.connect": () => "Connected their GitHub account",
  "github.disconnect": () => "Disconnected their GitHub account",
};

export const isLoggedAction = (method: string) => Object.hasOwn(ACTION_LABELS, method);

/** Event kinds, grouped the way the activity log filters them. */
export const KIND_GROUPS = {
  signin: ["signin"],
  sessions: ["online", "offline"],
  pages: ["page"],
  actions: ["action"],
  idle: ["idle", "active"],
} as const;
export type KindGroup = keyof typeof KIND_GROUPS;
export const DEFAULT_KIND_GROUPS: KindGroup[] = ["signin", "sessions", "pages", "actions"];
