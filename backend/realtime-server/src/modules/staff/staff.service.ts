import { createHash, randomUUID } from "node:crypto";
import type { ClientSession, Collection, Document, MongoClient } from "mongodb";
import { AUDIT_AREAS, type AuditArea } from "../audit/decision-audit";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";

type Row = Document & { _id: string };
type Transact = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;
type Options = { collection: (name: string) => Collection<Row>; transact: Transact; client: MongoClient; enqueueInvite?: (payload: Record<string, string>, session: ClientSession) => Promise<unknown> };
/** How long an invited staff member has to set their password. */
export const STAFF_INVITE_HOURS = 72;

export const STAFF_PERMISSIONS = [
  { id: "overview.read", label: "View overview and aggregate statistics" },
  { id: "projects.summary", label: "View project summaries" },
  { id: "applications.read", label: "View application records" },
  { id: "assignments.qualify", label: "Score unreviewed public submissions and mark Qualified only" },
  { id: "applications.review", label: "Add reviewer notes and shortlist applicants" },
  { id: "resumes.read", label: "Download applicant resumes" },
  { id: "interns.read", label: "View basic intern information" },
  { id: "interns.profiles", label: "View intern profiles: skills, bio and work links of interns who joined" },
  { id: "interns.resumes", label: "View résumés of interns who joined (they include contact details)" },
  { id: "warnings.manage", label: "Warn interns, record leave, and pause or resume internships" },
  { id: "projects.read", label: "View project teams and details" },
  { id: "projects.manage", label: "Create and manage projects" },
  { id: "teams.read", label: "View intern teams" },
  { id: "teams.manage", label: "Create teams, move members and assign team projects" },
  { id: "tasks.read", label: "View project tasks" },
  { id: "tasks.manage", label: "Assign and edit tasks" },
  { id: "submissions.read", label: "View work submissions" },
  { id: "submissions.feedback", label: "Give feedback and request changes" },
  { id: "messages.applicants", label: "Read and send applicant messages" },
  { id: "messages.interns", label: "Read and send active-intern messages" },
  { id: "notifications.read", label: "View relevant notifications" },
  { id: "certificates.read", label: "View issued certificates" },
  { id: "activity.read", label: "View and export intern portal activity (who is online, pages, actions)" },
  { id: "programs.view", label: "View internship roles and their drafts" },
  { id: "programs.edit", label: "Create internship roles and edit their drafts" },
  { id: "programs.publish", label: "Publish, archive and open internship roles to applicants" },
  { id: "media.manage", label: "Upload and manage careers images" },
  // Company workspace (/dashboard) access levels. Admins always have full access;
  // other roles get the highest level they are granted, or none.
  { id: "workspace.administrator", label: "Company workspace: administrator (all modules and live website switches)" },
  { id: "workspace.editor", label: "Company workspace: editor (content and media)" },
  { id: "workspace.recruiter", label: "Company workspace: recruiter (careers and applications)" },
  { id: "workspace.analyst", label: "Company workspace: analyst (read-only reporting)" },
] as const;
export type StaffPermission = typeof STAFF_PERMISSIONS[number]["id"];
const allowed = new Set<string>(STAFF_PERMISSIONS.map(p => p.id));
const defaults: { id: string; name: string; permissions: readonly StaffPermission[] }[] = [
  { id: "admin", name: "Admin", permissions: [] },
  { id: "manager", name: "Internship manager", permissions: ["overview.read", "projects.summary", "interns.read", "projects.read", "projects.manage", "teams.read", "teams.manage", "tasks.read", "tasks.manage", "messages.interns", "notifications.read"] },
  { id: "recruiter", name: "Recruiter", permissions: ["overview.read", "applications.read", "applications.review", "resumes.read", "messages.applicants", "notifications.read"] },
  { id: "mentor", name: "Mentor", permissions: ["overview.read", "projects.summary", "interns.read", "projects.read", "teams.read", "tasks.read", "submissions.read", "submissions.feedback", "messages.interns", "notifications.read"] },
  { id: "viewer", name: "Viewer", permissions: ["overview.read", "projects.summary"] },
];
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const id = (prefix: string) => `${prefix}-${randomUUID()}`;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const safeAccount = (row: Row) => ({ id: row._id, name: row.name, email: row.email, role: "company", staffRole: row.staffRole ?? null, disabled: row.disabled === true, sessionVersion: row.sessionVersion ?? 1, createdAt: row.createdAt, invite: row.invite ? { sentAt: row.invite.sentAt, expiresAt: row.invite.expiresAt } : null });
// `mentoring`: staff in this role work only with the interns assigned to them and can be chosen as mentors. Always on for the built-in Mentor.
const safeRole = (row: Row) => ({ id: row._id, name: row.name, permissions: row._id === "admin" ? [] : row.permissions, mentoring: row._id === "mentor" || (row._id !== "admin" && row.mentoring === true), builtin: row.builtin === true, version: row.version });
const validEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const requirePassword = (value: unknown) => { if (typeof value !== "string" || value.length < 12 || value.length > 256) throw new DomainError("INVALID_REQUEST", "Use a password between 12 and 256 characters."); return value; };
/** What each permission needs beside it. */
export const PERMISSION_NEEDS: Record<string, string[]> = {"assignments.qualify": ["applications.read"], "applications.review": ["applications.read"], "resumes.read": ["applications.read"], "projects.read": ["projects.summary", "interns.read"], "projects.manage": ["projects.read", "interns.read"], "teams.read": ["interns.read"], "teams.manage": ["teams.read", "interns.read"], "tasks.read": ["projects.read", "interns.read"], "tasks.manage": ["tasks.read"], "submissions.read": ["tasks.read"], "submissions.feedback": ["submissions.read"], "messages.applicants": ["applications.read"], "messages.interns": ["interns.read"], "interns.profiles": ["interns.read"], "interns.resumes": ["interns.read"], "activity.read": ["interns.read"], "warnings.manage": ["interns.read"], "programs.edit": ["programs.view"], "programs.publish": ["programs.edit", "programs.view"], "media.manage": ["programs.view"] };
const validatePermissions = (value: unknown): string[] => {
  if (!Array.isArray(value) || value.some(item => typeof item !== "string" || !allowed.has(item))) throw new DomainError("INVALID_REQUEST", "Choose permissions from the allowed list. Admin-only powers cannot be assigned to custom roles.");
  const result = [...new Set(value)] as string[];
  const dependencies: Record<string, string[]> = PERMISSION_NEEDS;
  for (const [permission, prerequisites] of Object.entries(dependencies)) for (const prerequisite of prerequisites) if (result.includes(permission) && !result.includes(prerequisite)) throw new DomainError("INVALID_REQUEST", `${permission} requires ${prerequisite}.`);
  return result;
};

