import { DomainError } from "../../shared/errors";
import { batchOf, batchParam } from "../programs/batches";
import { needsPolicyConfirmation, type OfferPolicy, type PolicyAcceptance } from "./offer-agreement";

/**
 * Every offer the program has generated, one row per offer version, for the
 * admin "Offers" page: formal offers, instant offers and direct enrolments,
 * including schedule revisions.
 */
export type OfferType = "formal" | "instant" | "direct";
export type OfferStatus = "Open" | "Accepted" | "Declined" | "Expired" | "Withdrawn" | "Superseded";
export const OFFER_STATUSES: OfferStatus[] = ["Open", "Accepted", "Declined", "Expired", "Withdrawn", "Superseded"];
export const OFFER_TYPES: OfferType[] = ["formal", "instant", "direct"];
/**
 * Agreements that need the intern's consent again:
 * - `confirmation-due`: the accepted version in effect carries a policy, and the offer has no
 *   receipt for that policy and version (the rule that blocks onboarding).
 * - `revision-pending`: an open schedule revision of an accepted offer carries a different
 *   policy than the one accepted, so accepting it means agreeing to new terms.
 */
export type OfferAgreement = "confirmation-due" | "revision-pending";
export const OFFER_AGREEMENTS: OfferAgreement[] = ["confirmation-due", "revision-pending"];

export type OfferRow = {
  id: string;
  applicationId: string;
  version: number;
  current: boolean;
  type: OfferType;
  status: OfferStatus;
  name: string;
  email: string;
  college: string;
  program: string;
  /** The applicant's schedule: "full_time", "part_time" or "" when unknown. */
  scheduleId: string;
  /** The person's batch (the intern's own once they joined), or "" when unknown. */
  batch: string;
  startOn: string | null;
  endOn: string | null;
  durationLabel: string;
  workMode: string;
  schedule: string;
  stipend: number;
  stipendPeriod: string;
  payType?: "stipend" | "commission";
  policy?: OfferPolicy;
  policyAcceptance?: PolicyAcceptance;
  /** Set on the one row of an applicant's offer that needs renewed consent; see OFFER_AGREEMENTS. */
  agreement?: OfferAgreement;
  sentOn: string | null;
  issueDate: string | null;
  expiresOn: string | null;
  decidedOn: string | null;
  createdBy: string | null;
};

const text = (value: unknown) => (typeof value === "string" ? value : "");
const offerType = (row: any): OfferType => (row?.route === "direct" || row?.direct === true ? "direct" : row?.route === "instant" ? "instant" : "formal");

/** "Sent" past its deadline is Expired; "Sent" otherwise is Open. */
function liveStatus(status: unknown, expiresOn: unknown, now: number): OfferStatus {
  if (status === "Sent") return typeof expiresOn === "string" && Date.parse(expiresOn) <= now ? "Expired" : "Open";
  if (status === "Accepted" || status === "Declined" || status === "Withdrawn" || status === "Superseded") return status;
  return "Open";
}

/**
 * Builds one row per generated offer. A version's own decision wins; the
 * current version follows the applicant's offer status; an older version
 * that was never decided was replaced, so it is Superseded.
 */
