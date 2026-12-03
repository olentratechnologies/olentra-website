import type { Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { emailValue, id, stringValue } from "../../shared/ids";
import { dataScope, rowInScope } from "../../shared/test-scope";
import { isAdmin } from "../access/policy";
import { stillInterning } from "../lifecycle/still-interning";
import { SLACK_SCOPES, SlackError, TOKEN_ERRORS, memberName, slackMember, type SlackClient, type SlackMember } from "./slack-client";
import { HANDLED_EVENT_TYPES, SLACK_EVENTS_PATH, type SlackEventDelivery } from "./slack-webhook";
import { createSlackChannels } from "./slack-channels";

type Row = Document & { _id: string };
type Logger = { warn: (message: string, fields?: Record<string, unknown>) => void };

/**
 * - should_deactivate: the internship ended (or they withdrew) and the Slack account is still active.
 *   Slack's Pro plan has no API for deactivating people, so an admin does it in Slack.
 * - not_in_slack: should be in Slack, and no Slack account has been found for them yet.
 * - deactivated: their Slack account is deactivated (a warning while they're still interning).
 * - in_slack: should be in Slack, and is.
 */
export type SlackStatus = "should_deactivate" | "not_in_slack" | "deactivated" | "in_slack";
export const SLACK_STATUSES: SlackStatus[] = ["should_deactivate", "not_in_slack", "deactivated", "in_slack"];
/** Shown first: what needs the admin, then the rest. */
const STATUS_ORDER: Record<SlackStatus, number> = { should_deactivate: 0, not_in_slack: 1, deactivated: 2, in_slack: 3 };
/** Slack's member list is read again when the saved copy is older than this. */
export const MEMBERS_MAX_AGE_MS = 10 * 60_000;
/** The token, workspace, scopes and plan are checked again after this long. */
export const WORKSPACE_MAX_AGE_MS = 60 * 60_000;
/** At most this many stored events are applied per sync. */
const EVENT_BATCH = 500;
/** Unmatched members returned at once (searching narrows it down). */
const MAX_UNMATCHED = 200;
const SYNC_ACTOR = { id: "slack", name: "Slack sync" };
const SLACK_USER_ID = /^[UW][A-Z0-9]{2,}$/;
type UnmatchedKind = "unknown" | "staff" | "ignored";
const UNMATCHED_KINDS: UnmatchedKind[] = ["unknown", "staff", "ignored"];

/** Stored on the application, like githubAccount. Who linked it (when by hand) is in the staff audit. */
export type SlackAccount = { id: string; email: string | null; name: string; linkedOn: Date; linkedBy: "email" | "staff"; deactivatedOn?: Date };

export type SlackItem = {
  applicationId: string;
  name: string;
  email: string;
  program: string;
  scheduleId: string;
  batch: string;
  startOn: string | null;
  internStatus: string | null;
  /** Accepted an offer and still interning: should be in Slack. */
  eligible: boolean;
  status: SlackStatus;
  slack: { id: string; name: string; email: string | null; linkedBy: "email" | "staff"; linkedOn: string | null; deactivated: boolean } | null;
  /** Channels and user groups from access rules and by hand: how many they should be in, are in, wait for, and failed. */
  access: { wanted: number; done: number; waiting: number; problems: number } | null;
};

const text = (value: unknown) => (typeof value === "string" ? value : "");
const iso = (value: unknown) => (value instanceof Date ? value.toISOString() : null);
const message = (error: unknown) => String((error as Error)?.message || error).slice(0, 400);
const isSlackId = (value: string) => SLACK_USER_ID.test(value);
/** Words of a name, for suggesting who an unmatched Slack member might be (never for linking on its own). */
const nameTokens = (value: string) => value.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9]+/).filter(token => token.length >= 3);

function accountOf(app: Row): SlackAccount | null {
  const account = app.slackAccount;
  return account && typeof account === "object" && typeof account.id === "string" && account.id ? account as SlackAccount : null;
}

type Person = { app: Row; offer: Row | undefined; intern: Row | undefined; email: string; eligible: boolean; account: SlackAccount | null };