/** Staff accounts, immutable admin powers, editable limited roles and audit. */
export function createStaffManagement({ collection, transact, client, enqueueInvite }: Options) {
  const accounts = collection("accounts"), credentials = collection("test_credentials"), roles = collection("staff_roles"), guard = collection("settings"), audit = collection("staff_audit"), events = collection("events");
  const methods = new Set(["staff.list", "staff.create", "staff.invite", "staff.resendInvite", "staff.update", "staff.resetPassword", "role.list", "role.create", "role.update", "audit.list"]);
  async function initialize() {
    await Promise.all([roles.createIndex({ nameKey: 1 }, { unique: true }), audit.createIndex({ createdAt: -1, _id: -1 }), accounts.createIndex({ role: 1, staffRole: 1, disabled: 1 })]);
    for (const role of defaults) await roles.updateOne({ _id: role.id }, { $setOnInsert: { name: role.name, nameKey: role.name.toLowerCase(), permissions: role.permissions, builtin: true, version: 1, createdAt: new Date() } }, { upsert: true });
    await roles.updateOne({ _id: "mentor" }, { $set: { mentoring: true } });
    await guard.updateOne({ _id: "staff_admin_guard" }, { $setOnInsert: { revision: 0 } }, { upsert: true });
  }
  // Other server instances can edit the same role. Always read the committed
  // permissions when resolving an account, including after a session change.
  async function resolveRole(roleId: string) {
    const role = await roles.findOne({ _id: roleId });
    return role ? safeRole(role) : null;
  }
  function requireAdmin(actor: Principal | null) {
    if (!actor) throw new DomainError("UNAUTHENTICATED", "Sign in to continue.");
    if (actor.role !== "company" || (actor as Principal & { staffRole?: string }).staffRole !== "admin") throw new DomainError("FORBIDDEN", "Internship admin access is required.");
    return actor;
  }
  async function currentAdmin(actor: Principal, session: ClientSession) {
    if (!await accounts.findOne({ _id: actor.id, role: "company", staffRole: "admin", disabled: { $ne: true }, sessionVersion: actor.sessionVersion }, { session })) throw new DomainError("FORBIDDEN", "Your admin access has changed. Sign in again.");
  }
  async function adminLock(session: ClientSession) {
    await guard.updateOne({ _id: "staff_admin_guard" }, { $inc: { revision: 1 } }, { session });
  }
  async function record(session: ClientSession, actor: Principal, action: string, targetId: string, detail: Document = {}, accountIds: string[] = []) {
    const now = new Date();
    await audit.insertOne({ _id: id("AUD"), action, actorId: actor.id, actorName: actor.name, targetId, detail, createdAt: now }, { session });
    for (let offset = 0; offset < Math.max(1, accountIds.length); offset += 500) await events.insertOne({ _id: id("EVT"), type: "staff.changed", staffAccountIds: accountIds.slice(offset, offset + 500), createdAt: now }, { session });
  }
  /** Puts an invite on the account and queues its email, in the caller's transaction. Until they accept there's no password, so nobody can sign in. */
  async function sendInvite(session: ClientSession, accountId: string, by: string) {
    if (!enqueueInvite) throw new DomainError("SERVICE_UNAVAILABLE", "Invites can't be sent from this server.");
    const sentAt = new Date(), inviteId = randomUUID();
    const invite = { id: inviteId, by, sentAt, expiresAt: new Date(sentAt.getTime() + STAFF_INVITE_HOURS * 3_600_000) };
    await accounts.updateOne({ _id: accountId }, { $set: { invite } }, { session });
    await enqueueInvite({ accountId, inviteId }, session);
    return invite;
  }
  /** The email for a queued invite; null once it's been accepted, replaced, or the account disabled. */
  async function invitation(accountId: string, inviteId: string) {
    const user = await accounts.findOne({ _id: accountId, role: "company", disabled: { $ne: true } });
    const seconds = user?.invite ? Math.floor((new Date(user.invite.expiresAt).getTime() - Date.now()) / 1000) : 0;
    if (!user || user.invite?.id !== inviteId || seconds < 60) return null;
    const role = await resolveRole(String(user.staffRole));
    return {
      accountId: user._id, version: Number(user.sessionVersion) || 1, seconds,
      notice: {
        to: String(user.email), subject: "You're invited to the Olentra internship portal",
        intro: `Hi ${text(user.name).split(/\s+/)[0] || "there"},\n\n${user.invite.by} added you to the Olentra internship portal${role ? ` as ${/^[aeiou]/i.test(role.name) ? "an" : "a"} ${role.name}` : ""}. Set your own password to sign in.`,
        items: [`Sign in with: ${user.email}`, `This link works once, for ${STAFF_INVITE_HOURS / 24} days. After that, ask for a new one.`], ctaLabel: "Set my password",
      },
    };
  }
  /** Explicit one-time migration, called only by an operator with a known address. */
  async function bootstrapFirstAdmin(email: string) {
    const normalized = text(email).toLowerCase();
    if (!validEmail(normalized)) throw new DomainError("INVALID_REQUEST", "Provide the existing internship staff email.");
    const session = client.startSession();
    try {
      await session.withTransaction(async () => {
        await adminLock(session);
        const row = await accounts.findOne({ email: normalized, role: "company", disabled: { $ne: true } }, { session });
        if (!row) throw new DomainError("NOT_FOUND", "The existing staff account was not found.");
        if (row.staffRole === "admin") return;
        if (await accounts.countDocuments({ role: "company", staffRole: "admin", disabled: { $ne: true } }, { session })) throw new DomainError("CONFLICT", "An internship admin already exists. Use the staff management page instead.");
        if (row.staffRole) throw new DomainError("CONFLICT", "The staff account already has an assigned role.");
        // Legacy records without sessionVersion previously authenticated as v1.
        // Advance them to v2 as well, so a pre-migration token cannot survive.
        await accounts.updateOne({ _id: row._id }, [{ $set: { staffRole: "admin", sessionVersion: { $add: [{ $ifNull: ["$sessionVersion", 1] }, 1] } } }], { session });
        await audit.insertOne({ _id: id("AUD"), action: "admin.bootstrap", actorId: row._id, actorName: row.name, targetId: row._id, detail: {}, createdAt: new Date() }, { session });
        await events.insertOne({ _id: id("EVT"), type: "staff.changed", staffAccountIds: [row._id], createdAt: new Date() }, { session });
      });
    } finally { await session.endSession(); }
  }
  async function execute(method: string, params: Record<string, any>, actor: Principal | null, key = ""): Promise<any> {
    const admin = requireAdmin(actor);
    if (method === "role.list") return { roles: (await roles.find({}).sort({ builtin: -1, name: 1 }).toArray()).map(safeRole), permissions: STAFF_PERMISSIONS };
    if (method === "staff.list") {
      const page = Math.max(1, Math.min(100000, Math.floor(Number(params.page) || 1))), pageSize = Math.max(1, Math.min(100, Math.floor(Number(params.pageSize) || 20)));
      const filter = { role: "company" };
      const [rows, total] = await Promise.all([accounts.find(filter).sort({ name: 1, _id: 1 }).skip((page - 1) * pageSize).limit(pageSize).toArray(), accounts.countDocuments(filter)]);
      return { items: rows.map(safeAccount), total, page, pageSize };
    }
    if (method === "audit.list") {
      const page = Math.max(1, Math.min(100000, Math.floor(Number(params.page) || 1))), pageSize = Math.max(1, Math.min(100, Math.floor(Number(params.pageSize) || 20)));
      // Optional area filter: "staff" (accounts and roles) or "applications" (decisions).
      const area = typeof params.area === "string" && Object.hasOwn(AUDIT_AREAS, params.area) ? params.area as AuditArea : null;
      const filter = area ? { action: { $regex: AUDIT_AREAS[area] } } : {};
      const [rows, total] = await Promise.all([audit.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * pageSize).limit(pageSize).toArray(), audit.countDocuments(filter)]);
      return { items: rows.map(({ _id, ...row }) => ({ id: _id, ...row })), total, page, pageSize };
    }
    if (method === "role.create" || method === "role.update") {
      const roleId = method === "role.create" ? id("ROLE") : text(params.id);
      const name = text(params.name), permissions = validatePermissions(params.permissions);
      // A mentor role: its staff see only the interns assigned to them. The built-in Mentor always is one.
      const mentoring = roleId === "mentor" || params.mentoring === true;
      if (!name || name.length > 100) throw new DomainError("INVALID_REQUEST", "Enter a role name of up to 100 characters.");
      if (roleId === "admin") throw new DomainError("FORBIDDEN", "The admin role cannot be edited.");
      const expectedVersion = Number(params.expectedVersion);
      if (method === "role.update" && !Number.isSafeInteger(expectedVersion)) throw new DomainError("INVALID_REQUEST", "Refresh the role before editing it.");
      // A generated ID is deliberately excluded from the request fingerprint, so retries remain idempotent.
      return transact(key, admin, { method, params }, async session => {
        await adminLock(session);
        await currentAdmin(admin, session);
        if (method === "role.create") {
          const role: Row = { _id: roleId, name, nameKey: name.toLowerCase(), permissions, mentoring, builtin: false, version: 1, createdAt: new Date() };
          await roles.insertOne(role, { session });
          await record(session, admin, "role.created", roleId, { name, permissions, mentoring });
          return safeRole(role);
        }
        const updated = await roles.findOneAndUpdate({ _id: roleId, version: expectedVersion }, { $set: { name, nameKey: name.toLowerCase(), permissions, mentoring, updatedAt: new Date() }, $inc: { version: 1 } }, { session, returnDocument: "after" });
        if (!updated) throw new DomainError("CONFLICT", "The role changed or no longer exists. Refresh and try again.");
        const members = await accounts.find({ role: "company", staffRole: roleId }, { session }).project({ _id: 1 }).toArray();
        await accounts.updateMany({ role: "company", staffRole: roleId }, [{ $set: { sessionVersion: { $add: [{ $ifNull: ["$sessionVersion", 1] }, 1] } } }], { session });
        await record(session, admin, "role.updated", roleId, { name, permissions, mentoring }, members.map(row => row._id));
        return safeRole(updated);
      });
    }
    if (method === "staff.create") {
      const name = text(params.name), email = text(params.email).toLowerCase(), staffRole = text(params.staffRole), password = requirePassword(params.password);
      if (!name || name.length > 120 || email.length > 254 || !validEmail(email)) throw new DomainError("INVALID_REQUEST", "Enter a valid name and email.");
      const passwordHash = await Bun.password.hash(password, { algorithm: "argon2id" });
      return transact(key, admin, { method, name, email, staffRole, passwordDigest: digest(password) }, async session => {
        await adminLock(session);
        await currentAdmin(admin, session);
        if (!await roles.findOne({ _id: staffRole }, { session })) throw new DomainError("INVALID_REQUEST", "Choose an existing staff role.");
        const user: Row = { _id: id("ACC"), role: "company", staffRole, name, email, applicationId: null, sessionVersion: 1, disabled: false, createdAt: new Date() };
        await accounts.insertOne(user, { session });
        await credentials.insertOne({ _id: user._id, userId: user._id, passwordHash, createdAt: new Date() }, { session });
        await record(session, admin, "staff.created", user._id, { name, email, staffRole }, [user._id]);
        return safeAccount(user);
      });
    }
    if (method === "staff.invite") {
      const name = text(params.name), email = text(params.email).toLowerCase(), staffRole = text(params.staffRole) || "mentor";
      if (!name || name.length > 120 || email.length > 254 || !validEmail(email)) throw new DomainError("INVALID_REQUEST", "Enter a valid name and email.");
      return transact(key, admin, { method, name, email, staffRole }, async session => {
        await adminLock(session);
        await currentAdmin(admin, session);
        if (!await roles.findOne({ _id: staffRole }, { session })) throw new DomainError("INVALID_REQUEST", "Choose an existing staff role.");
        if (await accounts.findOne({ email }, { session })) throw new DomainError("CONFLICT", "There's already an account with this email.");
        const user: Row = { _id: id("ACC"), role: "company", staffRole, name, email, applicationId: null, sessionVersion: 1, disabled: false, createdAt: new Date() };
        await accounts.insertOne(user, { session });
        const invite = await sendInvite(session, user._id, admin.name);
        await record(session, admin, "staff.invited", user._id, { name, email, staffRole }, [user._id]);
        return safeAccount({ ...user, invite });
      });
    }
    if (method === "staff.resendInvite") {
      const accountId = text(params.id);
      return transact(key, admin, { method, accountId }, async session => {
        await adminLock(session);
        await currentAdmin(admin, session);
        const user = await accounts.findOne({ _id: accountId, role: "company" }, { session });
        if (!user) throw new DomainError("NOT_FOUND", "Staff account not found.");
        if (!user.invite) throw new DomainError("CONFLICT", `${user.name} has already set a password.`);
        if (user.disabled) throw new DomainError("CONFLICT", "Reactivate this account before sending an invite.");
        // Links already sent stop working.
        const version = (Number(user.sessionVersion) || 1) + 1;
        await accounts.updateOne({ _id: accountId }, { $set: { sessionVersion: version } }, { session });
        const invite = await sendInvite(session, accountId, admin.name);
        await record(session, admin, "staff.inviteResent", accountId, { name: user.name }, [accountId]);
        return safeAccount({ ...user, sessionVersion: version, invite });
      });
    }
    if (method === "staff.update") {
      const accountId = text(params.id), role = params.staffRole === undefined ? undefined : text(params.staffRole), disabled = params.disabled;
      if (!accountId || (role === undefined && disabled === undefined) || (disabled !== undefined && typeof disabled !== "boolean")) throw new DomainError("INVALID_REQUEST", "Choose a staff account and a valid change.");
      return transact(key, admin, { method, params }, async session => {
        // Every membership update takes the same lock before reading the last-admin state.
        await adminLock(session);
        await currentAdmin(admin, session);
        const user = await accounts.findOne({ _id: accountId, role: "company" }, { session });
        if (!user) throw new DomainError("NOT_FOUND", "Staff account not found.");
        if (role !== undefined && !await roles.findOne({ _id: role }, { session })) throw new DomainError("INVALID_REQUEST", "Choose an existing staff role.");
        const nextRole = role ?? user.staffRole, nextDisabled = disabled ?? (user.disabled === true);
        if (user.staffRole === "admin" && user.disabled !== true && (nextRole !== "admin" || nextDisabled)) {
          if (await accounts.countDocuments({ role: "company", staffRole: "admin", disabled: { $ne: true } }, { session }) <= 1) throw new DomainError("CONFLICT", "At least one active internship admin is required.");
        }
        const changed = await accounts.findOneAndUpdate({ _id: accountId, role: "company" }, [{ $set: { staffRole: nextRole, disabled: nextDisabled, updatedAt: new Date(), sessionVersion: { $add: [{ $ifNull: ["$sessionVersion", 1] }, 1] } } }], { session, returnDocument: "after" });
        await record(session, admin, "staff.updated", accountId, { staffRole: nextRole, disabled: nextDisabled }, [accountId]);
        // The change stopped an unused invite's link from working: send one that matches.
        const invite = user.invite && !nextDisabled ? await sendInvite(session, accountId, admin.name) : changed!.invite;
        return safeAccount({ ...changed!, invite });
      });
    }
    if (method === "staff.resetPassword") {
      const accountId = text(params.id), password = requirePassword(params.password);
      if (!accountId) throw new DomainError("INVALID_REQUEST", "Choose a staff account.");
      const passwordHash = await Bun.password.hash(password, { algorithm: "argon2id" });
      return transact(key, admin, { method, accountId, passwordDigest: digest(password) }, async session => {
        await adminLock(session);
        await currentAdmin(admin, session);
        const user = await accounts.findOneAndUpdate({ _id: accountId, role: "company" }, [{ $set: { sessionVersion: { $add: [{ $ifNull: ["$sessionVersion", 1] }, 1] } } }, { $unset: "invite" }], { session, returnDocument: "after" });
        if (!user) throw new DomainError("NOT_FOUND", "Staff account not found.");
        await credentials.updateOne({ userId: accountId }, { $set: { passwordHash, updatedAt: new Date() } }, { session, upsert: true });
        await record(session, admin, "staff.passwordReset", accountId, {}, [accountId]);
        return { id: accountId };
      });
    }
    throw new DomainError("NOT_IMPLEMENTED", "This internship action is not available yet.");
  }
  return { initialize, supports: (method: string) => methods.has(method), execute, resolveRole, invitation, bootstrapFirstAdmin };
}
