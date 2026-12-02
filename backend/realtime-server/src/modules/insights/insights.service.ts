import type { Collection } from "mongodb";
import type { InternshipRow } from "../../infrastructure/database/collections";
import { acceptsCompensationMode } from "../programs/compensation";

type Row = InternshipRow;

/** Stage counts for one role; withheld (null) until the role has enough applications. */
export type RoleStages = { reviewed: number; shortlisted: number; selected: number; onboarded: number; certified: number };
export type PublicInsights = {
  /** The roles currently accepting applications, in careers page order, with their colour. */
  programs: { id: string; name: string; accent: string }[];
  /** Per role: applications overall and in the last two months, and stage counts once there are enough applications. */
  roleStats: Record<string, { applied: number; thisMonth: number; lastMonth: number; stages: RoleStages | null }>;
  totals: { applied: number; reviewed: number; shortlisted: number; selected: number; onboarded: number; certified: number; projects: number };
  byProgram: Record<string, number>;
  thisMonth: number;
  lastMonth: number;
  months: { label: string; month: string; [key: string]: number | string }[];
  topSkills: { name: string; count: number }[];
  recent: { programId: string; at: string; name: string }[];
  viewers: number;
  updatedAt: string;
};

/** Skills are free text; hide entries only one applicant used so the feed cannot single anyone out. */
export const MIN_SKILL_APPLICANTS = 2;
/**
 * A role's stage counts (reviewed, shortlisted, …) are public only once it has this many
 * applications, so a small role's funnel can't reveal one named applicant's outcome.
 */
export const MIN_ROLE_STAGE_APPLICANTS = 10;
const DEFAULT_ACCENT = "#2583ff";
const roleOrder = (a: Row, b: Row) => (Number(a.order ?? 0) - Number(b.order ?? 0)) || String(a._id).localeCompare(String(b._id));
const REVIEWED = ["Under Review", "Shortlisted", "Selected", "Joined"];
const SHORTLISTED = ["Shortlisted", "Selected", "Joined"];
const SELECTED = ["Selected", "Joined"];

const minute = (value: unknown) => {
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return null;
  date.setUTCSeconds(0, 0);
  return date.toISOString();
};

/**
 * Public feeds never carry a full applicant name or contact detail. Keep the
 * first name (capped) and the last initial so the activity reads like a person
 * without identifying them; the safety story is enforced by tests.
 */
