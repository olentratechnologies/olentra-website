/**
 * The staff Offers page (/intern/dashboard/offers), worked out without React so it is tested with
 * plain Node (apps/web/scripts/intern-offers-model.test.mjs): the list's state and its address-bar
 * form, the `offer.list` parameters, filter chips, headline tiles, response deadlines, the letter and
 * export rows, and the delivery tallies the follow-up checklists show.
 */
import { scheduleLabel, scheduleParams } from "./schedule-split.mjs";
import { ALL_BATCHES, batchParams } from "./batch-scope.mjs";

export const OFFER_STATUSES = ["Open", "Accepted", "Declined", "Expired", "Withdrawn", "Superseded"];
/** The "Declined or expired" tile's filter. */
export const CLOSED = ["Declined", "Expired"];
export const OFFER_TYPES = { formal: "Formal offer", instant: "Instant offer", direct: "Direct enrolment" };
export const OFFER_SORTS = [
  { id: "newest", label: "Newest first" },
  { id: "oldest", label: "Oldest first" },
  { id: "name", label: "Name A–Z" },
  { id: "start", label: "Start date" },
];
export const PAGE_SIZES = [10, 25, 50, 100];
export const STATUS_HELP = {
  Open: "Waiting for the student to accept or decline.",
  Accepted: "The student accepted; onboarding comes next.",
  Declined: "The student declined the offer.",
  Expired: "The response deadline passed without a decision.",
  Withdrawn: "The offer was withdrawn.",
  Superseded: "Replaced by a newer version of this applicant’s offer.",
};

/**
 * The `offer.list` agreement filter: which agreements need the intern's consent again. The server
 * flags one row per applicant (`row.agreement`) and counts them in `counts.agreements`.
 */
export const AGREEMENT_FILTERS = { "confirmation-due": "Needs confirmation", "revision-pending": "New terms pending" };
export const AGREEMENT_HELP = {
  "confirmation-due": "Accepted, but the intern hasn’t confirmed these exact terms for this version in the portal. Onboarding can’t be approved until they do.",
  "revision-pending": "A schedule revision is waiting for the intern, and it carries different terms from the ones they accepted.",
};
export const POLICY_PROFILES = { standard: "Standard", extended: "Extended" };

const FIELDS = {
  status: { param: "status", fallback: "all", values: ["all", ...OFFER_STATUSES, "closed"] },
  type: { param: "type", fallback: "all", values: ["all", ...Object.keys(OFFER_TYPES)] },
  agreement: { param: "terms", fallback: "all", values: ["all", ...Object.keys(AGREEMENT_FILTERS)] },
  search: { param: "q", fallback: "" },
  sort: { param: "sort", fallback: "newest", values: OFFER_SORTS.map((sort) => sort.id) },
  current: { param: "current", fallback: false, type: "bool" },
  page: { param: "page", fallback: 1, type: "page" },
  size: { param: "size", fallback: 25, type: "number", values: PAGE_SIZES },
  offer: { param: "offer", fallback: "" },
};
export const DEFAULT_STATE = Object.freeze(Object.fromEntries(Object.entries(FIELDS).map(([key, field]) => [key, field.fallback])));

function parse(field, raw) {
  if (raw === null || raw === undefined) return field.fallback;
  const value = String(raw);
  if (field.type === "bool") return value === "1" || value === "true";
  if (field.type === "page") { const page = Math.trunc(Number(value)); return page >= 1 ? page : field.fallback; }
  if (field.type === "number") { const number = Number(value); return field.values.includes(number) ? number : field.fallback; }
  if (field.values) return field.values.includes(value) ? value : field.fallback;
  return value.slice(0, 120);
}

/** The list's state from the address bar, with unknown or bad values dropped. */
export function readListState(search = "") {
  const params = new URLSearchParams(search);
  return Object.fromEntries(Object.entries(FIELDS).map(([key, field]) => [key, parse(field, params.get(field.param))]));
}

