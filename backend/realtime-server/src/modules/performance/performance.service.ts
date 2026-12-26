import type { Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { istDate, type WarningPolicy } from "../warnings/policy";
import type { StandingOutlook } from "../warnings/forecast";
import { performanceOf } from "./metrics";

type Row = Document & { _id: string };
/** What the page needs from the warnings module, which owns the rules, the dates and the wording. */
type Standing = {
  readPolicy: () => Promise<WarningPolicy>;
  outlookFor: (intern: Row, updatedToday: boolean) => Promise<(StandingOutlook & { policy: unknown }) | null>;
  shapeForIntern: (intern: Row, records: Row[]) => { standing: Record<string, unknown>; history: Record<string, unknown>[] };
};

/**
 * The intern portal's Performance page (docs/intern-performance.md): when the next warnings and the
 * suspension would come, what moves those dates, and the intern's own numbers. Read only, and only
 * ever the signed-in intern's own records.
 */
export function createPerformance({ collection, warnings, now = () => new Date() }: { collection: (name: string) => Collection<Row>; warnings: Standing; now?: () => Date }) {
  const methods = new Set(["performance.mine"]);

  async function execute(_method: string, _params: Record<string, any>, actor: Principal | null) {
    if (actor?.role !== "intern" || !actor.applicationId) throw new DomainError("FORBIDDEN", "Sign in to your intern account.");
    const applicationId = actor.applicationId, mine = { applicationId }, at = now();
    const intern = await collection("interns").findOne(mine);
    if (!intern || !["Active", "Paused", "Completed"].includes(intern.status)) return { available: false as const };
    const [tasks, submissions, worklogs, checkins, attendance, records, projects, policy] = await Promise.all([
      collection("tasks").find(mine, { projection: { projectId: 1, title: 1, kind: 1, status: 1, dueOn: 1, startedOn: 1, submittedOn: 1, reviewedOn: 1 } }).limit(1000).toArray(),
      collection("submissions").find(mine, { projection: { taskId: 1, version: 1, status: 1, submittedOn: 1, reviewedOn: 1, feedback: 1 } }).limit(5000).toArray(),
      collection("worklogs").find(mine, { projection: { day: 1, hours: 1 } }).sort({ day: -1 }).limit(1000).toArray(),
      collection("checkins").find(mine, { projection: { week: 1, mood: 1, submittedOn: 1 } }).sort({ week: -1 }).limit(200).toArray(),
      collection("attendance_records").find(mine, { projection: { date: 1, effectiveStatus: 1, required: 1 } }).sort({ date: -1 }).limit(5000).toArray(),
      collection("warnings").find(mine).sort({ issuedAt: -1 }).limit(200).toArray(),
      collection("projects").find({ team: applicationId }, { projection: { name: 1, status: 1, dueOn: 1 } }).limit(500).toArray(),
      warnings.readPolicy(),
    ]);
    const outlook = await warnings.outlookFor(intern, worklogs.some(row => row.day === istDate(at)));
    // Daily updates are only asked for while warnings are On, so other days can't count against anyone.
    const updatesSince = policy.mode === "on" ? policy.enforcedSince ?? intern.startOn ?? null : null;
    return {
      available: true as const,
      ...performanceOf({ intern: intern as any, tasks, submissions, worklogs, checkins, attendance, records, projects, weekends: policy.weekends, updatesSince, now: at }),
      outlook, supportEmail: policy.supportEmail, ...warnings.shapeForIntern(intern, records),
    };
  }
  return { supports: (method: string) => methods.has(method), execute };
}
