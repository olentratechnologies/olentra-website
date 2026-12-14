/** Where an applications metric card leads: the Applications page, filtered to that status. */
export function applicationsHref(metricId) {
  const status = { shortlisted: "Shortlisted", selected: "Selected", joined: "Joined" }[metricId];
  if (metricId !== "applications" && !status) return null;
  return status ? `/intern/dashboard/applications?status=${encodeURIComponent(status)}` : "/intern/dashboard/applications";
}
export function hasStaffPermission(account, permission) {
  return account?.role === "company" && (account.staffRole === "admin" || (Array.isArray(account.permissions) && account.permissions.includes(permission)));
}
/** Teams: project permissions also cover teams, so older roles keep working. */
export function canManageTeams(account) {
  return hasStaffPermission(account, "teams.manage") || hasStaffPermission(account, "projects.manage");
}
export function canOpenInternSection(account, section) {
  const can = permission => hasStaffPermission(account, permission);
  switch (section) {
    case "dashboard": case "analytics": return can("overview.read");
    case "applications": return can("applications.read");
    // Public assignments: reviewers see and score hand-ins; setting them up stays with admins.
    case "public-assignments": return can("applications.read");
    case "interns": return can("interns.read");
    case "projects": return can("projects.read") || can("projects.summary");
    case "teams": return can("teams.read") || can("projects.read");
    // Project library: staff who see projects see it; assigning needs projects.manage + tasks.manage.
    case "project-library": return can("projects.read");
    case "certificates": return can("certificates.read");
    case "roles": return can("programs.view");
    case "activity": return can("activity.read");
    case "settings": case "staff": case "custom-email": case "email-log": case "offers": case "handbook": case "attendance": case "test-accounts": case "quidlo": case "slack": return account?.staffRole === "admin";
    default: return false;
  }
}

export function internDashboardHref(section) {
  return !section || section === "dashboard" ? "/intern/dashboard" : `/intern/dashboard/${section}`;
}

/** First sidebar page this staff account can open (login and forbidden URLs land here). */
export function firstOpenInternSection(account, navigation = []) {
  return navigation.find((item) => canOpenInternSection(account, item.id))?.id || null;
}
