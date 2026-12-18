import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import { id } from "../../shared/ids";
import type { Principal } from "../../shared/principal";
import { can, isAdmin, requirePermission } from "../access/policy";
import { isMentoring } from "../access/mentor-scope";
import { auditEvent } from "../audit/decision-audit";
import { addDays, istDate, istDayStart, istHour, isWorkingDay, RUN_HOUR_IST } from "../warnings/policy";
import type { Assignments, AutomationMode, AutomationSetting } from "./assignments.service";

/**
 * Project library automation (docs/agent-portal-connection.md): a sweep every 15 minutes finds
 * interns who need work (new joiners from their start day, interns whose project is finished, anyone
 * idle) and assigns the best approved library project when the match is strong enough; weaker
 * matches wait for staff. A daily summary tells admins and managers what happened and what needs
 * them. Ships switched off: nothing is assigned until an admin turns it on and picks whose name it
 * runs under.
 */
type Row = Document & { _id: string };
type Transact = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession | undefined) => Promise<T>) => Promise<T>;

export const AUTOMATION_METHODS = new Set(["automation.get", "automation.save", "automation.runNow", "automation.staffOptions"]);
export const AUTOMATION_MODES: AutomationMode[] = ["off", "suggest", "auto", "all"];
/** What the run-as account needs (or admin): the same as approving library assignments by hand. */
export const RUN_AS_PERMISSIONS = ["projects.read", "projects.manage", "tasks.read", "tasks.manage", "interns.read"];
const SETTINGS_ID = "projectLibrary", LOCK_MS = 10 * 60_000, MAX_SWEEP = 100;

export type AutomationSettings = { enabled: boolean; runAs: string | null; defaults: AutomationSetting; roles: Record<string, AutomationSetting>; summary: boolean; maxPerSweep: number };
export const DEFAULT_AUTOMATION: AutomationSettings = { enabled: false, runAs: null, defaults: { mode: "auto", threshold: 75 }, roles: {}, summary: true, maxPerSweep: 50 };

const isMode = (value: unknown): value is AutomationMode => typeof value === "string" && (AUTOMATION_MODES as string[]).includes(value);
const isThreshold = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100;
const settingOf = (value: any, fallback: AutomationSetting): AutomationSetting => ({ mode: isMode(value?.mode) ? value.mode : fallback.mode, threshold: isThreshold(value?.threshold) ? value.threshold : fallback.threshold });

/** The stored settings with defaults for anything missing or out of range. */
export function normalizeAutomation(row: Record<string, any> | null | undefined): AutomationSettings {
  const defaults = settingOf(row?.defaults, DEFAULT_AUTOMATION.defaults);
  const roles: Record<string, AutomationSetting> = {};
  for (const [programId, value] of Object.entries(row?.roles && typeof row.roles === "object" ? row.roles : {})) if (isMode((value as any)?.mode)) roles[programId] = settingOf(value, defaults);
  return {
    enabled: row?.enabled === true, runAs: typeof row?.runAs === "string" && row.runAs ? row.runAs : null, defaults, roles,
    summary: row?.summary !== false, maxPerSweep: Number.isInteger(row?.maxPerSweep) && row!.maxPerSweep >= 1 && row!.maxPerSweep <= MAX_SWEEP ? row!.maxPerSweep : DEFAULT_AUTOMATION.maxPerSweep,
  };
}

/** An admin's edit: refuses anything malformed or out of range instead of quietly changing it. */
export function validateAutomationInput(input: Record<string, any>, current: AutomationSettings, programIds: string[]): AutomationSettings {
  const bad = (message: string): never => { throw new DomainError("INVALID_REQUEST", message); };
  if (!input || typeof input !== "object" || Array.isArray(input)) bad("Send the automation settings.");
  const next: AutomationSettings = structuredClone(current);
  if (input.enabled !== undefined) { if (typeof input.enabled !== "boolean") bad("enabled: use true or false."); next.enabled = input.enabled; }
  if (input.runAs !== undefined) { if (input.runAs !== null && (typeof input.runAs !== "string" || !/^[\w-]{1,80}$/.test(input.runAs))) bad("runAs: choose a staff member."); next.runAs = input.runAs; }
  const readSetting = (value: any, where: string): AutomationSetting => {
    if (!value || typeof value !== "object") bad(`${where}: choose a mode and a threshold.`);
    if (!isMode(value.mode)) bad(`${where}.mode: use off, suggest, auto or all.`);
    if (!isThreshold(value.threshold)) bad(`${where}.threshold: use a whole number from 0 to 100.`);
    return { mode: value.mode, threshold: value.threshold };
  };
  if (input.defaults !== undefined) next.defaults = readSetting(input.defaults, "defaults");
  if (input.roles !== undefined) {
    if (!input.roles || typeof input.roles !== "object" || Array.isArray(input.roles)) bad("roles: send an object of role settings.");
    const roles: Record<string, AutomationSetting> = {};
    for (const [programId, value] of Object.entries(input.roles)) {
      if (!programIds.includes(programId)) bad(`roles: "${programId}" isn't an internship role.`);
      if (value !== null) roles[programId] = readSetting(value, `roles.${programId}`);
    }
    next.roles = roles;
  }
  if (input.summary !== undefined) { if (typeof input.summary !== "boolean") bad("summary: use true or false."); next.summary = input.summary; }
  if (input.maxPerSweep !== undefined) { if (!Number.isInteger(input.maxPerSweep) || input.maxPerSweep < 1 || input.maxPerSweep > MAX_SWEEP) bad(`maxPerSweep: use 1 to ${MAX_SWEEP}.`); next.maxPerSweep = input.maxPerSweep; }
  if (next.enabled && !next.runAs) bad("Choose whose name automation assigns projects under before turning it on.");
  return next;
}

