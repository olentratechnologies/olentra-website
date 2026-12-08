/**
 * Which Overview widgets exist, who can see each one, and how a staff member's saved layout
 * (order, hidden widgets, density) is merged and packed into rows. Pure functions, no React.
 */

/** `size`: "wide" takes two thirds of a row, "narrow" one third (or half next to another narrow). */
export const WIDGETS = [
  { id: "attention", title: "Needs your attention", size: "wide", description: "What's waiting on the team, ranked by urgency.", available: () => true },
  { id: "agenda", title: "Today & upcoming", size: "narrow", description: "Interviews, deadlines, starts and finishes this week.", available: ({ can, isAdmin }) => isAdmin || can("applications.read") || can("interns.read") || can("tasks.read") },
  { id: "trend", title: "Applications trend", size: "wide", description: "Monthly applications, by role.", available: ({ data }) => Boolean(data.analytics) },
  { id: "pipeline", title: "Pipeline", size: "narrow", description: "Where every application stands right now.", available: ({ data }) => Boolean(data.analytics) },
  { id: "recent", title: "Recent applications", size: "wide", description: "The newest applicants, with live arrivals.", available: ({ can }) => can("applications.read") },
  { id: "activity", title: "Activity", size: "narrow", description: "Decisions and changes across the program.", available: ({ isAdmin }) => isAdmin },
  { id: "roles", title: "Role performance", size: "wide", description: "Applications and windows for each internship role.", available: ({ data }) => Boolean(data.analytics) },
  { id: "skills", title: "Top skills", size: "narrow", description: "The skills applicants mention most.", available: ({ data }) => Boolean(data.analytics) },
  { id: "interns", title: "Interns & projects", size: "wide", description: "Who's active, who's finishing and how projects are going.", available: ({ can }) => can("interns.read") || can("projects.read") || can("projects.summary") },
  { id: "quick", title: "Quick actions", size: "narrow", description: "Shortcuts to common tasks.", available: () => true },
];
export const DEFAULT_LAYOUT = Object.freeze({ order: WIDGETS.map((widget) => widget.id), hidden: [], density: "comfortable" });

/** A saved layout, cleaned: unknown ids dropped, new widgets slotted in where they belong by default. */
export function mergeLayout(saved) {
  const known = new Set(WIDGETS.map((widget) => widget.id));
  const order = Array.isArray(saved?.order) ? saved.order.filter((id) => known.has(id)) : [];
  for (const [index, id] of DEFAULT_LAYOUT.order.entries()) {
    if (order.includes(id)) continue;
    // Put a widget the saved layout never had right after the widget that precedes it by default.
    const before = DEFAULT_LAYOUT.order.slice(0, index).reverse().find((candidate) => order.includes(candidate));
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, id);
  }
  const hidden = Array.isArray(saved?.hidden) ? [...new Set(saved.hidden.filter((id) => known.has(id)))] : [];
  return { order: [...new Set(order)], hidden, density: saved?.density === "compact" ? "compact" : "comfortable" };
}

/** Move a widget one place up (-1) or down (+1) in the order. */
export function moveWidget(layout, id, step) {
  const order = [...layout.order];
  const from = order.indexOf(id), to = from + step;
  if (from < 0 || to < 0 || to >= order.length) return layout;
  [order[from], order[to]] = [order[to], order[from]];
  return { ...layout, order };
}

/**
 * Packs the visible widgets into rows of at most one wide + one narrow, or two narrow widgets, in
 * order. Each row: { pattern: "wn" | "nw" | "nn" | "w" | "n", ids }.
 */
export function packRows(ids) {
  const size = (id) => WIDGETS.find((widget) => widget.id === id)?.size || "wide";
  const rows = [];
  for (let index = 0; index < ids.length; index += 1) {
    const first = ids[index], second = ids[index + 1];
    const a = size(first)[0], b = second ? size(second)[0] : null;
    if (b && !(a === "w" && b === "w")) { rows.push({ pattern: `${a}${b}`, ids: [first, second] }); index += 1; }
    else rows.push({ pattern: a, ids: [first] });
  }
  return rows;
}

/** The widgets this staff member can see, in their order, minus the ones they hid. */
export function visibleWidgets(layout, context) {
  return layout.order.filter((id) => !layout.hidden.includes(id) && WIDGETS.find((widget) => widget.id === id)?.available(context));
}
