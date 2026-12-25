import { parseDuration, durationLabel } from "../programs/schedule.mjs";
import { randomUUID } from "node:crypto";
import { MongoClientBulkWriteError, MongoServerError, type ClientBulkWriteModel, type ClientSession, type Collection, type Document } from "mongodb";
import { validateRubric } from "../reviews/reviews.service";
import { validateChecklist } from "../onboarding/documents";
import { parseDeadlinePatch, planDeadlineExtension } from "../programs/deadline";
import { auditDecision } from "../audit/decision-audit";
import { isInternshipDuration, MAX_DURATION_LENGTH } from "../programs/opportunities.mjs";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { can, isAdmin } from "../access/policy";
import { mentorScope } from "../access/mentor-scope";
import { isCompensationMode } from "../programs/compensation";
import { applicationScope, createTestDirectory, dataScope, type DataScope, type TestDirectory } from "../../shared/test-scope";
import { batchOf, batchParam, listBatches } from "../programs/batches";

type Row = Document & { _id: string };
type Transact = <T>(key: string, actor: Principal | null, input: unknown, action: (session: ClientSession) => Promise<T>) => Promise<T>;
type Options = { collection: (name: string) => Collection<Row>; transact: Transact; tests?: TestDirectory };
const str = (value: unknown) => typeof value === "string" ? value.trim() : "";
const makeId = (prefix: string) => `${prefix}-${randomUUID()}`;
/** Application statuses in the order people read them (Settings → Batches lists them this way). */
const STATUS_ORDER = ["Applied", "Under Review", "Shortlisted", "Selected", "Joined", "Completed", "Rejected", "Declined", "Withdrawn"];
/** A batch name an admin typed: trimmed, single-spaced, 1–60 characters, never the reserved "All". */
function batchName(value: unknown) {
  const name = str(value).replace(/\s+/g, " ");
  if (!name || name.length > 60) throw new DomainError("INVALID_REQUEST", "Enter a batch name of up to 60 characters, for example “Batch 2”.");
  if (name.toLowerCase() === "all") throw new DomainError("INVALID_REQUEST", "Choose another name: “All” is reserved.");
  return name;
}
const publicRow = ({ _id, ...rest }: Row) => ({ id: _id, ...rest });

