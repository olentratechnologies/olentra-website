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
import { createSlackMessages } from "./slack-messages";
import { createSlackBatches } from "./slack-batches";
import { civilToday } from "../programs/schedule.mjs";
import { batchOf, batchParam, isKnownBatch, joiningBatchFor, listBatches } from "../programs/batches";

type Row = Document & { _id: string };
type Logger = { warn: (message: string, fields?: Record<string, unknown>) => void };

/**
 * - should_deactivate: the internship ended (or they withdrew) and the Slack account is still active.
 *   Slack's Pro plan has no API for deactivating people, so an admin does it in Slack.
 * - not_in_slack: should be in Slack, and no Slack account has been found for them yet.
 * - deactivated: their Slack account is deactivated (a warning while they're still interning).
 * - in_slack: should be in Slack, and is.
 */
export type SlackStatus = "should_deactivate" | "not_in_slack" | "invited" | "deactivated" | "kept" | "in_slack";
export const SLACK_STATUSES: SlackStatus[] = ["should_deactivate", "not_in_slack", "invited", "deactivated", "kept", "in_slack"];
/** Shown first: what needs the admin, then the rest. */
const STATUS_ORDER: Record<SlackStatus, number> = { should_deactivate: 0, not_in_slack: 1, invited: 2, deactivated: 3, kept: 4, in_slack: 5 };
/** At most this many invite emails are queued by one request, or by the automatic invites in one run. */
export const MAX_INVITES_PER_REQUEST = 50;
/** A second invite to the same intern this soon is skipped (a double click, or two admins at once). */
export const INVITE_REPEAT_MS = 10 * 60_000;
/** The Setup tab warns this many days before the invite link stops working. */
export const LINK_WARNING_DAYS = 5;
/** A workspace invite link, as Slack's "Copy invite link" gives it. */
const INVITE_LINK = /^https:\/\/join\.slack\.com\/t\/[A-Za-z0-9-]+\/shared_invite\/[A-Za-z0-9_~.-]+\/?$/;
type LinkState = "missing" | "expired" | "expiring" | "valid";
/** Slack's member list is read again when the saved copy is older than this. */
export const MEMBERS_MAX_AGE_MS = 10 * 60_000;
/** The token, workspace, scopes and plan are checked again after this long. */
export const WORKSPACE_MAX_AGE_MS = 60 * 60_000;
/** At most this many stored events are applied per sync. */
const EVENT_BATCH = 500;
/** Unmatched members returned at once (searching narrows it down). */
const MAX_UNMATCHED = 200;
const SYNC_ACTOR = { id: "slack", name: "Slack sync" };
/** Workspace errors that stop the sync altogether: the token is for another workspace than the saved data. */
const BLOCKING = new Set(["wrong_workspace", "workspace_changed"]);
const SLACK_USER_ID = /^[UW][A-Z0-9]{2,}$/;
type UnmatchedKind = "unknown" | "staff" | "ignored";
const UNMATCHED_KINDS: UnmatchedKind[] = ["unknown", "staff", "ignored"];

/** Stored on the application, like githubAccount. Who linked it (when by hand) is in the staff audit. */
export type SlackAccount = { id: string; email: string | null; name: string; linkedOn: Date; linkedBy: "email" | "staff"; deactivatedOn?: Date; keep?: boolean; welcomedOn?: Date; farewellOn?: Date };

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
  /** The last Slack invite email queued for them. */
  invite: { sentAt: string | null; count: number; auto: boolean } | null;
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

type Person = {
  app: Row; offer: Row | undefined; intern: Row | undefined; email: string; eligible: boolean; account: SlackAccount | null;
  /** The batch they are in, or will be in once they join (the joining batch, when one is set). */
  batch: string;
  /** From a batch before "Slack starts with batch": left out of Slack unless an admin linked them by hand. */
  outside: boolean;
};

/**
 * Slack membership for interns (phase 1: see who's in Slack). Slack is the source of truth for who
 * is in the workspace: a copy of its member list is kept in `slack_state` and matched to applications
 * by email, and the link is stored on the application (`slackAccount`). Events Slack sends (someone
 * joined, a profile changed) are stored in `slack_events` and applied by the sync, which also runs
 * every two minutes as a background job. The portal never reads Slack messages.
 */