export function publicApplicantName(value: unknown) {
  const parts = String(value ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "";
  const chars = Array.from(parts[0]).slice(0, 32);
  const name = chars[0]?.toUpperCase() + chars.slice(1).join("");
  const initial = parts.length > 1 ? Array.from(parts[parts.length - 1])[0]?.toUpperCase() ?? "" : "";
  return initial ? `${name} ${initial}.` : name;
}

/**
 * Public internship numbers for the careers page. Applicant activity carries a
 * shortened display name (first name plus last initial) but never a full name,
 * email, application ID or free text beyond common skills.
 */
export function createPublicInsights({ collection }: { collection: (name: string) => Collection<Row> }) {
  const programs = collection("programs"), settings = collection("settings"), applications = collection("applications"), events = collection("events"), projects = collection("projects"), certificates = collection("certificates");

  async function calculate(now = new Date()): Promise<Omit<PublicInsights, "viewers">> {
    const firstMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1)).toISOString().slice(0, 10);
    // Mirror the admin Settings page: a track is public only while it is switched on, has a
    // configured fee and matches the selected compensation mode (free / paid / both).
    const [programRows, config] = await Promise.all([programs.find({}).sort({ _id: 1 }).toArray(), settings.findOne({ _id: "program" })]);
    const enabled = programRows
      .filter(row => isTrackEnabled(row, config?.compensationMode))
      .sort(roleOrder)
      .map(row => ({ id: String(row._id), name: typeof row.name === "string" && row.name ? row.name : String(row._id), accent: typeof row.accent === "string" && /^#[0-9a-f]{6}$/i.test(row.accent) ? row.accent.toLowerCase() : DEFAULT_ACCENT }));
    const ids = enabled.map(track => track.id), names = enabled.map(track => track.name);
    const [[facets], recentRows, projectCount, certificateRows] = ids.length ? await Promise.all([
      // The public careers page never counts or names test accounts.
      applications.aggregate([
        { $match: { programId: { $in: ids }, test: { $ne: true } } },
        {
          $facet: {
            statuses: [{ $group: { _id: "$status", count: { $sum: 1 } } }],
            roleStatuses: [{ $group: { _id: { program: "$programId", status: "$status" }, count: { $sum: 1 } } }],
            programs: [{ $group: { _id: "$programId", count: { $sum: 1 } } }],
            monthly: [
              { $match: { appliedOn: { $type: "string", $gte: firstMonth } } },
              { $group: { _id: { month: { $substrBytes: ["$appliedOn", 0, 7] }, program: "$programId" }, count: { $sum: 1 } } },
            ],
            skills: [
              { $project: { skills: { $setUnion: [{ $ifNull: ["$skills", []] }, []] } } },
              { $unwind: "$skills" },
              { $match: { skills: { $type: "string", $ne: "" } } },
              { $group: { _id: { $toLower: { $trim: { input: "$skills" } } }, name: { $first: { $trim: { input: "$skills" } } }, count: { $sum: 1 } } },
              { $match: { count: { $gte: MIN_SKILL_APPLICANTS } } },
              { $sort: { count: -1, _id: 1 } },
              { $limit: 8 },
            ],
          },
        },
      ]).toArray(),
      events.aggregate([
        { $match: { type: "application.created" } },
        { $sort: { createdAt: -1, _id: -1 } },
        { $limit: 50 },
        { $lookup: { from: applications.collectionName, localField: "applicationIds", foreignField: "_id", as: "app", pipeline: [{ $project: { _id: 0, programId: 1, name: 1, test: 1 } }] } },
        { $project: { _id: 0, createdAt: 1, programId: { $first: "$app.programId" }, name: { $first: "$app.name" }, test: { $first: "$app.test" } } },
        { $match: { programId: { $in: ids }, test: { $ne: true } } },
        { $limit: 8 },
      ]).toArray(),
      projects.countDocuments({ $or: [{ programId: { $in: ids } }, { programId: { $exists: false }, program: { $in: names } }], test: { $ne: true } }),
      certificates.aggregate([
        { $match: { programId: { $in: ids }, test: { $ne: true } } },
        { $group: { _id: "$programId", count: { $sum: 1 } } },
      ]).toArray(),
    ]) : [[undefined], [], 0, []] as const;
    const certificatesByRole = Object.fromEntries((certificateRows as { _id: unknown; count: number }[]).filter(row => typeof row._id === "string" && ids.includes(row._id)).map(row => [row._id as string, Number(row.count) || 0]));
    const certificateCount = Object.values(certificatesByRole).reduce((total, count) => total + count, 0);
    const statuses = Object.fromEntries(((facets?.statuses || []) as { _id: string; count: number }[]).map(row => [row._id, row.count]));
    const sum = (names: string[]) => names.reduce((total, name) => total + (statuses[name] || 0), 0);
    const applied = Object.values(statuses).reduce((total: number, count) => total + Number(count), 0);
    const monthly = (facets?.monthly || []) as { _id: { month: string; program: string }; count: number }[];
    const months = Array.from({ length: 12 }, (_, index) => {
      const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11 + index, 1));
      const key = date.toISOString().slice(0, 7), rows = monthly.filter(row => row._id.month === key);
      const count = (program: string) => !ids.includes(program) ? 0 : rows.filter(row => row._id.program === program).reduce((total, row) => total + row.count, 0);
      const entry: any = { label: date.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }), month: key, applications: 0 };
      for (const id of ids) entry[id] = count(id);
      entry.applications = ids.reduce((total, id) => total + entry[id], 0);
      return entry;
    });
    const monthTotal = (entry?: any) => entry ? ids.reduce((total, id) => total + (entry[id] || 0), 0) : 0;
    const roleStatusRows = (facets?.roleStatuses || []) as { _id: { program: unknown; status: unknown }; count: number }[];
    const roleStats = Object.fromEntries(ids.map(id => {
      const counts: Record<string, number> = {};
      for (const row of roleStatusRows) if (row._id?.program === id && typeof row._id.status === "string") counts[row._id.status] = (counts[row._id.status] || 0) + Number(row.count || 0);
      const total = (names: string[]) => names.reduce((sum, name) => sum + (counts[name] || 0), 0);
      const roleApplied = Object.values(counts).reduce((sum, count) => sum + count, 0);
      const stages: RoleStages | null = roleApplied >= MIN_ROLE_STAGE_APPLICANTS
        ? { reviewed: total(REVIEWED), shortlisted: total(SHORTLISTED), selected: total(SELECTED), onboarded: counts.Joined || 0, certified: certificatesByRole[id] || 0 }
        : null;
      return [id, { applied: roleApplied, thisMonth: Number(months[11][id]) || 0, lastMonth: Number(months[10][id]) || 0, stages }];
    }));
    return {
      programs: enabled,
      roleStats,
      totals: { applied, reviewed: sum(REVIEWED), shortlisted: sum(SHORTLISTED), selected: sum(SELECTED), onboarded: statuses.Joined || 0, certified: certificateCount, projects: projectCount },
      byProgram: Object.fromEntries(((facets?.programs || []) as { _id: unknown; count: number }[]).filter(row => typeof row._id === "string" && ids.includes(row._id)).map(row => [row._id as string, row.count])),
      thisMonth: monthTotal(months[11]),
      lastMonth: monthTotal(months[10]),
      months,
      topSkills: ((facets?.skills || []) as { name: string; count: number }[]).map(row => ({ name: String(row.name).slice(0, 40), count: row.count })),
      recent: recentRows.flatMap(row => { const at = minute(row.createdAt); return at && typeof row.programId === "string" && ids.includes(row.programId) ? [{ programId: row.programId, at, name: publicApplicantName(row.name) }] : []; }),
      updatedAt: new Date().toISOString(),
    };
  }

  let cached: Omit<PublicInsights, "viewers"> | null = null;
  let pending: Promise<Omit<PublicInsights, "viewers">> | null = null;
  let generation = 0;
  function invalidate() { generation++; cached = null; pending = null; }
  async function get() {
    if (cached) return cached;
    if (pending) return pending;
    const started = generation;
    const next = calculate().then(value => { if (started === generation) cached = value; return value; });
    pending = next;
    try { return await next; } finally { if (pending === next) pending = null; }
  }
  return { get, invalidate, calculate };
}

