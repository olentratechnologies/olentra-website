import { scheduleLabel, scheduleParams } from "./schedule-split.mjs";

/**
 * The staff dashboard's hierarchy: Batch → Full-time / Part-time → role.
 * The batch is chosen once in the top bar and every intern page follows it; Full-time or
 * Part-time is chosen on the page; the role is a filter inside each list.
 */
export const ALL_BATCHES = "all";

/** Pages that follow the top-bar batch (the dashboard section after /intern/dashboard/; "" is the overview). */
export const BATCH_SCOPED_SECTIONS = new Set([
  "", "applications", "analytics", "offers", "public-assignments", "handbook", "attendance",
  "activity", "test-accounts", "interns", "quidlo", "slack", "projects", "teams", "certificates", "project-library",
]);

/** The dashboard section of a path: "/intern/dashboard/offers?x" → "offers", the overview → "". */
export function dashboardSection(pathname = "") {
  const [, area, workspace, section = ""] = String(pathname).split(/[?#]/)[0].replace(/\/+$/, "").split("/");
  return area === "intern" && workspace === "dashboard" ? section : null;
}

/** Whether the page at `pathname` follows the top-bar batch. */
export function isBatchScoped(pathname) {
  const section = dashboardSection(pathname);
  return section !== null && BATCH_SCOPED_SECTIONS.has(section);
}

/** A batch from the address bar or storage: a trimmed name, "all", or null when there is none. */
export function parseBatch(value) {
  if (typeof value !== "string") return null;
  const name = value.trim().slice(0, 120);
  if (!name) return null;
  return name.toLowerCase() === ALL_BATCHES ? ALL_BATCHES : name;
}

/**
 * The batch to show: the one asked for if it exists, else the current batch.
 * Before the list has loaded (`known` empty) the request is trusted, so a shared link keeps its batch.
 */
export function resolveBatch(requested, { current = "", known = [] } = {}) {
  const wanted = parseBatch(requested);
  if (wanted === ALL_BATCHES) return ALL_BATCHES;
  if (wanted && (!known.length || known.includes(wanted))) return wanted;
  return parseBatch(current) || ALL_BATCHES;
}

/** Query params for a list call: nothing for every batch, otherwise `{ batch }`. */
export function batchParams(batch) {
  const name = parseBatch(batch);
  return name && name !== ALL_BATCHES ? { batch: name } : {};
}

/** Both levels at once, for lists and bulk actions: `{ batch?, schedule? }`. */
export function scopeParams({ batch, schedule } = {}) {
  return { ...batchParams(batch), ...scheduleParams(schedule) };
}

/** "Batch 2", or "All batches". */
export function batchLabel(batch) {
  const name = parseBatch(batch);
  return !name || name === ALL_BATCHES ? "All batches" : name;
}

/** The scope in words, widest first: "Batch 2 · Full-time", "All batches · Part-time", "Batch 2". */
export function describeScope({ batch, schedule } = {}) {
  return [batchLabel(batch), scheduleLabel(schedule)].filter(Boolean).join(" · ");
}

/** One person's place in the hierarchy, for headers and rows: ["Batch 1", "Full-time", "Software Engineer"]. */
export function scopeTrail({ batch, schedule, role } = {}) {
  const name = parseBatch(batch);
  return [name && name !== ALL_BATCHES ? name : "", scheduleLabel(schedule), typeof role === "string" ? role.trim() : ""].filter(Boolean);
}

/** The address with `?batch=` set (left out for the current batch, which is the default). */
export function withBatchParam(href, batch, current = "") {
  const [path, query = ""] = String(href).split("?");
  const params = new URLSearchParams(query);
  const name = parseBatch(batch);
  if (name && name !== parseBatch(current)) params.set("batch", name); else params.delete("batch");
  const text = params.toString();
  return text ? `${path}?${text}` : path;
}