/** The address-bar query for a state, keeping unrelated parameters (?schedule=…) and leaving defaults out. */
export function writeListState(state, current = "") {
  const params = new URLSearchParams(current);
  for (const [key, field] of Object.entries(FIELDS)) {
    const value = key === "search" ? String(state[key] ?? "").trim() : state[key];
    if (value === undefined || value === null || value === "" || value === field.fallback || (field.type === "bool" && !value)) params.delete(field.param);
    else params.set(field.param, field.type === "bool" ? "1" : String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

/** `offer.list` parameters (without paging), exactly as the page has always sent them. */
export function listParams(state, view, search = state.search, batch = null) {
  return {
    ...scheduleParams(view), ...batchParams(batch), search,
    ...(state.status === "all" ? {} : { status: state.status === "closed" ? CLOSED : state.status }),
    ...(state.type === "all" ? {} : { type: state.type }),
    ...(AGREEMENT_FILTERS[state.agreement] ? { agreement: state.agreement } : {}),
    sort: state.sort, currentOnly: Boolean(state.current),
  };
}

export const statusLabel = (status) => (status === "closed" ? "Declined or expired" : status === "Open" ? "Awaiting answer" : status);

/** One removable chip per filter in use: { key, label, patch } where `patch` clears it. */
export function filterChips(state) {
  const chips = [];
  if (state.search?.trim()) chips.push({ key: "search", label: `“${state.search.trim()}”`, patch: { search: "" } });
  if (state.status !== "all") chips.push({ key: "status", label: statusLabel(state.status), patch: { status: "all" } });
  if (state.type !== "all") chips.push({ key: "type", label: OFFER_TYPES[state.type], patch: { type: "all" } });
  if (AGREEMENT_FILTERS[state.agreement]) chips.push({ key: "agreement", label: AGREEMENT_FILTERS[state.agreement], patch: { agreement: "all" } });
  if (state.current) chips.push({ key: "current", label: "Current versions only", patch: { current: false } });
  return chips;
}

/** Every filter back to its default (sorting and page size stay). */
export const clearedFilters = () => ({ status: "all", type: "all", agreement: "all", search: "", current: false, page: 1 });

/** Agreement-filter choices with their counts (which leave the agreement filter itself out). */
export function agreementItems(counts) {
  const agreements = counts?.agreements || {};
  return [{ value: "all", label: "All terms" }, ...Object.entries(AGREEMENT_FILTERS).map(([value, label]) => ({ value, label, count: counts ? agreements[value] || 0 : undefined }))];
}

/**
 * The "Needs confirmation" tile, from the unfiltered totals' `counts.agreements`. It filters on
 * `agreement` rather than status; its footnote counts revisions waiting with new terms.
 */
export function termsTile(agreements = {}) {
  const due = agreements["confirmation-due"] || 0, revisions = agreements["revision-pending"] || 0;
  return {
    id: "confirmation-due", agreement: "confirmation-due", label: "Needs confirmation", value: due, tone: due ? "warning" : "green",
    footnote: revisions ? `${revisions} ${revisions === 1 ? "revision" : "revisions"} with new terms` : due ? "accepted, terms not confirmed" : "all accepted terms confirmed",
  };
}

/**
 * The candidate's receipt when it covers this row's own policy and version, else null. A receipt
 * for an earlier version or another edition doesn't count (as on the server).
 */
export function termsReceipt(row) {
  const receipt = row?.policyAcceptance;
  if (!row?.policy || !receipt) return null;
  return receipt.digest === row.policy.digest && receipt.version === (row.currentVersion ?? row.version) ? receipt : null;
}

/** "Extended · v1.0", "Standard · v1.0", or "Legacy" for an offer from before versioned terms. */
export function termsLabel(row) {
  const policy = row?.policy;
  if (!policy) return "Legacy";
  const profile = POLICY_PROFILES[policy.profile] || policy.profile || "Terms";
  return policy.version ? `${profile} · v${policy.version}` : profile;
}

/**
 * The terms column and the panel's version list: { label, state, stateLabel, tone, at? }. `state` is
 * "legacy", "confirmed" (`at`: when), "due" (the server's confirmation-due row), "new-terms" (an open
 * revision with different terms) or "unconfirmed" (a version the intern never confirmed: not
 * accepted, replaced, or agreed in person and since revised).
 */
export function termsInfo(row) {
  const label = termsLabel(row);
  if (!row?.policy) return { label, state: "legacy", stateLabel: "No versioned terms", tone: "neutral" };
  const receipt = termsReceipt(row);
  if (receipt) return { label, state: "confirmed", stateLabel: "Confirmed", tone: "green", at: receipt.acceptedAt || null };
  if (row.agreement === "confirmation-due") return { label, state: "due", stateLabel: "Confirmation due", tone: "warning" };
  if (row.agreement === "revision-pending") return { label, state: "new-terms", stateLabel: "New terms pending", tone: "warning" };
  return { label, state: "unconfirmed", stateLabel: "Not confirmed", tone: "neutral" };
}

/** Status tabs with their counts (counts leave the status filter out, so each tab keeps its own). */
export function statusTabs(counts) {
  const statuses = counts?.statuses || {};
  return [{ value: "all", label: "All", count: counts ? counts.all || 0 : undefined }, ...OFFER_STATUSES.map((status) => ({ value: status, label: status, count: counts ? statuses[status] || 0 : undefined }))];
}

/** Offer-type choices with their counts. */
export function typeItems(counts) {
  const types = counts?.types || {};
  const total = Object.values(types).reduce((sum, value) => sum + (Number(value) || 0), 0);
  return [{ value: "all", label: "All types", count: counts ? total : undefined }, ...Object.entries(OFFER_TYPES).map(([value, label]) => ({ value, label: label.replace(" offer", ""), count: counts ? types[value] || 0 : undefined }))];
}

/**
 * Accepted as a share of every offer that reached an outcome (accepted, declined or expired), or
 * null before any did. Withdrawn and replaced versions aren't the student's answer, so they're left out.
 */
export function acceptanceRate(statuses = {}) {
  const accepted = statuses.Accepted || 0;
  const answered = accepted + (statuses.Declined || 0) + (statuses.Expired || 0);
  return answered ? Math.round((accepted / answered) * 100) : null;
}

/** Headline tiles from the unfiltered totals. Filter tiles carry `filter`; the rate tile doesn't. */
export function offerTiles(statuses = {}, all = 0) {
  const share = (value) => (all ? `${Math.round((value / all) * 100)}% of all offers` : null);
  const closed = (statuses.Declined || 0) + (statuses.Expired || 0);
  const rate = acceptanceRate(statuses);
  return [
    { id: "all", filter: "all", label: "Offers generated", value: all, tone: "blue", footnote: statuses.Superseded ? `incl. ${statuses.Superseded} replaced ${statuses.Superseded === 1 ? "version" : "versions"}` : "every version" },
    { id: "Open", filter: "Open", label: "Awaiting answer", value: statuses.Open || 0, tone: "purple", footnote: share(statuses.Open || 0) },
    { id: "Accepted", filter: "Accepted", label: "Accepted", value: statuses.Accepted || 0, tone: "green", footnote: share(statuses.Accepted || 0) },
    { id: "closed", filter: "closed", label: "Declined/expired", value: closed, tone: "warning", footnote: closed ? `${statuses.Declined || 0} declined · ${statuses.Expired || 0} expired` : null },
    { id: "rate", label: "Acceptance rate", value: rate ?? 0, percent: true, empty: rate === null, tone: "teal", footnote: rate === null ? "No answers yet" : "of answered or expired offers" },
  ];
}

const HOUR = 3_600_000;
/**
 * The respond-by column: for a waiting offer the deadline and how long is left ("5 h left", with a
 * warning tone under 3 days and danger under 1); otherwise when it closed.
 * Returns { at, label, tone, stale? } (at: the ISO time to show, label: the short text).
 *
 * `loadedAt` is when the list was fetched. The server calls an offer Open only while its deadline is
 * ahead, but each row's date comes from the offer's version, which an extension doesn't update. So
 * an Open row whose date had already passed when it loaded was extended: its date is out of date and
 * isn't shown. One that passes while the page is open has really just closed.
 */
export function deadlineInfo(row, now = Date.now(), loadedAt = now) {
  if (row.status === "Open") {
    const deadline = Date.parse(row.expiresOn || "");
    if (!Number.isFinite(deadline)) return { at: null, label: "No deadline", tone: "neutral" };
    if (deadline <= loadedAt) return { at: null, label: "Deadline extended", tone: "neutral", stale: true };
    const left = deadline - now;
    if (left <= 0) return { at: row.expiresOn, label: "Deadline passed", tone: "danger" };
    const hours = left / HOUR;
    const label = hours < 1 ? "Less than 1 h left" : hours < 48 ? `${Math.floor(hours)} h left` : `${Math.floor(hours / 24)} days left`;
    return { at: row.expiresOn, label, tone: hours <= 24 ? "danger" : hours <= 72 ? "warning" : "neutral" };
  }
  if (row.status === "Expired") return { at: row.expiresOn, label: "Expired unanswered", tone: "warning" };
  if (row.status === "Superseded") return { at: row.decidedOn || null, label: "Replaced", tone: "neutral" };
  return { at: row.decidedOn || null, label: row.status, tone: row.status === "Accepted" ? "green" : "neutral" };
}

/** "₹5,000/mo" or "Unpaid". */
export const money = (amount, period) => (amount ? `₹${Number(amount).toLocaleString("en-IN")}/${period === "month" ? "mo" : period}` : "Unpaid");

/** Offer-letter details for one generated offer, in the shape the PDF builder expects. */
export function letterDetails(row) {
  return {
    name: row.name, email: row.email, college: row.college, program: row.program,
    startOn: row.startOn, endOn: row.endOn, stipend: row.stipend, stipendPeriod: row.stipendPeriod,
    applicationId: row.applicationId, durationLabel: row.durationLabel, offerVersion: row.version,
    issueDate: row.issueDate || row.sentOn,
    payType: row.payType, policy: row.policy, policyAcceptance: row.policyAcceptance,
  };
}

/** "2026-12-18 04:30:00" (UTC), or "" when missing or unreadable. */
const utcStamp = (iso) => {
  const time = Date.parse(iso || "");
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 19).replace("T", " ") : "";
};
const CONFIRMATION_METHODS = { portal: "Intern portal (typed name)" };

export const EXPORT_COLUMNS = [
  "Applicant", "Email", "Application ID", "Schedule", "Type", "Version", "Current", "Status", "Start", "End", "Duration", "Compensation", "Sent", "Respond by", "Decided",
  "Policy profile", "Policy version", "Policy digest", "Terms confirmed (UTC)", "Confirmation method",
];
/** One CSV row. The terms columns are blank for legacy offers; the confirmation ones only count a receipt for this row's own terms. */
export function exportRow(row) {
  const receipt = termsReceipt(row);
  return [
    row.name, row.email, row.applicationId, scheduleLabel(row.scheduleId), OFFER_TYPES[row.type], row.version, row.current ? "Yes" : "No", row.status, row.startOn || "", row.endOn || "", row.durationLabel || "", row.payType === "commission" ? "Commission" : row.stipend || 0, row.sentOn || "", row.expiresOn || "", row.decidedOn || "",
    row.policy ? POLICY_PROFILES[row.policy.profile] || row.policy.profile || "" : "Legacy", row.policy?.version || "", row.policy?.digest || "",
    receipt ? utcStamp(receipt.acceptedAt) : "", receipt ? CONFIRMATION_METHODS[receipt.method] || receipt.method || "" : "",
  ];
}

/** "OL-123:v2" → { applicationId: "OL-123", version: 2 }; null for anything that isn't an offer ID. */
export function parseOfferId(id) {
  const match = /^([^\s:]{1,100}):v(\d{1,4})$/.exec(String(id ?? ""));
  return match ? { applicationId: match[1], version: Number(match[2]) } : null;
}

/** `offer.list` parameters that find one applicant's offers, inside the chosen batch and schedule only. */
export const lookupParams = (applicationId, view, batch = null) => ({ ...scheduleParams(view), ...batchParams(batch), search: applicationId, pageSize: 100, sort: "newest" });

/**
 * One offer and every version sent to that applicant, from a lookup's rows. The search also
 * matches other applicants' names and IDs, so only exact application IDs count.
 */
export function resolveOffer(items, id) {
  const parsed = parseOfferId(id);
  if (!parsed || !Array.isArray(items)) return { row: null, versions: [] };
  const versions = items.filter((row) => row.applicationId === parsed.applicationId).sort((a, b) => b.version - a.version);
  return { row: versions.find((row) => row.id === id) || null, versions };
}

/**
 * Why a linked offer wasn't opened. `elsewhere` is the same offer found outside this schedule (or
 * null). Returns { message, open? } where `open` is { view, label } for a button to its own view.
 */
export function outsideNotice(view, elsewhere, { testMode = false, batch = ALL_BATCHES } = {}) {
  const here = view === "all" ? "these offers" : `${scheduleLabel(view).toLowerCase()} offers`;
  // Another batch: the top-bar picker switches it (the address keeps the offer open there).
  if (elsewhere?.batch && batch && batch !== ALL_BATCHES && elsewhere.batch !== batch) {
    return { message: `${elsewhere.name || "This applicant"}’s offer is in ${elsewhere.batch}, so it wasn’t opened in ${batch}.`, batch: { name: elsewhere.batch, label: `Open it in ${elsewhere.batch}` } };
  }
  if (elsewhere && view !== "all") {
    const there = scheduleLabel(elsewhere.scheduleId);
    const target = there ? elsewhere.scheduleId : "all";
    return {
      message: `${elsewhere.name || "This applicant"}’s offer is ${there ? there.toLowerCase() : "in another schedule"}, so it wasn’t opened in ${here}.`,
      open: { view: target, label: `Open it in ${there || "All"} offers` },
    };
  }
  return { message: `The linked offer wasn’t found in ${here}. It may have been deleted, or belong to ${testMode ? "real records rather than Test mode" : "Test mode"}.` };
}

/**
 * Which list result to show: the current query's; else, while it loads, the last one from the same
 * account, Test mode and schedule, marked stale so its actions stay off. Never another scope's.
 */
export function pickListing(current, last, scope) {
  if (current) return { data: current, stale: false };
  if (last && last.scope === scope) return { data: last.data, stale: true };
  return { data: null, stale: false };
}

/** How the latest emails went: { counts: { failed: 2, sent: 5, … }, inFlight } for a checklist's items. */
export function deliveryTally(items = []) {
  const counts = {};
  for (const item of items) if (item?.delivery?.status) counts[item.delivery.status] = (counts[item.delivery.status] || 0) + 1;
  return { counts, inFlight: Boolean(counts.queued || counts.retrying) };
}

/** A checklist's rows matching a search over name and email (and any `extra` fields). */
export function searchItems(items, term, extra = []) {
  const query = String(term || "").trim().toLowerCase();
  if (!query) return items;
  return items.filter((item) => [item.name, item.email, ...extra.map((key) => item[key])].join(" ").toLowerCase().includes(query));
}
