/**
 * The staff dashboard's side menu, grouped. Grouping is presentation only: which pages a staff
 * member sees is still decided by staffAccess.canOpenInternSection before this runs, and a page
 * that isn't listed here (a new one, say) still shows, under "More".
 */
export const NAV_GROUPS = [
  { id: "overview", label: "Overview", items: ["dashboard", "analytics", "activity"] },
  { id: "hiring", label: "Hiring", items: ["applications", "public-assignments", "offers", "roles"] },
  { id: "interns", label: "Interns", items: ["interns", "attendance", "certificates", "handbook"] },
  { id: "work", label: "Work", items: ["projects", "teams", "project-library"] },
  { id: "communication", label: "Communication", items: ["custom-email", "email-log", "slack"] },
  { id: "admin", label: "Admin", items: ["quidlo", "test-accounts", "settings", "staff"] },
];

/** Groups the pages a staff member can open; empty groups are left out, order inside a group is fixed. */
export function groupNavigation(items = []) {
  const byId = new Map(items.filter(Boolean).map((item) => [item.id, item]));
  const placed = new Set();
  const groups = [];
  for (const group of NAV_GROUPS) {
    const found = group.items.map((id) => byId.get(id)).filter(Boolean);
    found.forEach((item) => placed.add(item.id));
    if (found.length) groups.push({ id: group.id, label: group.label, items: found });
  }
  const rest = items.filter((item) => item && !placed.has(item.id));
  if (rest.length) groups.push({ id: "more", label: "More", items: rest });
  return groups;
}