/** Communication records, settings and analytics for the dedicated internship service. */
export function createCommunications({ collection, transact, tests = createTestDirectory(collection("applications")) }: Options) {
  const applications = collection("applications"), interns = collection("interns"), messages = collection("messages"), notifications = collection("notifications"), reads = collection("notification_reads"), activity = collection("activity"), programs = collection("programs"), settings = collection("settings"), users = collection("accounts"), events = collection("events");
  // Multi-namespace bulk writes require MongoDB 8.0 (wire version 25).
  // Choose the path before a transaction begins; never retry an ambiguous
  // bulk-write failure through a second execution path.
  let clientBulkWrite = false;
  const methods = new Set(["message.send", "message.list", "announcement.send", "notification.list", "notification.markRead", "settings.update", "program.extendDeadline", "program.setResultsShared", "program.batchOverview", "program.createBatch", "program.setBatchRouting", "application.moveBatch", "program.undoBatchMove", "activity.add", "analytics.get"]);
  const signedIn = (actor: Principal | null): Principal => { if (!actor) throw new DomainError("UNAUTHENTICATED", "Sign in to continue."); return actor; };
  const staff = (actor: Principal | null): Principal => { if (actor?.role !== "company") throw new DomainError("FORBIDDEN", "Company access is required."); return actor; };
  async function initialize() {
    await Promise.all([
      messages.createIndex({ applicationId: 1, createdOn: -1 }),
      messages.createIndex({ createdOn: -1, _id: -1 }),
      notifications.createIndex({ recipientRole: 1, applicationId: 1, createdOn: -1 }),
      notifications.createIndex({ recipientRole: 1, audience: 1, createdOn: -1 }),
      reads.createIndex({ accountId: 1, notificationId: 1 }, { unique: true }),
      activity.createIndex({ occurredOn: -1 }),
    ]);
    // An FCV downgrade or unsupported deployment can reject the 8.0 bulk
    // command even when hello reports a compatible binary. Probe the exact
    // transaction capability without matching or committing any documents.
    let probe: ClientSession | undefined;
    clientBulkWrite = false;
    try {
      const hello = await settings.db.admin().command({ hello: 1 });
      if (typeof hello.maxWireVersion === "number" && hello.maxWireVersion >= 25) {
        probe = settings.db.client.startSession();
        probe.startTransaction();
        const result = await settings.db.client.bulkWrite<Record<string, Row>>([
          { namespace: activity.namespace, name: "updateOne", filter: { _id: makeId("PROBE"), $expr: { $eq: [1, 0] } }, update: { $set: { capabilityProbe: true } } },
        ], { ordered: true, session: probe });
        await probe.abortTransaction();
        clientBulkWrite = result.acknowledged && result.matchedCount === 0;
      }
    } catch {
      clientBulkWrite = false;
      if (probe?.inTransaction()) { try { await probe.abortTransaction(); } catch {} }
    } finally { if (probe) { try { await probe.endSession(); } catch {} } }
  }
  async function bulkTransactionWrites(session: ClientSession, writes: ClientBulkWriteModel<Record<string, Row>>[]) {
    if (!clientBulkWrite) throw new Error("Transactional bulk writes are unavailable.");
    try { await settings.db.client.bulkWrite<Record<string, Row>>(writes, { ordered: true, session }); }
    catch (error) {
      // Driver 7 wraps server errors without forwarding their transaction labels.
      if (error instanceof MongoClientBulkWriteError) {
        if (error.cause instanceof MongoServerError) throw error.cause;
        const first = error.writeErrors.values().next().value;
        if (error.writeErrors.size === 1 && first?.code === 11000) throw new MongoServerError({ code: 11000, errmsg: first.message });
      }
      throw error;
    }
  }
  async function addNotice(session: ClientSession, record: Document) {
    await notifications.insertOne({ _id: makeId("NTF"), createdOn: new Date().toISOString(), ...record } as Row, { session });
  }
  const batchMoves = collection("batch_moves");
  type BatchPerson = { applicationId: string; status: string; programId: string; schedule: string; appBatch: string; internId: string | null; internBatch: string | null; batch: string };
  /** Applicants in a scope (all of them, or the ids given) with their batch: the intern's once they joined, else the application's. */
  async function batchPeople(scope: DataScope, ids: string[] | null, session?: ClientSession) {
    const rows = await applications.find({ ...applicationScope(scope), ...(ids ? { _id: { $in: ids } } : {}) }, { session, projection: { status: 1, programId: 1, schedule: 1, batch: 1 } }).limit(200_000).toArray();
    const internRows = await interns.find({ applicationId: { $in: rows.map(row => String(row._id)) } }, { session, projection: { applicationId: 1, batch: 1 } }).toArray();
    const internOf = new Map(internRows.map(row => [String(row.applicationId), row]));
    const people = new Map<string, BatchPerson>();
    for (const row of rows) {
      const intern = internOf.get(String(row._id));
      people.set(String(row._id), { applicationId: String(row._id), status: str(row.status) || "Applied", programId: str(row.programId), schedule: str(row.schedule), appBatch: str(row.batch), internId: intern ? String(intern._id) : null, internBatch: intern ? str(intern.batch) : null, batch: batchOf(row, intern) });
    }
    return people;
  }
  async function addActivity(session: ClientSession, title: string, detail: string, applicationId: string | null, icon = "application", tone = "blue") {
    await activity.insertOne({ _id: makeId("ACT"), title, detail, applicationId, icon, tone, occurredOn: new Date().toISOString() }, { session });
  }
  async function changed(session: ClientSession, applicationIds: string[] = [], isPublic = false) {
    await events.insertOne({ _id: makeId("EVT"), type: "changed", applicationIds, public: isPublic, createdAt: new Date() }, { session });
  }
  async function notificationFilter(actor: Principal, knownApplication?: Document | null): Promise<Document> {
    if (actor.role === "company") return { recipientRole: "company" };
    const application = knownApplication !== undefined
      ? knownApplication
      : (actor.applicationId ? await applications.findOne({ _id: actor.applicationId }) : null);
    const alternatives: Document[] = [];
    if (actor.applicationId) alternatives.push({ applicationId: actor.applicationId });
    // Announcements made in Test mode ("test-interns") reach test accounts only.
    if (application?.status === "Joined") alternatives.push({ applicationId: null, audience: { $in: ["all-interns", application.programId, ...(application.test === true ? ["test-interns"] : [])] } });
    return { recipientRole: "intern", $or: alternatives.length ? alternatives : [{ _id: "no-eligible-notifications" }] };
  }
  // Company notifications and conversations must follow the same applicant
  // versus active-intern boundaries as message requests.
  function staffApplicationScope(actor: Principal): Document | null {
    if (!can(actor, "messages.applicants") && !can(actor, "messages.interns")) return null;
    if (can(actor, "messages.applicants") && can(actor, "messages.interns")) return {};
    return can(actor, "messages.interns") ? { "_application.status": "Joined" } : { "_application.status": { $ne: "Joined" } };
  }
  // …and a mentor's only reach the interns they mentor.
  async function staffScopedPipeline(actor: Principal, filter: Document): Promise<Document[]> {
    const scope = staffApplicationScope(actor);
    if (!scope) return [{ $match: { _id: "__no_access__" } }];
    const mentored = await mentorScope(actor, interns);
    return [
      { $match: mentored ? { $and: [filter, { applicationId: { $in: mentored } }] } : filter },
      { $lookup: { from: applications.collectionName, localField: "applicationId", foreignField: "_id", pipeline: [{ $project: { status: 1 } }], as: "_application" } },
      { $unwind: "$_application" }, { $match: scope }, { $project: { _application: 0 } },
    ];
  }
  async function staffNotificationPage(actor: Principal, offset = 0, limit = 100) {
    if (!can(actor, "notifications.read")) return { items: [], total: 0 };
    const pipeline = await staffScopedPipeline(actor, { recipientRole: "company", applicationId: { $type: "string" } });
    pipeline.push({ $facet: { rows: [{ $sort: { createdOn: -1, _id: -1 } }, { $skip: offset }, { $limit: limit }], total: [{ $count: "count" }] } });
    const [result] = await notifications.aggregate(pipeline).toArray();
    const rows = (result?.rows || []) as Row[];
    const readRows = await reads.find({ accountId: actor.id, notificationId: { $in: rows.map(row => row._id) } }).toArray();
    const readIds = new Set(readRows.map(row => row.notificationId));
    return { items: rows.map(row => ({ ...publicRow(row), unread: !readIds.has(row._id) })), total: result?.total?.[0]?.count || 0 };
  }
  async function notificationList(actor: Principal, offset = 0, limit = 100, knownApplication?: Document | null) {
    if (actor.role === "company" && !isAdmin(actor)) return (await staffNotificationPage(actor, offset, limit)).items;
    const rows = await notifications.find(await notificationFilter(actor, knownApplication)).sort({ createdOn: -1, _id: -1 }).skip(offset).limit(limit).toArray();
    const readRows = await reads.find({ accountId: actor.id, notificationId: { $in: rows.map(row => row._id) } }).toArray();
    const readIds = new Set(readRows.map(row => row.notificationId));
    return rows.map(row => ({ ...publicRow(row), unread: !readIds.has(row._id) }));
  }
  async function calculateAnalytics(scope: DataScope, audience: Document = {}) {
    const now = new Date(), earliestMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1)).toISOString().slice(0, 10);
    const [result] = await applications.aggregate([
      // Real applications normally; test accounts only in Test mode. `audience`: one batch or schedule (insights.staff).
      { $match: { ...applicationScope(scope), ...audience } },
      {
        $facet: {
          statuses: [{ $group: { _id: "$status", count: { $sum: 1 } } }],
          tracks: [{ $group: { _id: "$programId", count: { $sum: 1 } } }],
          monthly: [
            { $match: { appliedOn: { $type: "string", $gte: earliestMonth } } },
            { $group: { _id: { month: { $substrBytes: ["$appliedOn", 0, 7] }, program: "$programId" }, count: { $sum: 1 } } },
            { $sort: { "_id.month": 1 } },
          ],
          skills: [
            { $unwind: "$skills" },
            { $group: { _id: "$skills", count: { $sum: 1 } } },
            { $sort: { count: -1 } },
            { $limit: 50 },
          ],
        },
      },
    ]).toArray();
    const statuses = (result?.statuses || []) as { _id: string; count: number }[];
    const tracks = (result?.tracks || []) as { _id: string; count: number }[];
    const monthly = (result?.monthly || []) as { _id: { month: string; program: string }; count: number }[];
    const skills = (result?.skills || []) as { _id: string; count: number }[];
    const months = Array.from({ length: 12 }, (_, index) => {
      const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11 + index, 1));
      const key = date.toISOString().slice(0, 7), matching = monthly.filter(row => row._id.month === key);
      // `programs`: the month's applications per role, for the Analytics role filter.
      const programs: Record<string, number> = {};
      for (const row of matching) if (typeof row._id.program === "string") programs[row._id.program] = (programs[row._id.program] || 0) + row.count;
      return { label: date.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }), month: key, applications: matching.reduce((sum, row) => sum + row.count, 0), programs };
    });
    return { statusCounts: Object.fromEntries(statuses.map(row => [row._id, row.count])), byProgram: Object.fromEntries(tracks.map(row => [row._id, row.count])), totalApplications: statuses.reduce((sum, row) => sum + row.count, 0), months, previousMonths: [], skills: skills.map(row => ({ name: row._id, count: row.count })), views: null };
  }
  // Dashboard snapshots often arrive in bursts after a change. Share one
  // aggregation across concurrent requests, and bound cached staleness.
  type Analytics = Awaited<ReturnType<typeof calculateAnalytics>>;
  // Cached separately for real data and for Test mode.
  const cachedAnalytics: Partial<Record<DataScope, { value: Analytics; expires: number }>> = {};
  const pendingAnalytics: Partial<Record<DataScope, Promise<Analytics>>> = {};
  let analyticsGeneration = 0;
  function invalidateAnalytics() { analyticsGeneration++; delete cachedAnalytics.real; delete cachedAnalytics.test; delete pendingAnalytics.real; delete pendingAnalytics.test; cachedStaffInsights.clear(); pendingStaffInsights.clear(); }
  async function analytics(scope: DataScope = "real"): Promise<Analytics> {
    const cached = cachedAnalytics[scope];
    if (cached && cached.expires > performance.now()) return cached.value;
    const inFlight = pendingAnalytics[scope];
    if (inFlight) return inFlight;
    const generation = analyticsGeneration;
    const pending = calculateAnalytics(scope).then(value => {
      if (generation === analyticsGeneration) cachedAnalytics[scope] = { value, expires: performance.now() + 10000 };
      return value;
    });
    pendingAnalytics[scope] = pending;
    try { return await pending; }
    finally { if (pendingAnalytics[scope] === pending) delete pendingAnalytics[scope]; }
  }
  /**
   * Applications in one batch and/or schedule. A person's batch is their intern record's once they
   * have joined (admins can move interns), else the one they applied in.
   */
  async function audienceMatch(batch: string | null, schedule: string | null): Promise<Document> {
    const match: Document = schedule ? { schedule } : {};
    if (batch) {
      const joined = await interns.find({ batch: { $type: "string", $ne: "" } }, { projection: { applicationId: 1, batch: 1 } }).limit(200_000).toArray();
      const movedIn = joined.filter(row => batchOf(null, row) === batch).map(row => String(row.applicationId));
      const movedOut = joined.filter(row => batchOf(null, row) !== batch).map(row => String(row.applicationId));
      match.$or = [{ batch, _id: { $nin: movedOut } }, { _id: { $in: movedIn } }];
    }
    return match;
  }
  // insights.staff: the same numbers per (mode, batch, schedule), cached and invalidated like `analytics`.
  const cachedStaffInsights = new Map<string, { value: Analytics; expires: number }>();
  const pendingStaffInsights = new Map<string, Promise<Analytics>>();
  async function staffInsights(scope: DataScope, batch: string | null, schedule: string | null, actor: Principal | null = null): Promise<Analytics> {
    // A mentor's numbers cover only the interns they mentor: worked out per call, never shared through the cache.
    const mentored = await mentorScope(actor, interns);
    if (mentored) {
      const audience = await audienceMatch(batch, schedule);
      return calculateAnalytics(scope, { $and: [audience, { _id: { $in: mentored } }] });
    }
    if (!batch && !schedule) return analytics(scope);
    const key = `${scope}\0${batch || ""}\0${schedule || ""}`;
    const cached = cachedStaffInsights.get(key);
    if (cached && cached.expires > performance.now()) return cached.value;
    const inFlight = pendingStaffInsights.get(key);
    if (inFlight) return inFlight;
    const generation = analyticsGeneration;
    const pending = audienceMatch(batch, schedule).then(match => calculateAnalytics(scope, match)).then(value => {
      if (generation === analyticsGeneration) {
        // Batch names come from requests, so the cache is kept small.
        if (cachedStaffInsights.size >= 100) cachedStaffInsights.clear();
        cachedStaffInsights.set(key, { value, expires: performance.now() + 10000 });
      }
      return value;
    });
    pendingStaffInsights.set(key, pending);
    try { return await pending; }
    finally { if (pendingStaffInsights.get(key) === pending) pendingStaffInsights.delete(key); }
  }
  async function snapshot(actor: Principal | null, knownApplication?: Document | null, scope: DataScope = "real") {
    if (!actor) return { messages: [], notifications: [], activity: [], analytics: null };
    const activityFilter = { applicationId: await tests.idFilter(scope) };
    const filter = actor.role === "company" ? {} : { applicationId: actor.applicationId || "no-application" };
    const messageQuery = actor.role === "company" && !isAdmin(actor)
      ? staffApplicationScope(actor) ? staffScopedPipeline(actor, {}).then(pipeline => messages.aggregate([...pipeline, { $sort: { createdOn: -1, _id: -1 } }, { $limit: 100 }]).toArray()) : Promise.resolve([])
      : messages.find(filter).sort({ createdOn: -1, _id: -1 }).limit(100).toArray();
    const [messageRows, noticeRows, activityRows, stats] = await Promise.all([
      messageQuery, notificationList(actor, 0, 100, knownApplication),
      isAdmin(actor) ? activity.find(activityFilter).sort({ occurredOn: -1, _id: -1 }).limit(100).toArray() : Promise.resolve([]),
      actor.role === "company" && can(actor, "overview.read") ? staffInsights(scope, null, null, actor) : Promise.resolve(null),
    ]);
    return { messages: (messageRows as Row[]).map(publicRow), notifications: noticeRows, activity: activityRows.map(publicRow), analytics: stats };
  }
  async function execute(method: string, params: Record<string, any>, actor: Principal | null, key: string): Promise<any> {
    if (method === "analytics.get") { staff(actor); return staffInsights(dataScope(params, actor), null, null, actor); }
    if (method === "message.list" || method === "notification.list") {
      const account = signedIn(actor);
      const page = Math.max(1, Math.min(100000, Math.floor(Number(params.page) || 1)));
      const pageSize = Math.max(1, Math.min(100, Math.floor(Number(params.pageSize) || 20)));
      if (method === "notification.list") {
        if (account.role === "company" && !isAdmin(account)) return { ...(await staffNotificationPage(account, (page - 1) * pageSize, pageSize)), page, pageSize };
        const filter = await notificationFilter(account);
        const [items, total] = await Promise.all([notificationList(account, (page - 1) * pageSize, pageSize), notifications.countDocuments(filter)]);
        return { items, total, page, pageSize };
      }
      const applicationId = str(params.applicationId);
      if (!applicationId) throw new DomainError("INVALID_REQUEST", "Choose an application.");
      if (account.role === "intern" && account.applicationId !== applicationId) throw new DomainError("FORBIDDEN", "This application belongs to another account.");
      if (account.role === "company" && !isAdmin(account)) {
        const pipeline = await staffScopedPipeline(account, { applicationId });
        pipeline.push({ $facet: { rows: [{ $sort: { createdOn: -1, _id: -1 } }, { $skip: (page - 1) * pageSize }, { $limit: pageSize }], total: [{ $count: "count" }] } });
        const [result] = await messages.aggregate(pipeline).toArray();
        return { items: ((result?.rows || []) as Row[]).map(publicRow), total: result?.total?.[0]?.count || 0, page, pageSize };
      }
      const filter = { applicationId };
      const [rows, total] = await Promise.all([messages.find(filter).sort({ createdOn: -1, _id: -1 }).skip((page - 1) * pageSize).limit(pageSize).toArray(), messages.countDocuments(filter)]);
      return { items: rows.map(publicRow), total, page, pageSize };
    }
    if (method === "message.send") {
      const sender = signedIn(actor), applicationId = str(params.applicationId), subject = str(params.subject), body = str(params.body);
      if (!applicationId || !subject || subject.length > 140 || !body || body.length > 3000) throw new DomainError("INVALID_REQUEST", "Enter a subject and message of up to 3,000 characters.");
      if (sender.role === "intern" && sender.applicationId !== applicationId) throw new DomainError("FORBIDDEN", "This application belongs to another account.");
      return transact(key, sender, { method, params }, async session => {
        const application = await applications.findOne({ _id: applicationId }, { session });
        if (!application) throw new DomainError("NOT_FOUND", "Application not found.");
        if (sender.role === "company" && !isAdmin(sender) && !can(sender, application.status === "Joined" ? "messages.interns" : "messages.applicants")) throw new DomainError("FORBIDDEN", "Your role cannot access this conversation.");
        if (sender.role === "company" && !isAdmin(sender)) await applications.updateOne({ _id: applicationId, status: application.status }, { $inc: { communicationFence: 1 } }, { session });
        const message: Row = { _id: makeId("MSG"), applicationId, senderAccountId: sender.id, senderRole: sender.role, subject, body, createdOn: new Date().toISOString() };
        await messages.insertOne(message, { session });
        await addNotice(session, { recipientRole: sender.role === "company" ? "intern" : "company", applicationId, title: sender.role === "company" ? "A message from Olentra" : "An intern replied", body: sender.role === "company" ? subject : `${sender.name} · ${subject}`, href: sender.role === "company" ? "/intern/portal/application" : `/intern/dashboard/applications/${applicationId}` });
        await addActivity(session, "Message sent", subject, applicationId);
        await changed(session, [applicationId]);
        return publicRow(message);
      });
    }
    if (method === "announcement.send") {
      const sender = staff(actor), subject = str(params.subject), body = str(params.message), chosen = str(params.audience) || "all-interns";
      const roleExists = chosen !== "all-interns" && Boolean(await collection("programs").findOne({ _id: chosen, status: { $ne: "draft" } }, { projection: { _id: 1 } }));
      if (!subject || subject.length > 140 || !body || body.length > 3000 || (chosen !== "all-interns" && !roleExists)) throw new DomainError("INVALID_REQUEST", "Enter a valid subject, message and audience.");
      // In Test mode an announcement goes to test interns only.
      const scope = dataScope(params, actor), audience = scope === "test" ? "test-interns" : chosen;
      return transact(key, sender, { method, params }, async session => {
        await addNotice(session, { recipientRole: "intern", applicationId: null, audience, title: subject, body, href: "/intern/portal/application" });
        await addActivity(session, scope === "test" ? "Program announcement (test)" : "Program announcement", subject, null, "send");
        const query: Document = { status: "Joined", ...applicationScope(scope) }; if (chosen !== "all-interns") query.programId = chosen;
        let batch: string[] = [];
        for await (const application of applications.find(query, { session }).project({ _id: 1 })) {
          batch.push(application._id);
          if (batch.length === 500) { await changed(session, batch); batch = []; }
        }
        await changed(session, batch);
        return true;
      });
    }
    if (method === "notification.markRead") {
      const account = signedIn(actor), ids = Array.isArray(params.ids) ? [...new Set<string>(params.ids.filter((id: unknown): id is string => typeof id === "string" && id.length <= 100))] : [];
      if (ids.length > 100) throw new DomainError("INVALID_REQUEST", "At most 100 notifications can be marked at once.");
      const scope = await notificationFilter(account);
      return transact(key, account, { method, params: { ids } }, async session => {
        const permitted = account.role === "company" && !isAdmin(account)
          ? await notifications.aggregate([...await staffScopedPipeline(account, { recipientRole: "company", _id: { $in: ids }, applicationId: { $type: "string" } }), { $project: { _id: 1 } }], { session }).toArray()
          : await notifications.find({ ...scope, _id: { $in: ids } }, { session }).project({ _id: 1 }).toArray();
        if (permitted.length) await reads.bulkWrite(permitted.map(notice => ({ updateOne: { filter: { accountId: account.id, notificationId: notice._id }, update: { $setOnInsert: { _id: makeId("READ"), accountId: account.id, notificationId: notice._id, readAt: new Date() } }, upsert: true } })), { session, ordered: false });
        await changed(session, account.applicationId ? [account.applicationId] : []);
        return true;
      });
    }
    if (method === "activity.add") {
      const account = staff(actor), title = str(params.title), detail = str(params.detail), applicationId = str(params.applicationId) || null;
      if (!title || title.length > 140 || detail.length > 3000) throw new DomainError("INVALID_REQUEST", "Enter a valid activity title and details.");
      return transact(key, account, { method, params }, async session => { await addActivity(session, title, detail, applicationId, str(params.icon) || "application", str(params.tone) || "blue"); await changed(session); return true; });
    }
    if (method === "program.extendDeadline") {
      // Reopens or lengthens the application window by some hours or days.
      // Visitors then see an "Applications extended" banner until it closes.
      const account = staff(actor);
      if (!isAdmin(account)) throw new DomainError("FORBIDDEN", "Only an admin can extend applications.");
      return transact(key, account, { method, params }, async session => {
        const config = await settings.findOne({ _id: "program" }, { session });
        const plan = planDeadlineExtension(config?.applicationDeadline, params.amount, params.unit, Date.now(), config?.programEnabled === true);
        const extendedOn = new Date().toISOString();
        const extension = { ...plan, extendedOn, extendedBy: account.name || "Admin" };
        const history = [...(Array.isArray(config?.deadlineExtensions) ? config.deadlineExtensions : []), extension].slice(-20);
        // Reopening also switches the program back on, so the window really is open.
        await settings.updateOne({ _id: "program" }, { $set: { applicationDeadline: plan.deadline, deadlineExtension: extension, deadlineExtensions: history, programEnabled: true, resultsSharedAt: null } }, { session });
        const label = `${plan.amount} ${plan.amount === 1 ? plan.unit.slice(0, -1) : plan.unit}`;
        const until = new Date(plan.deadline).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) + " IST";
        const title = plan.reopened ? `Applications reopened for ${label}` : `Applications extended by ${label}`;
        await addNotice(session, { recipientRole: "company", applicationId: null, title, body: `${account.name || "An admin"} ${plan.reopened ? "reopened" : "extended"} the application window. Applications are now open until ${until}.`, href: "/intern/dashboard/settings" });
        await addActivity(session, title, `Open until ${until}.`, null, "settings");
        await auditDecision(collection("staff_audit"), session, account, "program.deadlineExtended", "program", { from: plan.previousDeadline, to: plan.deadline, amount: plan.amount, unit: plan.unit, reopened: plan.reopened });
        await changed(session, [], true);
        return { applicationDeadline: plan.deadline, deadlineExtension: extension };
      });
    }
    if (method === "program.setResultsShared") {
      // The careers page says results have been shared only after an admin says so here,
      // with the date they did. Turning it off goes back to "We're reviewing applications".
      const account = staff(actor);
      if (!isAdmin(account)) throw new DomainError("FORBIDDEN", "Only an admin can mark results as shared.");
      if (typeof params.shared !== "boolean") throw new DomainError("INVALID_REQUEST", "Say whether results have been shared.");
      return transact(key, account, { method, params }, async session => {
        const config = await settings.findOne({ _id: "program" }, { session, projection: { resultsSharedAt: 1 } });
        const before = typeof config?.resultsSharedAt === "string" ? config.resultsSharedAt : null;
        const resultsSharedAt = params.shared ? before || new Date().toISOString() : null;
        await settings.updateOne({ _id: "program" }, { $set: { resultsSharedAt } }, { session, upsert: true });
        if (resultsSharedAt !== before) {
          const title = resultsSharedAt ? "Results marked as shared" : "Results no longer marked as shared";
          await addActivity(session, title, resultsSharedAt ? "The careers page now says results have been shared." : "The careers page is back to “We’re reviewing applications”.", null, "settings");
          await auditDecision(collection("staff_audit"), session, account, "program.resultsShared", "program", { resultsSharedAt, before });
        }
        await changed(session, [], true);
        return { resultsSharedAt };
      });
    }
    if (method === "program.batchOverview") {
      // Settings → Batches: where new applications and new joiners go, what each batch holds, each
      // public assignment's recipients per batch, the roles and statuses to filter by, and every batch change.
      const account = staff(actor);
      if (!isAdmin(account)) throw new DomainError("FORBIDDEN", "Only an admin can manage batches.");
      const scope = dataScope(params, account);
      const summary = await listBatches({ applications, interns, settings }, scope);
      const definitions = await collection("public_assignments").find({}, { projection: { title: 1 } }).limit(200).toArray();
      const copies = await collection("applicant_assignments").find({}, { projection: { applicationId: 1, assignmentId: 1 } }).limit(100_000).toArray();
      const people = await batchPeople(scope, [...new Set(copies.map(row => String(row.applicationId)))]);
      const assignments = definitions.map(definition => {
        const byBatch: Record<string, number> = {};
        let total = 0;
        for (const copy of copies) {
          const person = String(copy.assignmentId) === String(definition._id) ? people.get(String(copy.applicationId)) : undefined;
          if (!person) continue;
          const batch = person.batch || summary.current;
          byBatch[batch] = (byBatch[batch] || 0) + 1; total++;
        }
        return { id: String(definition._id), title: str(definition.title) || "Untitled assignment", total, byBatch };
      }).filter(row => row.total > 0);
      const present = (await applications.distinct("status", applicationScope(scope))).map(value => str(value)).filter(Boolean);
      const statuses = [...STATUS_ORDER.filter(status => present.includes(status)), ...present.filter(status => !STATUS_ORDER.includes(status)).sort()];
      const roles = (await programs.find({ status: { $ne: "archived" } }, { projection: { name: 1, "content.name": 1, order: 1 } }).sort({ order: 1 }).limit(100).toArray())
        .map(row => ({ id: String(row._id), name: str(row.content?.name) || str(row.name) || String(row._id) }));
      const audits = await collection("staff_audit").find({ action: { $in: ["program.batchStarted", "program.batchCreated", "program.batchRouting", "application.batchMoved", "application.batchMoveUndone", "program.batchWelcomeSent", "program.batchWelcomeNewcomers", "program.batchWelcomeMoved"] } }, { projection: { action: 1, actorName: 1, detail: 1, createdAt: 1 } }).sort({ createdAt: -1 }).limit(50).toArray();
      const moveIds = audits.map(row => str(row.detail?.moveId)).filter(Boolean);
      const undone = new Set((await batchMoves.find({ _id: { $in: moveIds }, undoneAt: { $exists: true } }, { projection: { _id: 1 } }).toArray()).map(row => String(row._id)));
      const history = audits.map(row => ({
        id: String(row._id), action: String(row.action), actorName: str(row.actorName) || "An admin",
        at: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt || ""), detail: row.detail || {},
        undoable: row.action === "application.batchMoved" && !!row.detail?.moveId && !undone.has(String(row.detail.moveId)),
      }));
      // When each batch's one-time welcome email went out (Offers → Follow-ups), in this mode.
      const welcomes = Object.fromEntries((await collection("batch_welcomes").find({ scope }, { projection: { batch: 1, sentAt: 1 } }).limit(500).toArray()).map(row => [str(row.batch), str(row.sentAt)]));
      return { ...summary, intake: summary.current, assignments, statuses, roles, history, welcomes };
    }
    if (method === "program.createBatch") {
      // A batch exists before anyone is in it, so it can be chosen for new applications, new joiners or a move.
      const account = staff(actor);
      if (!isAdmin(account)) throw new DomainError("FORBIDDEN", "Only an admin can create a batch.");
      const name = batchName(params.name);
      return transact(key, account, { method, params }, async session => {
        const known = (await listBatches({ applications, interns, settings }, "real")).batches.map(row => row.name.toLowerCase());
        if (known.includes(name.toLowerCase())) throw new DomainError("INVALID_REQUEST", `There is already a batch called “${name}”.`);
        await settings.updateOne({ _id: "program" }, { $push: { batches: { name, createdAt: new Date().toISOString(), createdBy: account.name || "Admin" } } } as any, { session, upsert: true });
        await addActivity(session, `${name} created`, `${name} can now be chosen for new applications, new joiners and moves.`, null, "settings");
        await auditDecision(collection("staff_audit"), session, account, "program.batchCreated", "program", { name });
        await changed(session, [], false);
        return { name };
      });
    }
    if (method === "program.setBatchRouting") {
      // Where new applications are recorded (intake) and where people go when they join (null: the batch they applied in).
      const account = staff(actor);
      if (!isAdmin(account)) throw new DomainError("FORBIDDEN", "Only an admin can change where people go.");
      const wantsIntake = params.intake !== undefined, wantsJoining = params.joining !== undefined;
      if (!wantsIntake && !wantsJoining) throw new DomainError("INVALID_REQUEST", "Choose what to change.");
      return transact(key, account, { method, params }, async session => {
        const known = (await listBatches({ applications, interns, settings }, "real")).batches.map(row => row.name);
        const config = await settings.findOne({ _id: "program" }, { session, projection: { defaultBatch: 1, joiningBatch: 1 } });
        const values: Document = {}, detail: Document = {};
        if (wantsIntake) {
          const intake = str(params.intake);
          if (!known.includes(intake)) throw new DomainError("INVALID_REQUEST", "Choose an existing batch for new applications.");
          const before = str(config?.defaultBatch) || "Batch 1";
          if (intake !== before) { values.defaultBatch = intake; detail.intake = { from: before, to: intake }; }
        }
        if (wantsJoining) {
          const joining = params.joining === null || params.joining === "" ? null : str(params.joining);
          if (joining !== null && !known.includes(joining)) throw new DomainError("INVALID_REQUEST", "Choose an existing batch for new joiners.");
          const before = str(config?.joiningBatch) || null;
          if (joining !== before) { values.joiningBatch = joining; detail.joining = { from: before, to: joining }; }
        }
        if (!Object.keys(values).length) throw new DomainError("INVALID_REQUEST", "Nothing changed.");
        await settings.updateOne({ _id: "program" }, { $set: values }, { session, upsert: true });
        const parts = [
          detail.intake ? `New applications now go to ${detail.intake.to}.` : "",
          detail.joining ? (detail.joining.to ? `People who join now go to ${detail.joining.to}.` : "People who join now stay in the batch they applied in.") : "",
        ].filter(Boolean);
        await addActivity(session, "Batch routing changed", parts.join(" "), null, "settings");
        await auditDecision(collection("staff_audit"), session, account, "program.batchRouting", "program", detail);
        await changed(session, [], true);
        return { intake: values.defaultBatch ?? (str(config?.defaultBatch) || "Batch 1"), joining: values.joiningBatch !== undefined ? values.joiningBatch : (str(config?.joiningBatch) || null) };
      });
    }
    if (method === "application.moveBatch") {
      // Moves the people an admin picks to another batch: from a public assignment's recipients or a batch,
      // narrowed by role and schedule, and only the statuses ticked. Interns move with their application.
      // dryRun returns the whole group's status counts and how many would move; a real move can be undone.
      const account = staff(actor);
      if (!isAdmin(account)) throw new DomainError("FORBIDDEN", "Only an admin can move people between batches.");
      const scope = dataScope(params, account);
      const to = batchParam(params.to);
      const source = params.source && typeof params.source === "object" ? params.source : {};
      const sourceType = source.type === "assignment" || source.type === "batch" ? source.type : null;
      if (!sourceType) throw new DomainError("INVALID_REQUEST", "Choose who to move: a public assignment's recipients or a batch.");
      const assignmentId = sourceType === "assignment" ? str(source.assignmentId) : "", fromBatch = sourceType === "batch" ? batchParam(source.batch) : null;
      if (sourceType === "assignment" && !assignmentId) throw new DomainError("INVALID_REQUEST", "Choose a public assignment.");
      if (sourceType === "batch" && !fromBatch) throw new DomainError("INVALID_REQUEST", "Choose the batch to move people from.");
      const statuses = Array.isArray(params.statuses) ? [...new Set(params.statuses.map(str).filter(Boolean))] : [];
      const programIds = Array.isArray(params.programIds) ? params.programIds.map(str).filter(Boolean) : [];
      const schedule = params.schedule === "full_time" || params.schedule === "part_time" ? params.schedule : null;
      const known = (await listBatches({ applications, interns, settings }, scope)).batches.map(row => row.name);
      if (params.dryRun !== true) {
        if (!to) throw new DomainError("INVALID_REQUEST", "Choose the batch to move them to.");
        if (!statuses.length) throw new DomainError("INVALID_REQUEST", "Tick at least one status to move.");
      }
      if (to && !known.includes(to)) throw new DomainError("INVALID_REQUEST", `There is no batch called “${to}”. Create it first.`);
      const pick = async (session?: ClientSession) => {
        const ids = sourceType === "assignment" ? (await collection("applicant_assignments").find({ assignmentId }, { session, projection: { applicationId: 1 } }).limit(20_000).toArray()).map(row => String(row.applicationId)) : null;
        const people = await batchPeople(scope, ids, session);
        const group = [...people.values()].filter(person => (!fromBatch || person.batch === fromBatch) && (!programIds.length || programIds.includes(person.programId)) && (!schedule || person.schedule === schedule));
        const byStatus: Record<string, number> = {};
        for (const person of group) byStatus[person.status] = (byStatus[person.status] || 0) + 1;
        const chosen = group.filter(person => statuses.includes(person.status) && person.batch !== to);
        const chosenByStatus: Record<string, number> = {};
        for (const person of chosen) chosenByStatus[person.status] = (chosenByStatus[person.status] || 0) + 1;
        return { group, byStatus, chosen, chosenByStatus };
      };
      if (params.dryRun === true) {
        const { group, byStatus, chosen, chosenByStatus } = await pick();
        return { total: group.length, byStatus, count: chosen.length, chosenByStatus, interns: chosen.filter(person => person.internId).length, to, ...(params.withIds === true ? { ids: chosen.map(person => person.applicationId) } : {}) };
      }
      return transact(key, account, { method, params }, async session => {
        const { chosen, chosenByStatus } = await pick(session);
        if (!chosen.length) throw new DomainError("INVALID_REQUEST", `Nobody to move: no one with those statuses is outside ${to}.`);
        if (chosen.length > 5000) throw new DomainError("INVALID_REQUEST", "Move up to 5,000 people at a time. Narrow it by role, schedule or status.");
        const title = assignmentId ? str((await collection("public_assignments").findOne({ _id: assignmentId }, { session, projection: { title: 1 } }))?.title) : "";
        const moveId = makeId("BMV"), at = new Date().toISOString(), ids = chosen.map(person => person.applicationId);
        const note = { id: makeId("HST"), title: `Moved to ${to}`, detail: `Moved to ${to} by ${account.name || "an admin"}.`, date: at };
        await applications.updateMany({ _id: { $in: ids } }, { $set: { batch: to }, $inc: { version: 1 }, $push: { history: note } } as any, { session });
        const internIds = chosen.map(person => person.internId).filter(Boolean) as string[];
        if (internIds.length) await interns.updateMany({ _id: { $in: internIds } }, { $set: { batch: to } }, { session });
        const filters = { source: sourceType, ...(assignmentId ? { assignmentId, assignment: title } : {}), ...(fromBatch ? { from: fromBatch } : {}), statuses, ...(programIds.length ? { programIds } : {}), ...(schedule ? { schedule } : {}) };
        await batchMoves.insertOne({ _id: moveId, at, actorId: account.id, actorName: account.name || "Admin", to, filters, items: chosen.map(person => ({ applicationId: person.applicationId, fromApp: person.appBatch, internId: person.internId, fromIntern: person.internBatch })) } as Row, { session });
        const summaryText = Object.entries(chosenByStatus).map(([status, n]) => `${n} ${status}`).join(", ");
        await addActivity(session, `People moved to ${to}`, `${summaryText}${title ? ` who received “${title}”` : fromBatch ? ` from ${fromBatch}` : ""} moved to ${to}.`, null, "settings");
        await auditDecision(collection("staff_audit"), session, account, "application.batchMoved", "batch", { moveId, to, applications: ids.length, interns: internIds.length, byStatus: chosenByStatus, ...filters });
        await changed(session, ids.length <= 500 ? ids : [], false);
        return { moveId, moved: ids.length, interns: internIds.length, byStatus: chosenByStatus, to };
      });
    }
    if (method === "program.undoBatchMove") {
      // Puts exactly the people one move touched back where they were. Anyone moved again since is left alone.
      const account = staff(actor);
      if (!isAdmin(account)) throw new DomainError("FORBIDDEN", "Only an admin can undo a batch move.");
      const moveId = str(params.moveId);
      if (!moveId) throw new DomainError("INVALID_REQUEST", "Choose the move to undo.");
      return transact(key, account, { method, params }, async session => {
        const move = await batchMoves.findOne({ _id: moveId }, { session });
        if (!move) throw new DomainError("NOT_FOUND", "That move was not found.");
        if (move.undoneAt) throw new DomainError("CONFLICT", "That move has already been undone.");
        const items = Array.isArray(move.items) ? move.items : [];
        const apps = new Map((await applications.find({ _id: { $in: items.map((item: any) => String(item.applicationId)) } }, { session, projection: { batch: 1 } }).toArray()).map(row => [String(row._id), str(row.batch)]));
        const internRows = new Map((await interns.find({ _id: { $in: items.map((item: any) => item.internId).filter(Boolean) } }, { session, projection: { batch: 1 } }).toArray()).map(row => [String(row._id), str(row.batch)]));
        let restored = 0, skipped = 0;
        const at = new Date().toISOString();
        for (const item of items) {
          if (apps.get(String(item.applicationId)) !== move.to) { skipped++; continue; }
          const back = str(item.fromApp);
          await applications.updateOne({ _id: String(item.applicationId) }, { $set: { batch: back }, $inc: { version: 1 }, $push: { history: { id: makeId("HST"), title: `Moved back to ${back || "no batch"}`, detail: `A move to ${move.to} was undone by ${account.name || "an admin"}.`, date: at } } } as any, { session });
          if (item.internId && internRows.get(String(item.internId)) === move.to) await interns.updateOne({ _id: String(item.internId) }, { $set: { batch: str(item.fromIntern) || back } }, { session });
          restored++;
        }
        await batchMoves.updateOne({ _id: moveId }, { $set: { undoneAt: at, undoneBy: account.name || "Admin", restored, skipped } }, { session });
        await addActivity(session, `Move to ${move.to} undone`, `${restored} put back where they were${skipped ? `; ${skipped} moved again since, left as they are` : ""}.`, null, "settings");
        await auditDecision(collection("staff_audit"), session, account, "application.batchMoveUndone", "batch", { moveId, to: move.to, restored, skipped });
        await changed(session, [], false);
        return { restored, skipped };
      });
    }
    if (method === "settings.update") {
      const account = staff(actor), patch = params.patch;
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new DomainError("INVALID_REQUEST", "Provide valid settings.");
      const values: Document = {};
      if (patch.durationSpec !== undefined) {
        const parsed=parseDuration(patch.durationSpec);
        if(!parsed)throw new DomainError("INVALID_REQUEST","Choose a positive duration and months, weeks or days.");
        values.durationSpec=parsed;values.duration=durationLabel(parsed);values.scheduleRevision=randomUUID();
      }
      if (patch.duration !== undefined && patch.durationSpec === undefined) {
        if (!isInternshipDuration(patch.duration)) throw new DomainError("INVALID_REQUEST", `Enter an internship duration of 1–${MAX_DURATION_LENGTH} characters on one line.`);
        values.duration = patch.duration.trim();
        values.durationSpec = parseDuration(patch.duration);
        values.scheduleRevision = randomUUID();
      }
      if (patch.compensationMode !== undefined) {
        if (!isCompensationMode(patch.compensationMode)) throw new DomainError("INVALID_REQUEST", "Choose free, paid, or both internship types.");
        values.compensationMode = patch.compensationMode;
      }
      for (const field of ["programName", "defaultBatch"]) if (patch[field] !== undefined) { const value = str(patch[field]); if ((field === "programName" && !value) || value.length > 120) throw new DomainError("INVALID_REQUEST", `Enter a valid ${field}.`); values[field] = value; }
      for (const field of ["programEnabled", "applicationAlerts", "weeklyDigest", "reviewReminder", "rejectionEmails"]) if (patch[field] !== undefined) { if (typeof patch[field] !== "boolean") throw new DomainError("INVALID_REQUEST", `Invalid ${field}.`); values[field] = patch[field]; }
      if (patch.rubric !== undefined) values.rubric = validateRubric(patch.rubric);
      if (patch.onboardingDocuments !== undefined) values.onboardingDocuments = validateChecklist(patch.onboardingDocuments);
      if (patch.retentionDays !== undefined) {
        // null turns automatic deletion off; otherwise 30 days to 10 years.
        const days = patch.retentionDays === null ? null : Number(patch.retentionDays);
        if (days !== null && (!Number.isSafeInteger(days) || days < 30 || days > 3650)) throw new DomainError("INVALID_REQUEST", "Keep data for between 30 and 3,650 days, or turn automatic deletion off.");
        values.retentionDays = days;
      }
      if (patch.applicationDeadline !== undefined) {
        values.applicationDeadline = parseDeadlinePatch(patch.applicationDeadline);
        // A deadline set by hand is a new window, not an extension: stop showing the "extended" banner.
        values.deadlineExtension = null;
        // A new deadline is a new intake: its results haven't been shared yet.
        if (values.applicationDeadline && Date.parse(values.applicationDeadline) > Date.now()) values.resultsSharedAt = null;
      }
      if (patch.onboardingLeadDays !== undefined) { const days = Number(patch.onboardingLeadDays); if (!Number.isInteger(days) || days < 0 || days > 30) throw new DomainError("INVALID_REQUEST", "Set an onboarding lead time of 0 to 30 days."); values.onboardingLeadDays = days; }
      if (patch.maxStipend !== undefined) { const amount = Number(patch.maxStipend); if (!Number.isSafeInteger(amount) || amount < 0 || amount > 1000000) throw new DomainError("INVALID_REQUEST", "Enter a valid stipend."); values.maxStipend = amount; }
      if (patch.emailNotifications === true || (patch.integrations && Object.values(patch.integrations).some(Boolean))) throw new DomainError("UNAVAILABLE", "Email notifications and external integrations are not configured.");
      const windowChange = values.programEnabled !== undefined || patch.applicationDeadline !== undefined;
      return transact(key, account, { method, params }, async session => {
        const windowBefore = windowChange ? await settings.findOne({ _id: "program" }, { session, projection: { programEnabled: 1, applicationDeadline: 1 } }) : null;
        const writes: ClientBulkWriteModel<Record<string, Row>>[] = [];
        if (patch.profile !== undefined) {
          const name = str(patch.profile?.name), email = str(patch.profile?.email ?? account.email).toLowerCase();
          if (!name || name.length > 120) throw new DomainError("INVALID_REQUEST", "Enter a valid administrator name.");
          // The sign-in email can't change here: that would hand the account to
          // an address nobody has proved they own.
          if (email !== String(account.email || "").toLowerCase()) throw new DomainError("INVALID_REQUEST", "The sign-in email can't be changed from settings.");
          writes.push({ namespace: users.namespace, name: "updateOne", filter: { _id: account.id, role: "company" }, update: { $set: { name } } });
        }
        if (clientBulkWrite) {
          writes.push(
            { namespace: settings.namespace, name: "updateOne", filter: { _id: "program" }, update: { $set: values } },
            { namespace: activity.namespace, name: "insertOne", document: { _id: makeId("ACT"), title: "Program settings updated", detail: "Internship settings changed.", applicationId: null, icon: "settings", tone: "blue", occurredOn: new Date().toISOString() } },
            { namespace: events.namespace, name: "insertOne", document: { _id: makeId("EVT"), type: "changed", applicationIds: [], public: true, createdAt: new Date() } },
          );
          await bulkTransactionWrites(session, writes);
        } else {
          const ops: Promise<any>[] = [];
          for (const write of writes) {
            if (write.name === "updateOne" && write.namespace === programs.namespace) ops.push(programs.updateOne(write.filter as any, write.update as any, { session }));
            else if (write.name === "updateOne" && write.namespace === users.namespace) ops.push(users.updateOne(write.filter as any, write.update as any, { session }));
          }
          ops.push(settings.updateOne({ _id: "program" }, { $set: values }, { session }));
          ops.push(addActivity(session, "Program settings updated", "Internship settings changed.", null, "settings"));
          await Promise.all(ops);
          await changed(session, [], true);
        }
        // Opening or closing the whole program, and its default deadline, are recorded like track windows.
        if (windowChange) await auditDecision(collection("staff_audit"), session, account, "program.defaultsSet", "program", {
          ...(values.programEnabled !== undefined ? { programEnabled: values.programEnabled } : {}),
          ...(patch.applicationDeadline !== undefined ? { applicationDeadline: values.applicationDeadline } : {}),
          before: { programEnabled: windowBefore?.programEnabled === true, applicationDeadline: windowBefore?.applicationDeadline ?? null },
        });
        return true;
      });
    }
    throw new DomainError("NOT_IMPLEMENTED", "This internship action is not available yet.");
  }
  return { initialize, supports: (method: string) => methods.has(method), execute, snapshot, invalidateAnalytics, staffInsights, supportsTransactionalBulk: () => clientBulkWrite, bulkTransactionWrites };
}
