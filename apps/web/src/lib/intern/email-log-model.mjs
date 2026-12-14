/**
 * The admins' Email log page: its filters (kept in the address bar), the server query they
 * make, the filter chips and the CSV export. Dates are calendar days in India time.
 */
export const STATUSES = ["all", "sent", "failed"];
export const STATUS_LABELS = { all: "All", sent: "Sent", failed: "Failed" };
export const STATUS_TONES = { sent: "green", failed: "danger" };
export const PAGE_SIZES = [25, 50, 100];
export const DEFAULT_STATE = Object.freeze({ status: "all", kind: "", q: "", from: "", to: "", page: 1, size: 50 });

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (value) => DAY.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00+05:30`));

/** The page's filters from the address bar; anything unknown falls back to the default. */
export function readState(search = "") {
  const params = new URLSearchParams(search);
  const status = params.get("status");
  const size = Number(params.get("size"));
  const page = Math.trunc(Number(params.get("page")));
  return {
    status: STATUSES.includes(status) ? status : DEFAULT_STATE.status,
    kind: (params.get("kind") || "").slice(0, 80),
    q: (params.get("q") || "").slice(0, 120),
    from: validDay(params.get("from") || "") ? params.get("from") : "",
    to: validDay(params.get("to") || "") ? params.get("to") : "",
    page: page > 0 ? page : 1,
    size: PAGE_SIZES.includes(size) ? size : DEFAULT_STATE.size,
  };
}

/** The address-bar query for these filters ("" when everything is the default). */
export function writeState(state) {
  const params = new URLSearchParams();
  for (const key of ["status", "kind", "q", "from", "to", "page", "size"]) {
    const value = state[key];
    if (value !== undefined && value !== "" && String(value) !== String(DEFAULT_STATE[key])) params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

/** The start of a calendar day in India time, as an ISO time; `nextDay` gives the day after. */
export function istDayStart(day, nextDay = false) {
  if (!validDay(day)) return "";
  const at = new Date(`${day}T00:00:00+05:30`);
  if (nextDay) at.setUTCDate(at.getUTCDate() + 1);
  return at.toISOString();
}

/** What the server is asked for. The "to" day is included: the range ends where the next day starts. */
export function queryParams(state, term = state.q) {
  return {
    ...(state.status !== "all" ? { status: state.status } : {}),
    ...(state.kind ? { kind: state.kind } : {}),
    ...(term.trim() ? { q: term.trim() } : {}),
    ...(state.from ? { from: istDayStart(state.from) } : {}),
    ...(state.to ? { to: istDayStart(state.to, true) } : {}),
    page: state.page,
    pageSize: state.size,
  };
}

/** Chips for the filters in use, each with the change that removes it. */
export function filterChips(state) {
  const chips = [];
  if (state.status !== "all") chips.push({ key: "status", label: `Status: ${STATUS_LABELS[state.status]}`, patch: { status: "all" } });
  if (state.kind) chips.push({ key: "kind", label: `Type: ${state.kind}`, patch: { kind: "" } });
  if (state.q.trim()) chips.push({ key: "q", label: `Search: ${state.q.trim()}`, patch: { q: "" } });
  if (state.from || state.to) chips.push({ key: "dates", label: `Dates: ${state.from || "…"} to ${state.to || "…"}`, patch: { from: "", to: "" } });
  return chips;
}
export const clearedFilters = () => ({ status: "all", kind: "", q: "", from: "", to: "" });

/** A date range that ends before it starts can't match anything. */
export const badRange = (state) => Boolean(state.from && state.to && state.from > state.to);

const IST = { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false };

/** The CSV of these log rows: when (India time), type, email, recipient, applicant, status and error. */
export function exportTable(items = []) {
  const headers = ["Sent at (IST)", "Type", "Email", "Recipient", "Applicant", "Application ID", "Status", "Error"];
  const rows = items.map((item) => [
    item.at ? new Date(item.at).toLocaleString("en-GB", IST) : "",
    item.kind || "", item.label || "", item.to || "", item.applicantName || "", item.applicationId || "",
    STATUS_LABELS[item.status] || item.status || "", item.error || "",
  ]);
  return { headers, rows };
}