export function createSlackAccess({ collection, slack, teamId = null, now = Date.now, logger = console, nudgeDelayMs = 1500, enqueue = null }: {
  collection: (name: string) => Collection<Row>;
  slack: SlackClient | null;
  /** SLACK_TEAM_ID: a token for any other workspace is refused. */
  teamId?: string | null;
  now?: () => number;
  logger?: Logger;
  /** How soon a stored event is applied; null leaves it to the next sync (tests). */
  nudgeDelayMs?: number | null;
  /** Queues an applicant status email (the outbox); null when this server can't send email. */
  enqueue?: ((payload: Record<string, string>) => Promise<unknown>) | null;
}) {
  const state = collection("slack_state"), events = collection("slack_events"), audit = collection("staff_audit"), invites = collection("slack_invites");
  const applications = collection("applications"), offers = collection("offers"), interns = collection("interns"), accounts = collection("accounts");
  const programSettings = collection("settings");
  const methods = new Set(["slack.overview", "slack.list", "slack.unmatched", "slack.sync", "slack.link", "slack.unlink", "slack.ignore", "slack.settings.save", "slack.invite.send", "slack.keep", "slack.workspace.switch"]);
  let syncing: Promise<SyncResult> | null = null;
  /** The token's workspace is checked on the first run after a start, so a changed token is noticed before anything is applied. */
  let workspaceChecked = false;
  let nudgeTimer: ReturnType<typeof setTimeout> | null = null;
  type SyncResult = { syncedAt: string | null; members: number; linked: number; access: Awaited<ReturnType<typeof channels.apply>> | null; invited: number; messages: Awaited<ReturnType<typeof messaging.deliver>> | null };
  // Phase 2: access rules, channels and user groups.
  const channels = createSlackChannels({ collection, slack, now, logger, people, record, nudge: () => nudge() });
  // Phase 4: welcome and farewell messages, and messages admins send.
  const messaging = createSlackMessages({ collection, now, logger, people, record, nudge: () => nudge(), channelNamesFor: slackUserId => channels.channelNamesFor(slackUserId) });
  // A batch's three channels and their rules, and "Slack starts with batch".
  const batches = createSlackBatches({ collection, slack, now, logger, record, nudge: () => nudge(), readTargets: () => channels.readTargets(), refreshTargets: (client, force) => channels.refreshTargets(client, force) });
  const knownBatches = {
    has: (batch: string) => isKnownBatch({ applications, interns, settings: programSettings }, batch),
    names: async () => (await listBatches({ applications, interns, settings: programSettings }, "real")).batches.map(row => row.name),
  };

  async function initialize() {
    await Promise.all([
      channels.initialize(),
      messaging.initialize(),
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

  /**
   * Everyone who accepted an offer (the same people Quidlo manages), plus anyone already linked to Slack;
   * or only these applications. Interns of a batch before "Slack starts with batch" are left out, unless
   * they're linked to a Slack account (an admin did that on purpose, so they're managed like anyone else).
   */
  async function people(onlyIds?: string[]): Promise<Person[]> {
    return (await everyoneWithOffer(onlyIds)).filter(person => !person.outside || person.account);
  }

  async function everyoneWithOffer(onlyIds?: string[]): Promise<Person[]> {
    const idFilter = onlyIds ? { $in: onlyIds } : null;
    const [offerRows, linkedRows] = await Promise.all([
      offers.find({ status: { $in: ["Accepted", "Withdrawn"] }, ...(idFilter ? { applicationId: idFilter } : {}) }, { projection: { applicationId: 1, status: 1, startOn: 1 } }).limit(20_000).toArray(),
      applications.find({ "slackAccount.id": { $type: "string" }, ...(idFilter ? { _id: idFilter } : {}) }, { projection: { _id: 1 } }).limit(20_000).toArray(),
    ]);
    const ids = [...new Set([...offerRows.map(row => text(row.applicationId)), ...linkedRows.map(row => row._id)].filter(Boolean))];
    if (!ids.length) return [];
    const [appRows, internRows, config, outsideOf] = await Promise.all([
      applications.find({ _id: { $in: ids } }, { projection: { name: 1, email: 1, schedule: 1, status: 1, program: 1, programId: 1, batch: 1, test: 1, slackAccount: 1, slackUnlinked: 1 } }).toArray(),
      interns.find({ applicationId: { $in: ids } }, { projection: { applicationId: 1, status: 1, startOn: 1, batch: 1 } }).toArray(),
      programSettings.findOne({ _id: "program" }, { projection: { defaultBatch: 1, joiningBatch: 1 } }),
      batches.outsideCheck(),
    ]);
    const offerBy = new Map(offerRows.map(row => [text(row.applicationId), row]));
    const internBy = new Map(internRows.map(row => [text(row.applicationId), row]));
    return appRows.map(app => {
      const offer = offerBy.get(app._id), intern = internBy.get(app._id);
      // Before they join, an accepted intern counts for the batch they will join, so they aren't put in one batch's channels and moved.
      const batch = text(intern?.batch).trim() || joiningBatchFor(config, app);
      return { app, offer, intern, email: emailValue(app.email), eligible: stillInterning({ offer, application: app, intern }), account: accountOf(app), batch, outside: outsideOf(batch) };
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
    // A token for another workspace than the one the saved data is from: every saved Slack ID would be wrong.
    const storedTeamId = text(current?.teamId);
    if (storedTeamId && storedTeamId !== auth.teamId) {
      const errorMessage = `The bot token now belongs to the Slack workspace "${auth.team || auth.teamId}" (${auth.teamId}), but the portal's Slack data is from "${text(current?.name) || storedTeamId}" (${storedTeamId}). Nothing is synced until an admin presses Switch workspace on the Setup tab.`;
      await state.updateOne({ _id: "workspace" }, { $set: { error: "workspace_changed", errorMessage, failedAt: at, changedTo: { teamId: auth.teamId, name: auth.team, url: auth.url } } }, { upsert: true });
      throw new SlackError(errorMessage, "workspace_changed", 0);
    }
    // A failed plan check keeps the previous answer: it mustn't stop people being matched.
    let userGroups = text(current?.userGroups) || "unknown";
    try { userGroups = await client.userGroupsAvailable() ? "available" : "unavailable"; }
    catch (error) { if (!(error instanceof SlackError && error.code === "missing_scope")) logger.warn("Checking Slack user groups failed", { error: message(error) }); }
    const set = { teamId: auth.teamId, name: auth.team, url: auth.url, botUserId: auth.botUserId, botName: auth.botName, scopes: auth.scopes, userGroups, checkedAt: at };
    await state.updateOne({ _id: "workspace" }, { $set: set, $unset: { error: "", errorMessage: "", failedAt: "", changedTo: "" } }, { upsert: true });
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

  async function run(client: SlackClient, { force, quick, confirmRemovals, approvedBy }: { force: boolean; quick: boolean; confirmRemovals: boolean; approvedBy: { id: string; name: string } | null }): Promise<SyncResult> {
    let failure: unknown = null;
    // The workspace comes first: a token for another workspace stops everything, before any event or change is applied.
    if (!quick || !workspaceChecked) {
      try { await checkWorkspace(client, force || !workspaceChecked); workspaceChecked = true; }
      catch (error) { failure = error; }
    }
    const blocked = BLOCKING.has(text((await state.findOne({ _id: "workspace" }))?.error));
    if (blocked) {
      const stored = await state.findOne({ _id: "workspace" });
      throw failure ?? new SlackError(text(stored?.errorMessage) || "The Slack workspace has changed.", text(stored?.error), 0);
    }
    await processEvents();
    let members = (await readMembers()).members;
    if (!quick && !failure) {
      try { members = await refreshMembers(client, force); }
      catch (error) { failure = error; }
    }
    // The saved list is still right when Slack can't be reached.
    if (failure) await state.updateOne({ _id: "members" }, { $set: { error: message(failure), failedAt: new Date(now()) } }, { upsert: true });
    const linked = await linkPeople(members);
    if (failure) throw failure;
    // A new batch's channels and rules exist before access is applied. A failure there is shown on the batch, and stops nothing else.
    try { await batches.ensure(client, members); }
    catch (error) { logger.warn("Creating batch channels in Slack failed", { error: message(error) }); }
    let access: SyncResult["access"] = null;
    try { access = await channels.apply(client, await people(), members, { force, confirmRemovals, approvedBy }); }
    catch (error) {
      await state.updateOne({ _id: "access" }, { $set: { error: message(error), failedAt: new Date(now()) } }, { upsert: true });
      throw error;
    }
    let delivered: SyncResult["messages"] = null;
    try { delivered = await messaging.deliver(client, await people()); }
    catch (error) { logger.warn("Slack messages failed", { error: message(error) }); }
    let invited = 0;
    if (!quick) {
      try { invited = await autoInvite(); }
      catch (error) { logger.warn("Automatic Slack invites failed", { error: message(error) }); }
    }
    const snapshot = await readMembers();
    return { syncedAt: iso(snapshot.syncedAt), members: members.filter(member => !member.deleted).length, linked, access, invited, messages: delivered };
  }

  /**
   * Applies stored events, re-reads Slack when needed (always with force), links people and applies
   * channel and group access. A quick run (after an event or an admin's change) uses the saved member
   * list. One run at a time; a forced run waits for one in progress, others share it. Safe on a timer.
   */
  async function reconcile({ force = false, quick = false, confirmRemovals = false, approvedBy = null }: { force?: boolean; quick?: boolean; confirmRemovals?: boolean; approvedBy?: { id: string; name: string } | null } = {}): Promise<SyncResult | { skipped: true }> {
    if (!slack) return { skipped: true };
    while (syncing) {
      if (!force) return syncing;
      await syncing.catch(() => undefined);
    }
    syncing = run(slack, { force, quick, confirmRemovals, approvedBy });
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
    const schedule = params.schedule === "full_time" || params.schedule === "part_time" ? params.schedule : null, batch = batchParam(params.batch);
    // "waiting": not in Slack yet, whether or not they've been sent the invite (the dashboard's summary card).
    const status = SLACK_STATUSES.includes(params.status) || params.status === "waiting" ? params.status as SlackStatus | "waiting" : null;
    const inStatus = (item: SlackItem) => !status || item.status === status || (status === "waiting" && (item.status === "not_in_slack" || item.status === "invited"));
    const matching = all.filter(item => (!schedule || item.scheduleId === schedule) && (!batch || item.batch === batch) && terms.every(term => `${item.name} ${item.email} ${item.program} ${item.applicationId} ${item.slack?.name || ""} ${item.slack?.email || ""}`.toLowerCase().includes(term)));
    const statuses: Record<string, number> = {};
    for (const item of matching) statuses[item.status] = (statuses[item.status] || 0) + 1;
    const filtered = matching.filter(inStatus);
    filtered.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || String(a.startOn || "").localeCompare(String(b.startOn || "")) || a.name.localeCompare(b.name));
    const pageSize = Math.max(1, Math.min(100, Math.floor(Number(params.pageSize) || 25)));
    const pageNumber = Math.max(1, Math.floor(Number(params.page) || 1));
    return { items: filtered.slice((pageNumber - 1) * pageSize, pageNumber * pageSize), total: filtered.length, page: pageNumber, pageSize, counts: { statuses, all: matching.length } };
  }

  async function list(params: Record<string, any>, actor: Principal) {
    const scope = dataScope(params, actor);
    await freshEnough();
    const [snapshot, workspace, everyone, inviteRows] = await Promise.all([readMembers(), state.findOne({ _id: "workspace" }), people(), invites.find({}).limit(50_000).toArray()]);
    const summaries = await channels.summaries(everyone);
    const inviteBy = new Map(inviteRows.map(row => [row._id, row]));
    const items: SlackItem[] = [];
    for (const person of everyone) {
      const { app, account, intern, offer } = person;
      if (!person.email || !rowInScope(app, scope)) continue;
      let status: SlackStatus;
      const invite = inviteBy.get(app._id);
      if (!account) { if (!person.eligible) continue; status = invite ? "invited" : "not_in_slack"; }
      else if (account.deactivatedOn) status = "deactivated";
      else status = person.eligible ? "in_slack" : account.keep ? "kept" : "should_deactivate";
      items.push({
        applicationId: app._id,
        name: text(app.name),
        email: person.email,
        program: text(app.program),
        scheduleId: text(app.schedule),
        batch: batchOf(app, intern),
        startOn: text(intern?.startOn) || text(offer?.startOn) || null,
        internStatus: intern ? text(intern.status) : null,
        eligible: person.eligible,
        status,
        slack: account ? { id: account.id, name: account.name, email: account.email, linkedBy: account.linkedBy === "staff" ? "staff" : "email", linkedOn: iso(account.linkedOn), deactivated: Boolean(account.deactivatedOn) } : null,
        access: summaries.get(app._id) ?? null,
        invite: invite ? { sentAt: iso(invite.sentAt), count: Number(invite.count) || 1, auto: invite.auto === true } : null,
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
    const [workspace, snapshot, pending, failed, last, withOffer, batchSettings] = await Promise.all([
      state.findOne({ _id: "workspace" }),
      readMembers(),
      events.countDocuments({ status: "received" }),
      events.countDocuments({ status: "failed" }),
      events.findOne({}, { sort: { receivedAt: -1 }, projection: { receivedAt: 1 } }),
      everyoneWithOffer(),
      batches.read(),
    ]);
    const everyone = withOffer.filter(person => !person.outside || person.account);
    const scope = dataScope(params, actor);
    const { rows } = await unmatchedMembers(everyone);
    const missing = Array.isArray(workspace?.scopes) ? SLACK_SCOPES.filter(name => !(workspace!.scopes as string[]).includes(name)) : [];
    const problems: { code: string; message: string }[] = [];
    if (slack) {
      const error = text(workspace?.error);
      if (error) problems.push({ code: BLOCKING.has(error) ? error : TOKEN_ERRORS.has(error) ? "token_rejected" : "slack_unreachable", message: text(workspace?.errorMessage) || "Slack couldn't be reached." });
      if (missing.length) problems.push({ code: "missing_scopes", message: `The Slack app is missing ${missing.length === 1 ? "a permission" : "permissions"}: ${missing.join(", ")}. Add ${missing.length === 1 ? "it" : "them"} under OAuth & Permissions, reinstall the app, then press Sync now.` });
      if (workspace?.userGroups === "unavailable") problems.push({ code: "user_groups_unavailable", message: "User groups need a paid Slack plan, so they're off. Channels still work." });
      if (!error && workspace?.teamId && !last) problems.push({ code: "no_events_yet", message: "No events from Slack yet. Right after setup that's normal. If people have joined Slack since, check Event Subscriptions in the Slack app: the Request URL and the bot events." });
      if (!error && snapshot.error) problems.push({ code: "sync_failed", message: snapshot.error });
      if (!error) problems.push(...await channels.problems(), ...await batches.problems());
    }
    const toDeactivate = everyone.filter(person => !person.eligible && person.account && !person.account.deactivatedOn && !person.account.keep && rowInScope(person.app, scope)).length;
    if (slack && toDeactivate) problems.push({ code: "deactivate_needed", message: `${toDeactivate} ${toDeactivate === 1 ? "intern has" : "interns have"} finished but ${toDeactivate === 1 ? "is" : "are"} still active in Slack. Deactivate them in Slack admin (the Pro plan doesn't let the portal do it), or mark them "Kept on purpose".` });
    const settings = await readSettings(), linkStatus = linkState(settings);
    if (linkStatus === "expired") problems.push({ code: "invite_link_expired", message: `The Slack invite link stopped working after ${settings.expiresOn}. Create a new one in Slack (Invite people → Copy invite link) and paste it under Invite link; invite emails wait until then.` });
    if (linkStatus === "expiring") problems.push({ code: "invite_link_expiring", message: `The Slack invite link stops working after ${settings.expiresOn}. Create a new one in Slack and paste it under Invite link.` });
    const memberEmails = new Set(snapshot.members.filter(member => !member.deleted && member.email).map(member => member.email as string));
    const inviteBy = new Map((await invites.find({}, { projection: { _id: 1, linkVersion: 1 } }).limit(50_000).toArray()).map(row => [row._id, row]));
    const notInvited = everyone.filter(person => person.eligible && !person.account && person.email && rowInScope(person.app, scope) && !memberEmails.has(person.email) && needsLink(inviteBy.get(person.app._id), settings)).length;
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
      invite: { ...inviteView(settings), notInvited, emailEnabled: Boolean(enqueue) },
      eventsPath: SLACK_EVENTS_PATH,
      // The token is for another workspace than the saved data: an admin has to confirm the switch.
      workspaceSwitch: slack && workspace?.error === "workspace_changed" && workspace?.changedTo ? {
        from: { id: text(workspace.teamId), name: text(workspace.name) },
        to: { id: text(workspace.changedTo.teamId), name: text(workspace.changedTo.name) },
        linked: everyone.filter(person => person.account).length,
      } : null,
      scope: { fromBatch: batchSettings.fromBatch || null, leftOut: batchSettings.fromBatch ? withOffer.filter(person => person.outside && !person.account && person.eligible && rowInScope(person.app, scope)).length : 0 },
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
    // The account isn't this intern's (any more), so the next sync takes back the channels and groups
    // the portal added to it, unless another application of the same person still wants them.
    const stillLinked = await applications.countDocuments({ _id: { $ne: applicationId }, "slackAccount.id": account.id });
    const removals = stillLinked ? 0 : await channels.addedCount(account.id);
    // Remembered so the sync doesn't link the same account again by email.
    await applications.updateOne({ _id: applicationId }, { $unset: { slackAccount: "" }, $set: { slackUnlinked: { id: account.id, on: new Date(now()) } } });
    await record(actor, "slack.unlinked", applicationId, { name: text(app.name), slackUserId: account.id, slackName: account.name, removals });
    return { unlinked: true, applicationId, removals };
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


  // Phase 3: the workspace invite link, invite emails and the intern's own view.

  async function readSettings() {
    const row = await state.findOne({ _id: "settings" });
    return {
      inviteLink: text(row?.inviteLink), expiresOn: text(row?.expiresOn), autoInvite: row?.autoInvite === true, linkVersion: Number(row?.linkVersion) || 0,
      updatedOn: row?.updatedOn instanceof Date ? row.updatedOn : null, updatedByName: text(row?.updatedByName) || null,
    };
  }
  type InviteSettings = Awaited<ReturnType<typeof readSettings>>;
  const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
  /** The link works through its expiry date (India time). */
  function linkState(settings: InviteSettings): LinkState {
    if (!settings.inviteLink || !settings.expiresOn) return "missing";
    const left = daysBetween(civilToday(new Date(now())), settings.expiresOn);
    return left < 0 ? "expired" : left < LINK_WARNING_DAYS ? "expiring" : "valid";
  }
  const usable = (status: LinkState) => status === "valid" || status === "expiring";
  function inviteView(settings: InviteSettings) {
    const status = linkState(settings);
    return {
      inviteLink: settings.inviteLink || null, expiresOn: settings.expiresOn || null, autoInvite: settings.autoInvite, status,
      daysLeft: settings.expiresOn ? daysBetween(civilToday(new Date(now())), settings.expiresOn) : null,
      updatedOn: iso(settings.updatedOn), updatedByName: settings.updatedByName,
    };
  }

  /** Saves the invite link Slack gives (Invite people → Copy invite link), the day it stops working, and the automatic-invites switch. */
  async function saveSettings(params: Record<string, any>, actor: Principal) {
    const current = await readSettings();
    const inviteLink = stringValue(params.inviteLink), expiresOn = stringValue(params.expiresOn), autoInvite = params.autoInvite === true;
    if (inviteLink && !INVITE_LINK.test(inviteLink)) throw new DomainError("INVALID_REQUEST", "Paste the invite link from Slack. It starts with https://join.slack.com/t/ and contains /shared_invite/.");
    if (inviteLink) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expiresOn) || Number.isNaN(Date.parse(`${expiresOn}T00:00:00Z`))) throw new DomainError("INVALID_REQUEST", "Enter the date the invite link stops working. Slack shows it when you create the link (30 days unless you changed it).");
      const left = daysBetween(civilToday(new Date(now())), expiresOn);
      if (left < 0) throw new DomainError("INVALID_REQUEST", "That date has already passed. Create a new invite link in Slack and paste it here.");
      if (left > 400) throw new DomainError("INVALID_REQUEST", "Choose a date within the next year.");
    }
    if (autoInvite && !inviteLink) throw new DomainError("INVALID_REQUEST", "Add an invite link before turning on automatic invites.");
    const linkChanged = inviteLink !== current.inviteLink, at = new Date(now());
    await state.updateOne({ _id: "settings" }, { $set: {
      inviteLink, expiresOn: inviteLink ? expiresOn : "", autoInvite, linkVersion: current.linkVersion + (linkChanged && inviteLink ? 1 : 0),
      updatedOn: at, updatedBy: actor.id, updatedByName: actor.name,
    } }, { upsert: true });
    // The link itself lets anyone join the workspace, so the audit only says that it changed.
    await record(actor, "slack.settingsSaved", "slack", { linkChanged, linkRemoved: linkChanged && !inviteLink, expiresOn: inviteLink ? expiresOn : null, autoInvite, autoInviteChanged: autoInvite !== current.autoInvite });
    return inviteView(await readSettings());
  }

  /** Never sent the link, or sent one that has since been replaced (a link lasts 30 days, so the old one may no longer work). */
  const needsLink = (invite: Document | undefined, settings: InviteSettings) => !invite || (Number(invite.linkVersion) || 0) < settings.linkVersion;
  const memberEmailsOf = (members: SlackMember[]) => new Set(members.filter(member => !member.deleted && member.email).map(member => member.email as string));

  async function queueInvite(person: Person, settings: InviteSettings, actor: { id: string; name: string }, auto: boolean) {
    const at = new Date(now());
    await enqueue!({ applicationId: person.app._id, status: "slack-invite" });
    await invites.updateOne({ _id: person.app._id }, {
      $set: { applicationId: person.app._id, email: person.email, sentAt: at, sentBy: actor.id, sentByName: actor.name, linkVersion: settings.linkVersion, auto },
      $inc: { count: 1 },
    }, { upsert: true });
    await record(actor, "slack.inviteSent", person.app._id, { name: text(person.app.name), email: person.email, auto });
  }

  /** Emails the invite link to chosen interns who should be in Slack and aren't yet. */
  async function sendInvites(params: Record<string, any>, actor: Principal) {
    if (!enqueue) throw new DomainError("SERVICE_UNAVAILABLE", "This server can't send email.");
    const settings = await readSettings(), status = linkState(settings);
    if (!usable(status)) throw new DomainError("CONFLICT", status === "missing" ? "Add the workspace invite link under Invite link on the Setup tab first." : "The invite link has expired. Create a new one in Slack and paste it on the Setup tab.");
    const ids = [...new Set((Array.isArray(params.applicationIds) ? params.applicationIds : []).map(stringValue).filter(Boolean))] as string[];
    if (!ids.length) throw new DomainError("INVALID_REQUEST", "Choose who to invite to Slack.");
    if (ids.length > MAX_INVITES_PER_REQUEST) throw new DomainError("INVALID_REQUEST", `Invite at most ${MAX_INVITES_PER_REQUEST} people at a time.`);
    const scope = dataScope(params, actor), batch = batchParam(params.batch);
    const [mine, snapshot, inviteRows] = await Promise.all([people(ids), readMembers(), invites.find({ _id: { $in: ids } }).toArray()]);
    const memberEmails = memberEmailsOf(snapshot.members), inviteBy = new Map(inviteRows.map(row => [row._id, row]));
    const skipped: { applicationId: string; reason: string }[] = [];
    let queued = 0;
    for (const applicationId of ids) {
      const person = mine.find(entry => entry.app._id === applicationId), last = inviteBy.get(applicationId);
      // Never anyone outside the page's batch (or the current mode).
      const reason = !person || !rowInScope(person.app, scope) || (batch && batchOf(person.app, person.intern) !== batch) ? "not_found"
        : !person.eligible ? "not_interning"
        : person.account || memberEmails.has(person.email) ? "in_slack"
        : !person.email ? "no_email"
        : last?.sentAt instanceof Date && now() - last.sentAt.getTime() < INVITE_REPEAT_MS ? "just_sent"
        : null;
      if (reason) { skipped.push({ applicationId, reason }); continue; }
      await queueInvite(person!, settings, actor, false);
      queued++;
    }
    return { queued, skipped };
  }

  /**
   * With automatic invites on, each run emails the link once to interns who should be in Slack, aren't,
   * and were never sent the current link: a new link saved on the Setup tab goes once to everyone still
   * waiting (real accounts only; at most MAX_INVITES_PER_REQUEST a run).
   */
  async function autoInvite() {
    if (!enqueue) return 0;
    const settings = await readSettings();
    if (!settings.autoInvite || !usable(linkState(settings))) return 0;
    const [everyone, snapshot, inviteRows] = await Promise.all([people(), readMembers(), invites.find({}, { projection: { _id: 1, linkVersion: 1 } }).limit(50_000).toArray()]);
    const memberEmails = memberEmailsOf(snapshot.members), inviteBy = new Map(inviteRows.map(row => [row._id, row]));
    const due = everyone.filter(person => person.eligible && !person.account && person.email && person.app.test !== true && !memberEmails.has(person.email) && needsLink(inviteBy.get(person.app._id), settings));
    for (const person of due.slice(0, MAX_INVITES_PER_REQUEST)) await queueInvite(person, settings, SYNC_ACTOR, true);
    return Math.min(due.length, MAX_INVITES_PER_REQUEST);
  }

  /** Checked just before a slack-invite email goes out: the link, or null to drop the email. */
  async function inviteCheck(applicationId: string) {
    const settings = await readSettings();
    if (!usable(linkState(settings))) return null;
    const [person] = await people([applicationId]);
    if (!person || !person.eligible || person.account) return null;
    if (person.email && memberEmailsOf((await readMembers()).members).has(person.email)) return null;
    return { inviteUrl: settings.inviteLink, expiresOn: settings.expiresOn };
  }

  /**
   * The intern's own Slack status for their portal: their channels once they're in, or the invite
   * link while they should join (never anyone else's data, and no link once they're in or have finished).
   */
  async function internView(actor: Principal) {
    if (!slack) return { enabled: false };
    const ids = actor.applicationIds?.length ? actor.applicationIds : actor.applicationId ? [actor.applicationId] : [];
    if (!ids.length) return { enabled: true, status: "none" };
    const [mine, workspace] = await Promise.all([people(ids), state.findOne({ _id: "workspace" })]);
    const workspaceUrl = /^https:\/\/[a-z0-9-]+\.slack\.com\/$/.test(text(workspace?.url)) ? text(workspace!.url) : null;
    const member = mine.find(person => person.account && !person.account.deactivatedOn);
    if (member) return { enabled: true, status: "in_slack", workspaceUrl, name: member.account!.name, channels: workspaceUrl ? await channels.channelsFor(member.account!.id, workspaceUrl) : [] };
    if (!mine.some(person => person.eligible)) return { enabled: true, status: "none" };
    const settings = await readSettings(), status = linkState(settings);
    return { enabled: true, status: "not_in_slack", workspaceUrl, inviteUrl: usable(status) ? settings.inviteLink : null, expiresOn: usable(status) ? settings.expiresOn : null };
  }

  /**
   * Moves the portal to the workspace the token now belongs to. Everything saved about the old
   * workspace is cleared, because its Slack IDs mean nothing in the new one: links to Slack accounts
   * (kept on the application as `slackAccountPrevious`), what the portal added where, exceptions,
   * invite emails and the invite link. Rules are switched off, since their channels are the old
   * workspace's. Nothing is changed in either Slack workspace. An admin confirms by typing the new
   * workspace's name.
   */
  async function switchWorkspace(params: Record<string, any>, actor: Principal) {
    const client = requireSlack();
    while (syncing) await syncing.catch(() => undefined);
    const current = await state.findOne({ _id: "workspace" });
    let auth: Awaited<ReturnType<SlackClient["authTest"]>>;
    try { auth = await client.authTest(); } catch (error) { throw slackFailure(error); }
    if (teamId && auth.teamId !== teamId) throw new DomainError("CONFLICT", `The bot token belongs to ${auth.team || auth.teamId} (${auth.teamId}), but SLACK_TEAM_ID is ${teamId}. Correct the server settings first.`);
    const from = text(current?.teamId);
    if (!from || from === auth.teamId) throw new DomainError("CONFLICT", "The portal is already connected to this workspace.");
    const typed = stringValue(params.confirm).toLowerCase();
    if (!typed || (typed !== auth.team.toLowerCase() && typed !== auth.teamId.toLowerCase())) throw new DomainError("INVALID_REQUEST", `Type the new workspace's name, ${auth.team}, to confirm.`);
    const at = new Date(now());
    const linkedRows = await applications.find({ $or: [{ slackAccount: { $exists: true } }, { slackUnlinked: { $exists: true } }] }, { projection: { slackAccount: 1, slackUnlinked: 1 } }).limit(50_000).toArray();
    for (const row of linkedRows) {
      await applications.updateOne({ _id: row._id }, {
        $set: { slackAccountPrevious: { teamId: from, ...(row.slackAccount ? { account: row.slackAccount } : {}), ...(row.slackUnlinked ? { unlinked: row.slackUnlinked } : {}), switchedOn: at } },
        $unset: { slackAccount: "", slackUnlinked: "" },
      });
    }
    const ruleCount = await collection("slack_rules").countDocuments({ enabled: { $ne: false } });
    await Promise.all([
      collection("slack_grants").deleteMany({}),
      collection("slack_overrides").deleteMany({}),
      invites.deleteMany({}),
      events.deleteMany({}),
      collection("slack_rules").updateMany({}, { $set: { enabled: false } }),
      collection("slack_messages").updateMany({ status: "sending" }, { $set: { status: "done", doneOn: at, error: "The Slack workspace was switched before this was sent." } }),
      state.deleteMany({ _id: { $in: ["members", "channels", "usergroups", "access", "ignored"] } }),
      state.updateOne({ _id: "settings" }, { $set: { inviteLink: "", expiresOn: "", autoInvite: false, updatedOn: at, updatedBy: actor.id, updatedByName: actor.name } }),
      // Nobody gets a welcome or farewell by surprise: both are switched on again by hand.
      state.updateOne({ _id: "messages" }, { $set: { "welcome.enabled": false, "farewell.enabled": false }, $unset: { eligibleUsers: "" } }),
      batches.reset(),
    ]);
    const set = { teamId: auth.teamId, name: auth.team, url: auth.url, botUserId: auth.botUserId, botName: auth.botName, scopes: auth.scopes, checkedAt: at };
    await state.updateOne({ _id: "workspace" }, { $set: set, $unset: { error: "", errorMessage: "", failedAt: "", changedTo: "", userGroups: "" } }, { upsert: true });
    workspaceChecked = true;
    await record(actor, "slack.workspaceSwitched", "slack", { from: { id: from, name: text(current?.name) }, to: { id: auth.teamId, name: auth.team }, unlinked: linkedRows.filter(row => row.slackAccount).length, rulesSwitchedOff: ruleCount });
    await reconcile({ force: true }).catch(error => logger.warn("Slack sync after switching workspace failed", { error: message(error) }));
    return { switched: true, workspace: { id: auth.teamId, name: auth.team }, unlinked: linkedRows.filter(row => row.slackAccount).length, rulesSwitchedOff: ruleCount };
  }

  /** Marks someone who finished but should stay in Slack (hired, say), so they aren't listed for deactivation. */
  async function keep(params: Record<string, any>, actor: Principal) {
    const applicationId = stringValue(params.applicationId);
    const app = applicationId ? await applications.findOne({ _id: applicationId }) : null;
    const account = app ? accountOf(app) : null;
    if (!app || !account) throw new DomainError("CONFLICT", "This intern has no linked Slack account.");
    const kept = params.keep !== false;
    await applications.updateOne({ _id: applicationId }, kept ? { $set: { "slackAccount.keep": true } } : { $unset: { "slackAccount.keep": "" } });
    await record(actor, kept ? "slack.kept" : "slack.unkept", applicationId, { name: text(app.name), slackUserId: account.id, slackName: account.name });
    return { applicationId, kept };
  }

  async function execute(method: string, params: Record<string, any>, actor: Principal | null): Promise<any> {
    if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an admin can manage Slack.");
    if (method === "slack.overview") return overview(params, actor!);
    if (method === "slack.list") return list(params, actor!);
    if (method === "slack.unmatched") return unmatched(params, actor!);
    if (method === "slack.sync") {
      requireSlack();
      // confirmRemovals: an admin checked the rules and lets a large wave of removals go ahead.
      try { return await reconcile({ force: true, confirmRemovals: params.confirmRemovals === true, approvedBy: params.confirmRemovals === true ? { id: actor!.id, name: actor!.name } : null }) as SyncResult; } catch (error) { throw slackFailure(error); }
    }
    if (method === "slack.workspace.switch") return switchWorkspace(params, actor!);
    if (batches.supports(method)) return batches.execute(method, params, actor!, knownBatches);
    if (method === "slack.settings.save") return saveSettings(params, actor!);
    if (method === "slack.keep") return keep(params, actor!);
    if (messaging.supports(method)) return messaging.execute(method, params, actor!);
    if (method === "slack.invite.send") return sendInvites(params, actor!);
    if (method === "slack.link") return link(params, actor!);
    if (method === "slack.unlink") return unlink(params, actor!);
    if (method === "slack.ignore") return ignore(params, actor!);
    if (channels.supports(method)) return channels.execute(method, params, actor!);
    throw new DomainError("INVALID_REQUEST", "Unknown Slack action.");
  }

  return { initialize, supports: (method: string) => methods.has(method) || channels.supports(method) || messaging.supports(method) || batches.supports(method), execute, reconcile, ingest, inviteCheck, internView, batchCreated: batches.batchCreated, enabled: Boolean(slack) };
}
export type SlackAccess = ReturnType<typeof createSlackAccess>;