/** When the next daily summary goes out: 10:00 IST on the next working day it hasn't gone out yet. */
export function nextSummaryAt(at: Date, lastDay: string | null) {
  let day = istDate(at);
  if (lastDay === day || !isWorkingDay(day, false)) day = addDays(day, 1);
  while (!isWorkingDay(day, false)) day = addDays(day, 1);
  return new Date(Math.max(Date.parse(istDayStart(day)) + RUN_HOUR_IST * 3_600_000, at.getTime())).toISOString();
}

export type SweepOutcome = {
  status: "off" | "busy" | "paused" | "done";
  at?: Date; trigger?: "job" | "manual"; needWork?: number; assigned?: number; skipped?: number; belowThreshold?: number; suggestOnly?: number;
  noMatch?: number; deferred?: number; off?: number; paused?: string | null;
};

export function createAutomation({ collection, transact, assignments, account, notice, now = () => new Date() }: {
  collection: (name: string) => Collection<Row>; transact: Transact; assignments: Assignments; account: (userId: string) => Promise<Principal | null>;
  /** Queues a plain staff email (the outbox's "notice" type). */
  notice: (payload: Record<string, string>) => Promise<unknown>;
  now?: () => Date;
}) {
  const settings = collection("settings"), accounts = collection("accounts"), programs = collection("programs"), libraryRows = collection("project_library");
  const audit = collection("staff_audit"), events = collection("events");

  async function initialize() {
    // Created once, so the daily summary's compare-and-set always has a document to update.
    await settings.updateOne({ _id: SETTINGS_ID }, { $setOnInsert: { enabled: false, createdAt: now() } }, { upsert: true });
  }
  const read = async () => { const row = await settings.findOne({ _id: SETTINGS_ID }); return { row: row ?? ({} as Row), config: normalizeAutomation(row) }; };
  const settingFor = (config: AutomationSettings) => (programId: string) => config.roles[programId] ?? config.defaults;
  const changed = () => events.insertOne({ _id: id("EVT"), type: "projectLibrary.changed", applicationIds: [], createdAt: now() });
  const qualifies = (actor: Principal) => isAdmin(actor) || RUN_AS_PERMISSIONS.every(permission => can(actor, permission));

  /** The account automation acts as, if it can still assign projects (active, not a test or mentor account, enough permissions). */
  async function runAsCheck(userId: string | null): Promise<{ actor: Principal; why: null } | { actor: null; why: string }> {
    if (!userId) return { actor: null, why: "No one is chosen to assign projects under." };
    const row = await accounts.findOne({ _id: userId }, { projection: { name: 1, testAccount: 1, staffRole: 1 } });
    const resolved = row && row.testAccount !== true ? await account(userId) : null, actor = resolved && !isMentoring(resolved) ? resolved : null;
    if (!actor || actor.role !== "company" || !qualifies(actor)) return { actor: null, why: `${String(row?.name || "The chosen staff member")} can no longer assign projects.` };
    return { actor, why: null };
  }

  /** Active, real staff who could be the run-as account. */
  async function staffOptions() {
    const rows = await accounts.find({ role: "company", disabled: { $ne: true }, testAccount: { $ne: true } }, { projection: { name: 1, email: 1, staffRole: 1 } }).limit(500).toArray();
    const options: { id: string; name: string; email: string; role: string }[] = [];
    for (const row of rows) {
      // Mentors only see their own interns, so they can't run assignments for everyone.
      const actor = await account(row._id);
      if (actor && actor.role === "company" && !isMentoring(actor) && qualifies(actor)) options.push({ id: row._id, name: actor.name, email: actor.email, role: String(actor.staffRole || "") });
    }
    return options.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Staff who get the daily summary: admins, and roles that can manage projects and tasks. */
  async function summaryRecipients() {
    const rows = await accounts.find({ role: "company", disabled: { $ne: true }, testAccount: { $ne: true } }, { projection: { _id: 1 } }).limit(500).toArray();
    const recipients: { email: string; name: string }[] = [];
    for (const row of rows) {
      const actor = await account(row._id);
      if (actor?.role === "company" && actor.email && (isAdmin(actor) || (can(actor, "projects.manage") && can(actor, "tasks.manage")))) recipients.push({ email: actor.email, name: actor.name });
    }
    return recipients;
  }

  /**
   * One sweep: who needs work, and the assignments automation may start. A lock on the settings
   * document keeps the job and "Run now" from overlapping.
   */
  async function sweep(trigger: "job" | "manual"): Promise<SweepOutcome> {
    const { config } = await read();
    if (!config.enabled) return { status: "off" };
    const owner = id("SWP"), at = now();
    const locked = await settings.updateOne(
      { _id: SETTINGS_ID, $or: [{ sweepLockUntil: { $exists: false } }, { sweepLockUntil: { $lt: at } }] },
      { $set: { sweepLockUntil: new Date(at.getTime() + LOCK_MS), sweepLockOwner: owner } },
    );
    if (!locked.matchedCount) return { status: "busy" };
    try {
      const check = await runAsCheck(config.runAs);
      if (!check.actor) {
        const lastSweep = { at, trigger, needWork: 0, assigned: 0, skipped: 0, belowThreshold: 0, suggestOnly: 0, noMatch: 0, deferred: 0, off: 0, paused: check.why };
        await settings.updateOne({ _id: SETTINGS_ID }, { $set: { lastSweep } });
        if (trigger === "manual") await changed();
        return { status: "paused", ...lastSweep };
      }
      const plan = await assignments.automaticPlan({ settingFor: settingFor(config), max: config.maxPerSweep });
      const approved = await assignments.approveAutomatic(plan.assign, check.actor);
      const lastSweep = {
        at, trigger, needWork: plan.needWork, assigned: approved.started, skipped: approved.skipped,
        belowThreshold: plan.decide.filter(row => row.why === "below").length, suggestOnly: plan.decide.filter(row => row.why === "suggest").length,
        noMatch: plan.unmatched, deferred: plan.deferred, off: plan.off, paused: null,
      };
      await settings.updateOne({ _id: SETTINGS_ID }, { $set: { lastSweep } });
      if (trigger === "manual" && !approved.started) await changed();
      return { status: "done", ...lastSweep };
    } finally {
      await settings.updateOne({ _id: SETTINGS_ID, sweepLockOwner: owner }, { $set: { sweepLockUntil: new Date(0) } });
    }
  }

  /** The daily summary for staff, once per working day after 10:00 IST (even while automation is off). */
  async function summary(): Promise<{ sent: number } | null> {
    const at = now(), day = istDate(at);
    if (!isWorkingDay(day, false) || istHour(at) < RUN_HOUR_IST) return null;
    const { row, config } = await read();
    if (!config.summary || row.lastSummaryDay === day) return null;
    const claimed = await settings.updateOne({ _id: SETTINGS_ID, lastSummaryDay: { $ne: day } }, { $set: { lastSummaryDay: day, lastSummaryAt: at } });
    if (!claimed.matchedCount) return null;
    const since = row.lastSummaryAt ? new Date(row.lastSummaryAt) : new Date(at.getTime() - 86_400_000);
    const [recent, plan, pendingReview] = await Promise.all([
      assignments.automaticSince(since),
      // Off: every suggestion needs a decision. On: as the sweep sees it (max 0, so nothing is assigned here).
      assignments.automaticPlan({ settingFor: config.enabled ? settingFor(config) : () => ({ mode: "suggest", threshold: 0 }), max: 0 }),
      libraryRows.countDocuments({ status: "pending", scope: "real" }),
    ]);
    const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
    const items: string[] = [];
    if (recent.count) items.push(`${plural(recent.count, "project")} assigned automatically since the last summary.`, ...recent.lines.map(line => `Assigned: ${line}`));
    if (recent.count > recent.lines.length) items.push(`…and ${recent.count - recent.lines.length} more in History.`);
    if (plan.deferred) items.push(`${plural(plan.deferred, "intern")} will get a project automatically at the next sweep.`);
    const below = plan.decide.filter(entry => entry.why === "below").length, suggestOnly = plan.decide.length - below;
    if (plan.decide.length) items.push(`${plural(plan.decide.length, "intern")} without work ${plan.decide.length === 1 ? "needs" : "need"} your decision in the Assign tab${config.enabled ? ` (${below} below the automatic threshold, ${suggestOnly} in roles set to suggest only)` : ""}.`);
    if (plan.unmatched) items.push(`${plural(plan.unmatched, "intern")} without work ${plan.unmatched === 1 ? "has" : "have"} no suitable library project${plan.gaps.skills.length ? `; most common skills: ${plan.gaps.skills.slice(0, 5).map(skill => skill.name).join(", ")}` : ""}.`);
    if (pendingReview) items.push(`${plural(pendingReview, "library project")} waiting for review.`);
    if (recent.stuck) items.push(`${plural(recent.stuck, "automatic assignment")} stopped with an error. Open History to retry or take over.`);
    const paused = config.enabled ? (row.lastSweep?.paused as string | null | undefined) : null;
    if (paused) items.push(`Automation is paused: ${paused} An admin can choose someone else in the Automation tab.`);
    if (!items.length) return { sent: 0 };
    const recipients = await summaryRecipients();
    for (const recipient of recipients) {
      const first = recipient.name.trim().split(/\s+/)[0] || "there";
      await notice({
        to: recipient.email, subject: `Project library summary · ${day}`, intro: `Hi ${first},\n\nHere is today's summary of intern projects${config.enabled ? "" : " (automatic assignment is off)"}.`,
        items: items.join("\n"), ctaLabel: "Open the project library", ctaPath: "/intern/dashboard/project-library", quiet: "1",
      });
    }
    return { sent: recipients.length };
  }

  /** The background job: a sweep (when on), then the summary (when due). */
  async function tick() {
    const swept = await sweep("job");
    const summarized = await summary();
    return { swept: swept.status, assigned: swept.assigned ?? 0, summary: summarized?.sent ?? null };
  }

  async function view(actor: Principal) {
    const { row, config } = await read(), at = now();
    const [roleRows, runAsRow] = await Promise.all([
      programs.find({}, { projection: { name: 1, status: 1 } }).limit(200).toArray(),
      config.runAs ? accounts.findOne({ _id: config.runAs }, { projection: { name: 1, email: 1 } }) : Promise.resolve(null),
    ]);
    return {
      enabled: config.enabled, runAs: config.runAs ? { id: config.runAs, name: String(runAsRow?.name || "Removed account") } : null,
      defaults: config.defaults, summary: config.summary, maxPerSweep: config.maxPerSweep,
      roles: roleRows.map(role => ({ id: role._id, name: String(role.name || role._id), status: String(role.status || ""), override: config.roles[role._id] ?? null, effective: config.roles[role._id] ?? config.defaults }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      lastSweep: row.lastSweep ?? null, lastSummaryDay: row.lastSummaryDay ?? null, nextSummaryAt: config.summary ? nextSummaryAt(at, row.lastSummaryDay ?? null) : null,
      canEdit: isAdmin(actor),
    };
  }

  async function save(p: Record<string, any>, actor: Principal, key: string) {
    const { config } = await read();
    const programIds = (await programs.find({}, { projection: { _id: 1 } }).limit(200).toArray()).map(row => row._id);
    const next = validateAutomationInput(p.settings ?? {}, config, programIds);
    if (next.enabled) {
      const check = await runAsCheck(next.runAs);
      if (!check.actor) throw new DomainError("INVALID_REQUEST", `${check.why} Choose an admin, or a staff member who can manage projects and tasks.`);
    }
    await transact(key, actor, { method: "automation.save", settings: next }, async session => {
      await settings.updateOne({ _id: SETTINGS_ID }, { $set: { ...next, updatedAt: now(), updatedBy: actor.id } }, { upsert: true, ...(session ? { session } : {}) });
      return { saved: true };
    });
    await auditEvent(audit, actor, "automation.saved", SETTINGS_ID, {
      enabled: next.enabled, runAs: next.runAs, defaults: next.defaults, roleOverrides: Object.keys(next.roles).length, summary: next.summary, maxPerSweep: next.maxPerSweep,
      ...(config.enabled !== next.enabled ? { switched: next.enabled ? "on" : "off" } : {}),
    });
    await changed();
    return view(actor);
  }

  async function execute(method: string, p: Record<string, any>, actor: Principal | null, key = "") {
    if (actor?.role !== "company") throw new DomainError("FORBIDDEN", "Company access is required.");
    if (method === "automation.get") { requirePermission(actor, "projects.read"); return view(actor); }
    if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an admin can change project automation.");
    if (method === "automation.save") return save(p, actor, key);
    if (method === "automation.staffOptions") return { items: await staffOptions() };
    if (method === "automation.runNow") {
      const outcome = await sweep("manual");
      await auditEvent(audit, actor, "automation.ranNow", SETTINGS_ID, { status: outcome.status, assigned: outcome.assigned ?? 0 });
      return outcome;
    }
    throw new DomainError("NOT_IMPLEMENTED", "This automation action is not available.");
  }

  return { initialize, supports: (method: string) => AUTOMATION_METHODS.has(method), execute, tick, sweep, summary };
}
export type Automation = ReturnType<typeof createAutomation>;