export function offerRows(offers: any[], versions: any[], applications: Map<string, any>, now = Date.now()): OfferRow[] {
  const byApplication = new Map(offers.map((offer) => [String(offer.applicationId), offer]));
  const seen = new Set<string>();
  const rows: OfferRow[] = [];
  const build = (source: any, applicationId: string, version: number, status: OfferStatus, current: boolean): OfferRow => {
    const app = applications.get(applicationId) || {};
    return {
      id: `${applicationId}:v${version}`,
      applicationId,
      version,
      current,
      type: offerType(source),
      status,
      name: text(source.name) || text(app.name),
      email: text(source.email) || text(app.email),
      college: text(source.college) || text(app.college),
      program: text(source.program) || text(app.program),
      scheduleId: text(app.schedule),
      batch: text(app.batch),
      startOn: text(source.startOn) || null,
      endOn: text(source.endOn) || null,
      durationLabel: text(source.durationLabel),
      workMode: text(source.workMode) || "remote",
      schedule: text(source.schedule),
      stipend: typeof source.stipend === "number" ? source.stipend : 0,
      stipendPeriod: text(source.stipendPeriod) || "month",
      ...(source.payType ? { payType: source.payType } : {}),
      ...(source.policy ? { policy: source.policy } : {}),
      ...(source.policyAcceptance ? { policyAcceptance: source.policyAcceptance } : {}),
      sentOn: text(source.sentOn) || text(source.issueDate) || null,
      issueDate: text(source.issueDate) || text(source.sentOn) || null,
      expiresOn: text(source.expiresOn) || null,
      decidedOn: text(source.decidedOn) || null,
      createdBy: text(source.createdBy) || null,
    };
  };
  for (const version of versions) {
    const applicationId = String(version.applicationId || ""), number = Number(version.version || 1);
    if (!applicationId) continue;
    seen.add(`${applicationId}:${number}`);
    const offer = byApplication.get(applicationId);
    const pending = Number(offer?.pendingRevision?.version || 0);
    const currentVersion = Number(offer?.currentVersion || 1);
    let status: OfferStatus, current = false;
    if (["Accepted", "Declined", "Withdrawn", "Superseded"].includes(version.decision)) {
      status = version.decision;
      current = number === currentVersion && !pending;
    } else if (pending && number === pending) {
      // A proposed schedule revision waiting for the intern.
      status = liveStatus("Sent", offer.pendingRevision.expiresOn ?? version.expiresOn, now);
      current = true;
    } else if (offer && number === currentVersion) {
      status = liveStatus(offer.status, offer.expiresOn ?? version.expiresOn, now);
      current = true;
    } else {
      status = "Superseded";
    }
    const row = build({ ...version, ...(current && offer && !version.decision ? { decidedOn: offer.decidedOn } : {}) }, applicationId, number, status, current);
    const agreement = agreementOf(offer, number, status);
    if (agreement) row.agreement = agreement;
    rows.push(row);
  }
  // Offers from before versions were recorded have only their offers document.
  for (const offer of offers) {
    const applicationId = String(offer.applicationId || ""), number = Number(offer.currentVersion || 1);
    if (!applicationId || seen.has(`${applicationId}:${number}`)) continue;
    const status = liveStatus(offer.status, offer.expiresOn, now);
    const row = build(offer, applicationId, number, status, true);
    const agreement = agreementOf(offer, number, status);
    if (agreement) row.agreement = agreement;
    rows.push(row);
  }
  return rows;
}

const digestOf = (holder: any) => (typeof holder?.policy?.digest === "string" ? holder.policy.digest : null);

/**
 * Which row of an accepted offer, if any, needs renewed consent: the accepted version in effect
 * (`confirmation-due`, judged on the offers document exactly as onboarding is), or the open
 * revision whose policy differs from the accepted one (`revision-pending`).
 */
function agreementOf(offer: any, version: number, status: OfferStatus): OfferAgreement | null {
  if (offer?.status !== "Accepted") return null;
  if (status === "Accepted" && version === Number(offer.currentVersion || 1) && needsPolicyConfirmation(offer)) return "confirmation-due";
  const pending = offer.pendingRevision;
  if (status === "Open" && pending && version === Number(pending.version || 0) && digestOf(pending) !== digestOf(offer)) return "revision-pending";
  return null;
}

const SORTS: Record<string, (a: OfferRow, b: OfferRow) => number> = {
  newest: (a, b) => String(b.sentOn || "").localeCompare(String(a.sentOn || "")) || b.version - a.version,
  oldest: (a, b) => String(a.sentOn || "").localeCompare(String(b.sentOn || "")) || a.version - b.version,
  name: (a, b) => a.name.localeCompare(b.name) || b.version - a.version,
  start: (a, b) => String(a.startOn || "").localeCompare(String(b.startOn || "")) || a.name.localeCompare(b.name),
};