/** Same availability rule as the admin Settings page and the careers page track list. */
export function isTrackEnabled(program: Record<string, any> | null | undefined, compensationMode: unknown) {
  const fee = program?.fee;
  // Draft and archived roles are never public, even if switched on.
  if (program?.status === "draft" || program?.status === "archived") return false;
  return program?.enabled === true && typeof fee === "number" && Number.isSafeInteger(fee) && fee >= 0 && acceptsCompensationMode(program.stipend, compensationMode);
}

/** Event types whose writes can move a public insights number. */
export const affectsInsights = (type: unknown) => type === "program.configure" || /^(application|onboarding|offer|certificate|project|intern)\./.test(String(type));

/** Coalesces bursts into at most one call per interval, always running a trailing call. */
export function throttle(fn: () => void, intervalMs: number) {
  let timer: ReturnType<typeof setTimeout> | null = null, last = 0, queued = false;
  const run = () => { timer = null; queued = false; last = Date.now(); fn(); };
  const schedule = () => {
    if (timer) { queued = true; return; }
    const wait = Math.max(0, last + intervalMs - Date.now());
    timer = setTimeout(run, wait);
    (timer as any).unref?.();
  };
  schedule.cancel = () => { if (timer) clearTimeout(timer); timer = null; queued = false; };
  schedule.pending = () => queued || timer !== null;
  return schedule;
}