/**
 * Slack membership for interns (phase 1: see who's in Slack). Slack is the source of truth for who
 * is in the workspace: a copy of its member list is kept in `slack_state` and matched to applications
 * by email, and the link is stored on the application (`slackAccount`). Events Slack sends (someone
 * joined, a profile changed) are stored in `slack_events` and applied by the sync, which also runs
 * every two minutes as a background job. The portal never reads Slack messages.
 */
export function createSlackAccess({ collection, slack, teamId = null, now = Date.now, logger = console, nudgeDelayMs = 1500 }: {
  collection: (name: string) => Collection<Row>;
  slack: SlackClient | null;
  /** SLACK_TEAM_ID: a token for any other workspace is refused. */
  teamId?: string | null;
  now?: () => number;
  logger?: Logger;
  /** How soon a stored event is applied; null leaves it to the next sync (tests). */
  nudgeDelayMs?: number | null;
}) {
  const state = collection("slack_state"), events = collection("slack_events"), audit = collection("staff_audit");
  const applications = collection("applications"), offers = collection("offers"), interns = collection("interns"), accounts = collection("accounts");
  const methods = new Set(["slack.overview", "slack.list", "slack.unmatched", "slack.sync", "slack.link", "slack.unlink", "slack.ignore"]);
  let syncing: Promise<SyncResult> | null = null;
  let nudgeTimer: ReturnType<typeof setTimeout> | null = null;
  type SyncResult = { syncedAt: string | null; members: number; linked: number; access: Awaited<ReturnType<typeof channels.apply>> | null };
  // Phase 2: access rules, channels and user groups.
  const channels = createSlackChannels({ collection, slack, now, logger, people, record, nudge: () => nudge() });

  async function initialize() {
    await Promise.all([
      channels.initialize(),
      events.createIndex({ receivedAt: 1 }, { expireAfterSeconds: 30 * 86400 }),
      events.createIndex({ status: 1, receivedAt: 1 }),
      applications.createIndex({ "slackAccount.id": 1 }, { partialFilterExpression: { "slackAccount.id": { $type: "string" } } }),
    ]);
  }

  function requireSlack() {
    if (!slack) throw new DomainError("SERVICE_UNAVAILABLE", "Slack isn't connected yet. Set SLACK_ENABLED, SLACK_BOT_TOKEN and SLACK_SIGNING_SECRET on the server (see docs/slack-integration.md).");
    return slack;
  }
  const slackFailure = (error: unknown) => new DomainError("SERVICE_UNAVAILABLE", error instanceof SlackError ? error.message : "Slack couldn't be reached. Try again in a minute.");

  async function record(actor: { id: string; name: string }, action: string, targetId: string, detail: Document = {}) {
    await audit.insertOne({ _id: id("AUD"), action, actorId: actor.id, actorName: actor.name, targetId, detail, createdAt: new Date(now()) });
  }

  async function readMembers() {
    const row = await state.findOne({ _id: "members" });
    return {
      members: (Array.isArray(row?.members) ? row!.members : []) as SlackMember[],
      syncedAt: row?.syncedAt instanceof Date ? row.syncedAt : null,
      error: text(row?.error) || null,
      failedAt: row?.failedAt instanceof Date ? row.failedAt : null,
    };
  }

  /** Everyone who accepted an offer (the same people Quidlo manages), plus anyone already linked to Slack. */
  async function people(): Promise<Person[]> {
    const [offerRows, linkedRows] = await Promise.all([
      offers.find({ status: { $in: ["Accepted", "Withdrawn"] } }, { projection: { applicationId: 1, status: 1, startOn: 1 } }).limit(20_000).toArray(),
      applications.find({ "slackAccount.id": { $type: "string" } }, { projection: { _id: 1 } }).limit(20_000).toArray(),
    ]);
    const ids = [...new Set([...offerRows.map(row => text(row.applicationId)), ...linkedRows.map(row => row._id)].filter(Boolean))];
    if (!ids.length) return [];
    const [appRows, internRows] = await Promise.all([
      applications.find({ _id: { $in: ids } }, { projection: { name: 1, email: 1, schedule: 1, status: 1, program: 1, programId: 1, batch: 1, test: 1, slackAccount: 1, slackUnlinked: 1 } }).toArray(),
      interns.find({ applicationId: { $in: ids } }, { projection: { applicationId: 1, status: 1, startOn: 1, batch: 1 } }).toArray(),
    ]);
    const offerBy = new Map(offerRows.map(row => [text(row.applicationId), row]));
    const internBy = new Map(internRows.map(row => [text(row.applicationId), row]));
    return appRows.map(app => {
      const offer = offerBy.get(app._id), intern = internBy.get(app._id);
      return { app, offer, intern, email: emailValue(app.email), eligible: stillInterning({ offer, application: app, intern }), account: accountOf(app) };
    });
  }

  /** Slack IDs linked to an application, with the emails of the people they're linked to. */
  function linkedOwners(everyone: Person[]) {
    const owners = new Map<string, Set<string>>();
    for (const person of everyone) if (person.account) owners.set(person.account.id, (owners.get(person.account.id) || new Set()).add(person.email));
    return owners;
  }

  /** The token's workspace, bot, scopes and whether the plan has user groups. Re-checked hourly, or at once after a failure. */
  async function checkWorkspace(client: SlackClient, force: boolean) {
    const current = await state.findOne({ _id: "workspace" });
    if (!force && !current?.error && current?.checkedAt instanceof Date && now() - current.checkedAt.getTime() < WORKSPACE_MAX_AGE_MS) return current;
    const at = new Date(now());
    let auth: Awaited<ReturnType<SlackClient["authTest"]>>;
    try { auth = await client.authTest(); }
    catch (error) {
      await state.updateOne({ _id: "workspace" }, { $set: { error: error instanceof SlackError ? error.code : "unreachable", errorMessage: message(error), failedAt: at } }, { upsert: true });
      throw error;
    }
    if (teamId && auth.teamId !== teamId) {
      const errorMessage = `The bot token belongs to the Slack workspace "${auth.team || auth.teamId}" (${auth.teamId}), but SLACK_TEAM_ID is ${teamId}. Use the token from the right workspace, or correct SLACK_TEAM_ID.`;
      await state.updateOne({ _id: "workspace" }, { $set: { error: "wrong_workspace", errorMessage, failedAt: at } }, { upsert: true });
      throw new SlackError(errorMessage, "wrong_workspace", 0);
    }
    // A failed plan check keeps the previous answer: it mustn't stop people being matched.
    let userGroups = text(current?.userGroups) || "unknown";
    try { userGroups = await client.userGroupsAvailable() ? "available" : "unavailable"; }
    catch (error) { if (!(error instanceof SlackError && error.code === "missing_scope")) logger.warn("Checking Slack user groups failed", { error: message(error) }); }
    const set = { teamId: auth.teamId, name: auth.team, url: auth.url, botUserId: auth.botUserId, botName: auth.botName, scopes: auth.scopes, userGroups, checkedAt: at };
    await state.updateOne({ _id: "workspace" }, { $set: set, $unset: { error: "", errorMessage: "", failedAt: "" } }, { upsert: true });
    return { _id: "workspace", ...set };
  }

  /**
   * Reads every member from Slack (when the saved copy is stale). Bots are left out, and so are
   * deactivated people unless they are, or could be, linked to an intern (same email).
   */
  async function refreshMembers(client: SlackClient, force: boolean) {
    const snapshot = await readMembers();
    if (!force && !snapshot.error && snapshot.syncedAt && now() - snapshot.syncedAt.getTime() < MEMBERS_MAX_AGE_MS) return snapshot.members;
    let members: SlackMember[];
    try { members = await client.listMembers(); }
    catch (error) {
      await state.updateOne({ _id: "members" }, { $set: { error: message(error), failedAt: new Date(now()) } }, { upsert: true });
      throw error;
    }
    const everyone = await people();
    const linked = linkedOwners(everyone), emails = new Set(everyone.map(person => person.email).filter(Boolean));
    const kept = members.filter(member => !member.bot && (!member.deleted || linked.has(member.id) || (member.email !== null && emails.has(member.email))));
    await state.updateOne({ _id: "members" }, { $set: { members: kept, syncedAt: new Date(now()) }, $unset: { error: "", failedAt: "" } }, { upsert: true });
    return kept;
  }

  /**
   * Applies stored events to the saved member list: someone joined, or a profile changed (name,
   * email, deactivated). An older copy of a profile never replaces a newer one. The member details
   * are removed from the event once applied.
   */
  async function processEvents() {
    const rows = await events.find({ status: "received" }).sort({ receivedAt: 1 }).limit(EVENT_BATCH).toArray();
    if (!rows.length) return 0;
    const snapshot = await readMembers();
    const byId = new Map(snapshot.members.map(member => [member.id, member]));
    let changed = false;
    for (const row of rows) {
      const member = row.member as SlackMember | undefined;
      if (!member?.id || member.bot) continue;
      const current = byId.get(member.id);
      if (!current || (member.updated || 0) >= (current.updated || 0)) { byId.set(member.id, member); changed = true; }
    }
    if (changed) await state.updateOne({ _id: "members" }, { $set: { members: [...byId.values()] } }, { upsert: true });
    await events.updateMany({ _id: { $in: rows.map(row => row._id) } }, { $set: { status: "processed", processedAt: new Date(now()) }, $unset: { member: "" } });
    return rows.length;
  }

  /**
   * Links people to Slack accounts by email, and keeps linked accounts' name, email and deactivated
   * state current. A deactivated account still matches when there's no active one with that email.
   * A link an admin removed isn't made again, and an account linked to one person never links to another.
   */
  async function linkPeople(members: SlackMember[]) {
    const at = new Date(now());
    const byId = new Map<string, SlackMember>(), byEmail = new Map<string, SlackMember>();
    for (const member of members) {
      if (member.bot) continue;
      byId.set(member.id, member);
      if (member.email && (!member.deleted || !byEmail.has(member.email))) byEmail.set(member.email, member);
    }
    const everyone = await people();
    const owners = linkedOwners(everyone);
    let linked = 0;
    for (const person of everyone) {
      const { app, account, email } = person;
      if (account) {
        const member = byId.get(account.id);
        if (!member) continue;
        const set: Document = {}, unset: Document = {};
        const name = memberName(member);
        if (member.email !== account.email) set["slackAccount.email"] = member.email;
        if (name && name !== account.name) set["slackAccount.name"] = name;
        if (member.deleted && !account.deactivatedOn) set["slackAccount.deactivatedOn"] = at;
        if (!member.deleted && account.deactivatedOn) unset["slackAccount.deactivatedOn"] = "";
        if (Object.keys(set).length || Object.keys(unset).length) {
          await applications.updateOne({ _id: app._id, "slackAccount.id": account.id }, { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) });
        }
        continue;
      }
      const member = email ? byEmail.get(email) : undefined;
      if (!member || app.slackUnlinked?.id === member.id) continue;
      const otherOwners = [...(owners.get(member.id) || [])].filter(owner => owner !== email);
      if (otherOwners.length) continue;
      const slackAccount: SlackAccount = { id: member.id, email: member.email, name: memberName(member), linkedOn: at, linkedBy: "email", ...(member.deleted ? { deactivatedOn: at } : {}) };
      const result = await applications.updateOne({ _id: app._id, slackAccount: { $exists: false } }, { $set: { slackAccount } });
      if (!result.matchedCount) continue;
      owners.set(member.id, (owners.get(member.id) || new Set()).add(email));
      linked++;
      await record(SYNC_ACTOR, "slack.linked", app._id, { name: text(app.name), slackUserId: member.id, slackName: memberName(member), by: "email" });
    }
    return linked;
  }

  async function run(client: SlackClient, { force, quick, confirmRemovals }: { force: boolean; quick: boolean; confirmRemovals: boolean }): Promise<SyncResult> {
    await processEvents();
    let members = (await readMembers()).members;
    let failure: unknown = null;
    if (!quick) {
      try {
        await checkWorkspace(client, force);
        members = await refreshMembers(client, force);
      } catch (error) {
        failure = error;
        await state.updateOne({ _id: "members" }, { $set: { error: message(error), failedAt: new Date(now()) } }, { upsert: true });
      }
    }
    // The saved list is still right when Slack can't be reached; a token for another workspace stops everything.
    const wrongWorkspace = failure instanceof SlackError && failure.code === "wrong_workspace";
    const linked = wrongWorkspace ? 0 : await linkPeople(members);
    if (failure) throw failure;
    let access: SyncResult["access"] = null;
    try { access = await channels.apply(client, await people(), members, { force, confirmRemovals }); }
    catch (error) {
      await state.updateOne({ _id: "access" }, { $set: { error: message(error), failedAt: new Date(now()) } }, { upsert: true });
      throw error;
    }
    const snapshot = await readMembers();
    return { syncedAt: iso(snapshot.syncedAt), members: members.filter(member => !member.deleted).length, linked, access };
  }

  /**
   * Applies stored events, re-reads Slack when needed (always with force), links people and applies
   * channel and group access. A quick run (after an event or an admin's change) uses the saved member
   * list. One run at a time; a forced run waits for one in progress, others share it. Safe on a timer.
   */
  async function reconcile({ force = false, quick = false, confirmRemovals = false }: { force?: boolean; quick?: boolean; confirmRemovals?: boolean } = {}): Promise<SyncResult | { skipped: true }> {
    if (!slack) return { skipped: true };
    while (syncing) {
      if (!force) return syncing;
      await syncing.catch(() => undefined);
    }
    syncing = run(slack, { force, quick, confirmRemovals });
    try { return await syncing; } finally { syncing = null; }
  }

  /** Runs a quick sync soon, so a new joiner or an admin's change is applied in seconds rather than at the next sync. */
  function nudge() {
    if (nudgeDelayMs === null || nudgeTimer || !slack) return;
    nudgeTimer = setTimeout(() => {
      nudgeTimer = null;
      reconcile({ quick: true }).catch(error => logger.warn("Applying Slack changes failed", { error: message(error) }));
    }, nudgeDelayMs);
    (nudgeTimer as { unref?: () => void }).unref?.();
  }

  /**
   * Stores one verified event from Slack. Slack retries deliveries, so an event ID is stored once.
   * Only the member fields the portal keeps are stored, never the raw payload.
   */
  async function ingest(delivery: SlackEventDelivery) {
    const type = text(delivery.event?.type);
    const member = HANDLED_EVENT_TYPES.has(type) ? slackMember(delivery.event.user) : null;
    try {
      await events.insertOne({ _id: delivery.eventId, type, teamId: delivery.teamId, eventTime: delivery.eventTime, receivedAt: new Date(now()), status: member ? "received" : "ignored", ...(member ? { member } : {}) });
    } catch (error) {
      if ((error as { code?: number }).code === 11000) return { duplicate: true };
      throw error;
    }
    if (member) nudge();
    return { stored: true };
  }

  /** Syncs first when the saved member list is stale; a failure leaves the old list in place. */
  async function freshEnough() {
    if (!slack) return;
    const snapshot = await readMembers();
    if (snapshot.syncedAt && now() - snapshot.syncedAt.getTime() < MEMBERS_MAX_AGE_MS) return;
    try { await reconcile(); } catch (error) { logger.warn("Slack sync failed", { error: message(error) }); }
  }

  function page(all: SlackItem[], params: Record<string, any>) {
    const terms = stringValue(params.search).toLowerCase().slice(0, 120).split(/\s+/).filter(Boolean);
    const schedule = params.schedule === "full_time" || params.schedule === "part_time" ? params.schedule : null;
    const status = SLACK_STATUSES.includes(params.status) ? params.status as SlackStatus : null;
    const matching = all.filter(item => (!schedule || item.scheduleId === schedule) && terms.every(term => `${item.name} ${item.email} ${item.program} ${item.applicationId} ${item.slack?.name || ""} ${item.slack?.email || ""}`.toLowerCase().includes(term)));
    const statuses: Record<string, number> = {};
    for (const item of matching) statuses[item.status] = (statuses[item.status] || 0) + 1;
    const filtered = matching.filter(item => !status || item.status === status);
    filtered.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || String(a.startOn || "").localeCompare(String(b.startOn || "")) || a.name.localeCompare(b.name));
    const pageSize = Math.max(1, Math.min(100, Math.floor(Number(params.pageSize) || 25)));
    const pageNumber = Math.max(1, Math.floor(Number(params.page) || 1));
    return { items: filtered.slice((pageNumber - 1) * pageSize, pageNumber * pageSize), total: filtered.length, page: pageNumber, pageSize, counts: { statuses, all: matching.length } };
  }

  async function list(params: Record<string, any>, actor: Principal) {
    const scope = dataScope(params, actor);
    await freshEnough();
    const [snapshot, workspace, everyone] = await Promise.all([readMembers(), state.findOne({ _id: "workspace" }), people()]);
    const summaries = await channels.summaries(everyone);
    const items: SlackItem[] = [];
    for (const person of everyone) {
      const { app, account, intern, offer } = person;
      if (!person.email || !rowInScope(app, scope)) continue;
      let status: SlackStatus;
      if (!account) { if (!person.eligible) continue; status = "not_in_slack"; }
      else if (account.deactivatedOn) status = "deactivated";
      else status = person.eligible ? "in_slack" : "should_deactivate";
      items.push({
        applicationId: app._id,
        name: text(app.name),
        email: person.email,
        program: text(app.program),
        scheduleId: text(app.schedule),
        batch: text(intern?.batch) || text(app.batch),
        startOn: text(intern?.startOn) || text(offer?.startOn) || null,
        internStatus: intern ? text(intern.status) : null,
        eligible: person.eligible,
        status,
        slack: account ? { id: account.id, name: account.name, email: account.email, linkedBy: account.linkedBy === "staff" ? "staff" : "email", linkedOn: iso(account.linkedOn), deactivated: Boolean(account.deactivatedOn) } : null,
        access: summaries.get(app._id) ?? null,
      });
    }
    return { ...page(items, params), enabled: Boolean(slack), syncedAt: iso(snapshot.syncedAt), syncError: snapshot.error, workspaceUrl: text(workspace?.url) || null };
  }

  /** Who an unmatched member might be: unlinked people sharing a word of their name, closest first. */
  function suggest(member: SlackMember, open: Person[]) {
    const mine = new Set([...nameTokens(member.realName), ...nameTokens(member.displayName), ...nameTokens(member.name)]);
    if (!mine.size) return [];
    return open
      .map(person => ({ person, shared: nameTokens(text(person.app.name)).filter(token => mine.has(token)).length }))
      .filter(entry => entry.shared > 0)
      .sort((a, b) => b.shared - a.shared || Number(b.person.eligible) - Number(a.person.eligible) || text(a.person.app.name).localeCompare(text(b.person.app.name)))
      .slice(0, 3)
      .map(({ person }) => ({ applicationId: person.app._id, name: text(person.app.name), email: person.email, program: text(person.app.program) }));
  }

  /** Slack members not linked to anyone: staff (by staff account email, or Slack owner/admin), ignored by an admin, or unknown. */
  async function unmatchedMembers(everyone: Person[]) {
    const [snapshot, ignoredRow, staffRows] = await Promise.all([
      readMembers(),
      state.findOne({ _id: "ignored" }),
      accounts.find({ role: "company" }, { projection: { email: 1 } }).limit(5_000).toArray(),
    ]);
    const ignored = new Set((Array.isArray(ignoredRow?.ids) ? ignoredRow!.ids : []) as string[]);
    const staffEmails = new Set(staffRows.map(row => emailValue(row.email)).filter(Boolean));
    const linked = linkedOwners(everyone);
    const rows: { member: SlackMember; kind: UnmatchedKind }[] = [];
    for (const member of snapshot.members) {
      if (member.bot || member.deleted || linked.has(member.id)) continue;
      const kind: UnmatchedKind = ignored.has(member.id) ? "ignored" : member.owner || member.admin || (member.email !== null && staffEmails.has(member.email)) ? "staff" : "unknown";
      rows.push({ member, kind });
    }
    return { rows, snapshot };
  }

  async function unmatched(params: Record<string, any>, actor: Principal) {
    const scope = dataScope(params, actor);
    const show: UnmatchedKind = UNMATCHED_KINDS.includes(params.show) ? params.show : "unknown";
    const terms = stringValue(params.search).toLowerCase().slice(0, 120).split(/\s+/).filter(Boolean);
    const everyone = await people();
    const { rows, snapshot } = await unmatchedMembers(everyone);
    const open = everyone.filter(person => !person.account && person.email && rowInScope(person.app, scope));
    const counts: Record<UnmatchedKind, number> = { unknown: 0, staff: 0, ignored: 0 };
    for (const row of rows) counts[row.kind]++;
    const matching = rows
      .filter(row => row.kind === show && terms.every(term => `${row.member.displayName} ${row.member.realName} ${row.member.name} ${row.member.email || ""}`.toLowerCase().includes(term)))
      .sort((a, b) => memberName(a.member).localeCompare(memberName(b.member)));
    const items = matching.slice(0, MAX_UNMATCHED).map(({ member, kind }) => ({
      id: member.id, name: memberName(member), realName: member.realName, email: member.email, guest: member.guest, kind,
      suggestions: kind === "unknown" ? suggest(member, open) : [],
    }));
    return { items, total: matching.length, counts, enabled: Boolean(slack), syncedAt: iso(snapshot.syncedAt) };
  }

  async function overview(params: Record<string, any>, actor: Principal) {
    if (params.refresh === true && slack) await reconcile({ force: true }).catch(() => undefined); // The failure is saved and shown below.
    const [workspace, snapshot, pending, failed, last, everyone] = await Promise.all([
      state.findOne({ _id: "workspace" }),
      readMembers(),
      events.countDocuments({ status: "received" }),
      events.countDocuments({ status: "failed" }),
      events.findOne({}, { sort: { receivedAt: -1 }, projection: { receivedAt: 1 } }),
      people(),
    ]);
    const scope = dataScope(params, actor);
    const { rows } = await unmatchedMembers(everyone);
    const missing = Array.isArray(workspace?.scopes) ? SLACK_SCOPES.filter(name => !(workspace!.scopes as string[]).includes(name)) : [];
    const problems: { code: string; message: string }[] = [];
    if (slack) {
      const error = text(workspace?.error);
      if (error) problems.push({ code: error === "wrong_workspace" ? "wrong_workspace" : TOKEN_ERRORS.has(error) ? "token_rejected" : "slack_unreachable", message: text(workspace?.errorMessage) || "Slack couldn't be reached." });
      if (missing.length) problems.push({ code: "missing_scopes", message: `The Slack app is missing ${missing.length === 1 ? "a permission" : "permissions"}: ${missing.join(", ")}. Add ${missing.length === 1 ? "it" : "them"} under OAuth & Permissions, reinstall the app, then press Sync now.` });
      if (workspace?.userGroups === "unavailable") problems.push({ code: "user_groups_unavailable", message: "User groups need a paid Slack plan, so they're off. Channels still work." });
      if (!error && workspace?.teamId && !last) problems.push({ code: "no_events_yet", message: "No events from Slack yet. Right after setup that's normal. If people have joined Slack since, check Event Subscriptions in the Slack app: the Request URL and the bot events." });
      if (!error && snapshot.error) problems.push({ code: "sync_failed", message: snapshot.error });
      if (!error) problems.push(...await channels.problems());
    }
    return {
      enabled: Boolean(slack),
      workspace: workspace?.teamId ? { id: text(workspace.teamId), name: text(workspace.name), domain: text(workspace.url).replace(/^https?:\/\//, "").replace(/\.slack\.com\/?$/, "").replace(/\/$/, ""), url: text(workspace.url), checkedAt: iso(workspace.checkedAt) } : null,
      bot: workspace?.botUserId ? { userId: text(workspace.botUserId), name: text(workspace.botName) } : null,
      scopes: { missing },
      userGroups: workspace?.userGroups === "available" || workspace?.userGroups === "unavailable" ? workspace.userGroups : "unknown",
      events: { lastReceivedAt: iso(last?.receivedAt), pending, failed },
      sync: { syncedAt: iso(snapshot.syncedAt), error: snapshot.error, failedAt: iso(snapshot.failedAt) },
      counts: {
        members: snapshot.members.filter(member => !member.bot && !member.deleted).length,
        linked: everyone.filter(person => person.account && rowInScope(person.app, scope)).length,
        unmatched: rows.filter(row => row.kind === "unknown").length,
      },
      problems,
      eventsPath: SLACK_EVENTS_PATH,
    };
  }

  async function link(params: Record<string, any>, actor: Principal) {
    requireSlack();
    const applicationId = stringValue(params.applicationId), slackUserId = stringValue(params.slackUserId);
    if (!applicationId) throw new DomainError("INVALID_REQUEST", "Choose an intern.");
    if (!isSlackId(slackUserId)) throw new DomainError("INVALID_REQUEST", "Choose a Slack member.");
    const app = await applications.findOne({ _id: applicationId });
    if (!app) throw new DomainError("NOT_FOUND", "This intern couldn't be found.");
    const offer = await offers.findOne({ applicationId, status: { $in: ["Accepted", "Withdrawn"] } });
    if (!offer && !accountOf(app)) throw new DomainError("CONFLICT", "This intern hasn't accepted an offer, so they aren't managed here.");
    const member = (await readMembers()).members.find(entry => entry.id === slackUserId);
    if (!member || member.bot) throw new DomainError("NOT_FOUND", "That Slack member isn't in the latest list from Slack. Press Sync now and try again.");
    const previous = accountOf(app);
    if (previous?.id === member.id) return { linked: true, applicationId, slackUserId };
    // One Slack account belongs to one person (who may hold applications for several roles).
    const other = await applications.findOne({ _id: { $ne: applicationId }, "slackAccount.id": member.id });
    if (other && emailValue(other.email) !== emailValue(app.email)) throw new DomainError("CONFLICT", `This Slack account is already linked to ${text(other.name) || "another intern"}. Unlink it there first.`);
    const at = new Date(now());
    const slackAccount: SlackAccount = { id: member.id, email: member.email, name: memberName(member), linkedOn: at, linkedBy: "staff", ...(member.deleted ? { deactivatedOn: at } : {}) };
    await applications.updateOne({ _id: applicationId }, { $set: { slackAccount }, $unset: { slackUnlinked: "" } });
    await record(actor, "slack.linked", applicationId, { name: text(app.name), slackUserId: member.id, slackName: memberName(member), by: "staff", ...(previous ? { replaced: previous.id } : {}) });
    return { linked: true, applicationId, slackUserId };
  }

  async function unlink(params: Record<string, any>, actor: Principal) {
    const applicationId = stringValue(params.applicationId);
    if (!applicationId) throw new DomainError("INVALID_REQUEST", "Choose an intern.");
    const app = await applications.findOne({ _id: applicationId });
    if (!app) throw new DomainError("NOT_FOUND", "This intern couldn't be found.");
    const account = accountOf(app);
    if (!account) throw new DomainError("CONFLICT", "This intern has no linked Slack account.");
    // Remembered so the sync doesn't link the same account again by email.
    await applications.updateOne({ _id: applicationId }, { $unset: { slackAccount: "" }, $set: { slackUnlinked: { id: account.id, on: new Date(now()) } } });
    await record(actor, "slack.unlinked", applicationId, { name: text(app.name), slackUserId: account.id, slackName: account.name });
    return { unlinked: true, applicationId };
  }

  async function ignore(params: Record<string, any>, actor: Principal) {
    const slackUserId = stringValue(params.slackUserId);
    if (!isSlackId(slackUserId)) throw new DomainError("INVALID_REQUEST", "Choose a Slack member.");
    const ignored = params.ignored !== false;
    const update: Document = ignored ? { $addToSet: { ids: slackUserId } } : { $pull: { ids: slackUserId } };
    await state.updateOne({ _id: "ignored" }, update, { upsert: true });
    const member = (await readMembers()).members.find(entry => entry.id === slackUserId);
    await record(actor, ignored ? "slack.ignored" : "slack.unignored", slackUserId, member ? { slackName: memberName(member) } : {});
    return { slackUserId, ignored };
  }

  async function execute(method: string, params: Record<string, any>, actor: Principal | null): Promise<any> {
    if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an admin can manage Slack.");
    if (method === "slack.overview") return overview(params, actor!);
    if (method === "slack.list") return list(params, actor!);
    if (method === "slack.unmatched") return unmatched(params, actor!);
    if (method === "slack.sync") {
      requireSlack();
      // confirmRemovals: an admin checked the rules and lets a large wave of removals go ahead.
      try { return await reconcile({ force: true, confirmRemovals: params.confirmRemovals === true }) as SyncResult; } catch (error) { throw slackFailure(error); }
    }
    if (method === "slack.link") return link(params, actor!);
    if (method === "slack.unlink") return unlink(params, actor!);
    if (method === "slack.ignore") return ignore(params, actor!);
    if (channels.supports(method)) return channels.execute(method, params, actor!);
    throw new DomainError("INVALID_REQUEST", "Unknown Slack action.");
  }

  return { initialize, supports: (method: string) => methods.has(method) || channels.supports(method), execute, reconcile, ingest, enabled: Boolean(slack) };
}
export type SlackAccess = ReturnType<typeof createSlackAccess>;