/** Filters, counts, sorts and pages offer rows. Counts ignore the status/type/agreement being filtered on. */
export function pageOfferRows(rows: OfferRow[], params: Record<string, any>) {
  const query = (typeof params.search === "string" ? params.search : "").trim().toLowerCase().slice(0, 120);
  const terms = query.split(/\s+/).filter(Boolean);
  // One status, or several (the dashboard's "Declined or expired" card); unknown values are ignored.
  const wanted = (Array.isArray(params.status) ? params.status : [params.status]).filter((value: unknown): value is OfferStatus => OFFER_STATUSES.includes(value as OfferStatus));
  const status = wanted.length ? new Set<OfferStatus>(wanted) : null;
  const type = OFFER_TYPES.includes(params.type) ? params.type as OfferType : null;
  const agreement = OFFER_AGREEMENTS.includes(params.agreement) ? params.agreement as OfferAgreement : null;
  const currentOnly = params.currentOnly === true || params.currentOnly === "true";
  const schedule = params.schedule === "full_time" || params.schedule === "part_time" ? params.schedule : null;
  // A page scoped to one batch never sees or counts another batch's offers.
  const batch = batchParam(params.batch);
  if (batch) rows = rows.filter((row) => row.batch === batch);
  const schedules: Record<string, number> = {};
  for (const row of rows) if (row.scheduleId && (!currentOnly || row.current)) schedules[row.scheduleId] = (schedules[row.scheduleId] || 0) + 1;
  const matching = rows.filter((row) => {
    if (currentOnly && !row.current) return false;
    if (schedule && row.scheduleId !== schedule) return false;
    if (!terms.length) return true;
    const haystack = `${row.name} ${row.email} ${row.college} ${row.program} ${row.applicationId}`.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
  const statuses: Record<string, number> = {}, types: Record<string, number> = {}, agreements: Record<string, number> = {};
  const inStatus = (row: OfferRow) => !status || status.has(row.status);
  const inType = (row: OfferRow) => !type || row.type === type;
  const inAgreement = (row: OfferRow) => !agreement || row.agreement === agreement;
  for (const row of matching) {
    if (inType(row) && inAgreement(row)) statuses[row.status] = (statuses[row.status] || 0) + 1;
    if (inStatus(row) && inAgreement(row)) types[row.type] = (types[row.type] || 0) + 1;
    if (row.agreement && inStatus(row) && inType(row)) agreements[row.agreement] = (agreements[row.agreement] || 0) + 1;
  }
  const filtered = matching.filter((row) => inStatus(row) && inType(row) && inAgreement(row));
  filtered.sort(SORTS[params.sort] || SORTS.newest);
  const pageSize = Math.max(1, Math.min(100, Math.floor(Number(params.pageSize) || 25)));
  const page = Math.max(1, Math.floor(Number(params.page) || 1));
  return { items: filtered.slice((page - 1) * pageSize, page * pageSize), total: filtered.length, page, pageSize, counts: { statuses, types, schedules, agreements, all: matching.length } };
}

/** `offer.list`: admin only. */
export async function listOffers(collection: (name: string) => any, params: Record<string, any>, isAdminActor: boolean, applicationIdFilter: Record<string, unknown> = {}) {
  if (!isAdminActor) throw new DomainError("FORBIDDEN", "Only an admin can view all offers.");
  // applicationIdFilter keeps real offers and test accounts' offers apart (Test mode).
  const scoped = Object.keys(applicationIdFilter).length ? { applicationId: applicationIdFilter } : {};
  const [offers, versions] = await Promise.all([
    collection("offers").find(scoped).limit(20_000).toArray(),
    collection("offer_versions").find(scoped).limit(50_000).toArray(),
  ]);
  const ids = [...new Set([...offers, ...versions].map((row: any) => String(row.applicationId || "")).filter(Boolean))];
  const [apps, interns] = await Promise.all([
    collection("applications").find({ _id: { $in: ids } }, { projection: { name: 1, email: 1, college: 1, program: 1, schedule: 1, batch: 1 } }).toArray(),
    collection("interns").find({ applicationId: { $in: ids } }, { projection: { applicationId: 1, batch: 1 } }).toArray(),
  ]);
  // An intern's own batch wins over the one they applied in (admins can move interns).
  const internBy = new Map<string, any>(interns.map((row: any) => [String(row.applicationId), row]));
  return pageOfferRows(offerRows(offers, versions, new Map(apps.map((app: any) => [String(app._id), { ...app, batch: batchOf(app, internBy.get(String(app._id))) }]))), params);
}
