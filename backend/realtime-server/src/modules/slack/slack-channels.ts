import type { Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import { id, stringValue } from "../../shared/ids";
import type { Principal } from "../../shared/principal";
import { dataScope } from "../../shared/test-scope";
import { PLAN_ERRORS, SlackError, memberName, type SlackChannel, type SlackClient, type SlackMember, type SlackUserGroup } from "./slack-client";

type Row = Document & { _id: string };
type Logger = { warn: (message: string, fields?: Record<string, unknown>) => void };
export type TargetKind = "channel" | "usergroup";
/** One application as the Slack module sees it (built by slack-access). */
export type SlackPerson = {
  app: Row;
  intern: Row | undefined;
  email: string;
  eligible: boolean;
  /** The batch they are in, or will be in once they join (the joining batch, when one is set). */
  batch: string;
  account: { id: string; name: string; deactivatedOn?: Date } | null;
};

/** Three rules per batch (slack-batches) on top of the ones admins write. */
export const MAX_RULES = 200;
export const MAX_TARGETS_PER_RULE = 20;
/** Slack writes per sync run (one run every two minutes); the rest wait for the next run. */
export const MAX_ADDS_PER_RUN = 60;
export const MAX_REMOVALS_PER_RUN = 20;
/** More removals than this at once wait for an admin: a rule or eligibility mistake mustn't empty channels. */
export const REMOVAL_PAUSE_THRESHOLD = 30;
/** Slack's channel and user group lists are read again when the saved copy is older than this. */
export const TARGETS_MAX_AGE_MS = 10 * 60_000;
/** A failed addition is tried again after this long (failures that need an admin aren't retried at all). */
export const RETRY_AFTER_MS = 10 * 60_000;
/** Slack refusals that won't change by trying again: an admin has to act ("Add again" retries). */
const PERMANENT_ADD_ERRORS = new Set(["user_is_restricted", "ura_max_channels", "is_archived", "cant_invite", "user_not_found", "user_disabled", "channel_not_found", "not_in_channel", "cant_invite_self", "restricted_action", "no_permission"]);
/** "left" rows are kept this long, so someone who left isn't added back when a rule is switched off and on. */
const LEFT_KEPT_MS = 90 * 86400_000;
export const SCHEDULES = [{ id: "full_time", label: "Full-time" }, { id: "part_time", label: "Part-time" }];
const SYNC_ACTOR = { id: "slack", name: "Slack sync" };
const CHANNEL_ID = /^[CG][A-Z0-9]{2,}$/;
const GROUP_ID = /^S[A-Z0-9]{2,}$/;

/**
 * - pending: wanted, not added yet (the next run adds it).
 * - added: the portal added them, so the portal removes them when they no longer qualify.
 * - preexisting: they were already there, or got in by themselves; the portal never removes them.
 * - left: they left, or someone removed them in Slack; the portal doesn't add them back by itself.
 * - removed: the portal removed them (kept as history).
 * - error: adding failed; lastError says why, and the next run tries again.
 */
export type GrantStatus = "pending" | "added" | "preexisting" | "left" | "removed" | "error";
type Grant = { _id: string; kind: TargetKind; targetId: string; slackUserId: string; status: GrantStatus; lastError?: string; permanent?: boolean; retryAt?: Date; addedAt?: Date; removedAt?: Date; updatedAt?: Date };
type Rule = {
  _id: string; name: string; audience: { programIds: string[]; schedules: string[]; batches: string[] }; test: boolean;
  channelIds: string[]; userGroupIds: string[]; keepAfterEnd: boolean; enabled: boolean;
  /** Set on the rules made with a batch's channels (slack-batches): that batch's name. */
  batchChannels: string | null;
  createdOn?: Date; updatedOn?: Date; updatedByName?: string;
};
type Want = { kind: TargetKind; targetId: string; reasons: string[] };

const text = (value: unknown) => (typeof value === "string" ? value : "");
const iso = (value: unknown) => (value instanceof Date ? value.toISOString() : null);
const message = (error: unknown) => String((error as Error)?.message || error).slice(0, 400);
const strings = (value: unknown, max: number) => [...new Set((Array.isArray(value) ? value : []).map(stringValue).filter(Boolean))].slice(0, max) as string[];
const targetKey = (kind: TargetKind, targetId: string) => `${kind}:${targetId}`;
const grantKey = (kind: TargetKind, targetId: string, slackUserId: string) => `${kind}:${targetId}#${slackUserId}`;
const splitKey = (key: string) => { const [kind, targetId] = key.split(":") as [TargetKind, string]; return { kind, targetId }; };

/** Advice for the Slack errors an admin can fix. */
export function slackAdvice(error: unknown) {
  const code = error instanceof SlackError ? error.code : "";
  if (code === "restricted_action") return "A Slack setting stops apps removing people from channels. In Slack admin → Settings & permissions → Channel Management, allow it.";
  if (code === "no_permission") return "The Slack app isn't allowed to do this. Check its permissions under OAuth & Permissions and reinstall it.";
  if (code === "permission_denied") return "A Slack setting stops the app changing user groups. In Slack admin → Settings & permissions → Permissions → User Groups, let Everyone manage them.";
  if (code === "cant_kick_from_general") return "Slack never lets anyone be removed from the workspace's general channel.";
  if (code === "is_archived") return "The channel is archived.";
  if (code === "user_is_restricted" || code === "ura_max_channels") return "They're a Slack guest and can't join more channels.";
  if (code === "not_in_channel" || code === "channel_not_found") return "The app isn't in this channel. Invite @Olentra Portal to it in Slack.";
  if (PLAN_ERRORS.has(code)) return "User groups need a paid Slack plan.";
  return message(error);
}

function normalizeRule(row: Row): Rule {
  const audience = row.audience && typeof row.audience === "object" ? row.audience : {};
  return {
    _id: row._id, name: text(row.name), test: row.test === true, keepAfterEnd: row.keepAfterEnd === true, enabled: row.enabled !== false, batchChannels: text(row.batchChannels) || null,
    audience: { programIds: strings(audience.programIds, 50), schedules: strings(audience.schedules, 2), batches: strings(audience.batches, 50) },
    channelIds: strings(row.channelIds, MAX_TARGETS_PER_RULE), userGroupIds: strings(row.userGroupIds, MAX_TARGETS_PER_RULE),
    createdOn: row.createdOn, updatedOn: row.updatedOn, updatedByName: text(row.updatedByName),
  };
}

/**
 * Channels and user groups from rules (role, schedule and batch → channels and @groups), plus
 * per-intern additions and exclusions. Every change is worked out again on each run from who is
 * still interning, compared with what Slack says, and written down in `slack_grants`, so:
 * - the portal only removes people it added itself, never anyone who was already there;
 * - someone who leaves a channel isn't forced back;
 * - when an internship ends, the portal removes what it added (except "keep after the internship" rules);
 * - a user group is rewritten from a fresh copy of its members, changing only the people the portal manages.
 */
export function createSlackChannels({ collection, slack, now, logger, people, record, nudge }: {
  collection: (name: string) => Collection<Row>;
  slack: SlackClient | null;
  now: () => number;
  logger: Logger;
  people: () => Promise<SlackPerson[]>;
  record: (actor: { id: string; name: string }, action: string, targetId: string, detail?: Document) => Promise<void>;
  /** Asks for a sync soon, so a change is applied in seconds. */
  nudge: () => void;
}) {
  const state = collection("slack_state"), rules = collection("slack_rules"), grants = collection("slack_grants"), overrides = collection("slack_overrides");
  const programs = collection("programs"), settings = collection("settings");
  const methods = new Set(["slack.targets", "slack.rules.list", "slack.rules.save", "slack.rules.delete", "slack.channel.create", "slack.usergroup.create", "slack.access", "slack.access.set"]);

  async function initialize() {
    await Promise.all([
      grants.createIndex({ slackUserId: 1 }),
      grants.createIndex({ kind: 1, targetId: 1 }),
      overrides.createIndex({ applicationId: 1 }),
    ]);
  }

  function requireSlack() {
    if (!slack) throw new DomainError("SERVICE_UNAVAILABLE", "Slack isn't connected yet. Set SLACK_ENABLED, SLACK_BOT_TOKEN and SLACK_SIGNING_SECRET on the server (see docs/slack-integration.md).");
    return slack;
  }

  async function readTargets() {
    const [channelRow, groupRow] = await Promise.all([state.findOne({ _id: "channels" }), state.findOne({ _id: "usergroups" })]);
    return {
      channels: (Array.isArray(channelRow?.channels) ? channelRow!.channels : []) as SlackChannel[],
      groups: (Array.isArray(groupRow?.groups) ? groupRow!.groups : []) as SlackUserGroup[],
      groupsAvailable: groupRow?.available !== false,
      syncedAt: channelRow?.syncedAt instanceof Date ? channelRow.syncedAt : null,
      error: text(channelRow?.error) || null,
    };
  }
  type Targets = Awaited<ReturnType<typeof readTargets>>;

  /** Re-reads Slack's channels and user groups when the saved copy is stale (or when forced). */
  async function refreshTargets(client: SlackClient, force: boolean): Promise<Targets> {
    const current = await readTargets();
    if (!force && !current.error && current.syncedAt && now() - current.syncedAt.getTime() < TARGETS_MAX_AGE_MS) return current;
    const at = new Date(now());
    let channels: SlackChannel[];
    try { channels = await client.listChannels(); }
    catch (error) {
      await state.updateOne({ _id: "channels" }, { $set: { error: message(error), failedAt: at } }, { upsert: true });
      throw error;
    }
    await state.updateOne({ _id: "channels" }, { $set: { channels, syncedAt: at }, $unset: { error: "", failedAt: "" } }, { upsert: true });
    let groups = current.groups, groupsAvailable = current.groupsAvailable;
    try { groups = await client.listUserGroups(); groupsAvailable = true; }
    catch (error) {
      if (error instanceof SlackError && PLAN_ERRORS.has(error.code)) { groups = []; groupsAvailable = false; }
      else logger.warn("Listing Slack user groups failed", { error: message(error) });
    }
    await state.updateOne({ _id: "usergroups" }, { $set: { groups, available: groupsAvailable, syncedAt: at } }, { upsert: true });
    return { channels, groups, groupsAvailable, syncedAt: at, error: null };
  }

  async function readRules(): Promise<Rule[]> {
    return (await rules.find({}).sort({ createdOn: 1 }).limit(MAX_RULES).toArray()).map(normalizeRule);
  }

  function audienceMatches(rule: Rule, person: SlackPerson) {
    const audience = rule.audience;
    const programId = text(person.app.programId), schedule = text(person.app.schedule), batch = person.batch;
    return (!audience.programIds.length || audience.programIds.includes(programId))
      && (!audience.schedules.length || audience.schedules.includes(schedule))
      && (!audience.batches.length || audience.batches.includes(batch));
  }
  /** The rules that apply to one application: real or test, audience, and still interning (or a keep-after rule). */
  const rulesFor = (person: SlackPerson, ruleList: Rule[]) => ruleList.filter(rule => rule.enabled && rule.test === (person.app.test === true) && audienceMatches(rule, person) && (person.eligible || rule.keepAfterEnd));

  /** What one application should have in Slack, and why. A deactivated account gets nothing. */
  function wantedFor(person: SlackPerson, ruleList: Rule[], personOverrides: Row[]) {
    const wanted = new Map<string, Want>(), excluded = new Set<string>();
    if (!person.account || person.account.deactivatedOn) return { wanted, excluded };
    const add = (kind: TargetKind, targetId: string, reason: string) => {
      const entry = wanted.get(targetKey(kind, targetId)) || { kind, targetId, reasons: [] };
      entry.reasons.push(reason);
      wanted.set(targetKey(kind, targetId), entry);
    };
    for (const rule of rulesFor(person, ruleList)) {
      for (const channelId of rule.channelIds) add("channel", channelId, `rule:${rule._id}`);
      for (const groupId of rule.userGroupIds) add("usergroup", groupId, `rule:${rule._id}`);
    }
    for (const row of personOverrides) {
      const kind = row.kind === "usergroup" ? "usergroup" : "channel", targetId = text(row.targetId);
      // Added by hand while interning; an internship's end takes it away like any other access.
      if (row.mode === "add" && person.eligible) add(kind, targetId, "manual");
      if (row.mode === "remove") { wanted.delete(targetKey(kind, targetId)); excluded.add(targetKey(kind, targetId)); }
    }
    return { wanted, excluded };
  }

  async function overridesByApplication() {
    const rows = await overrides.find({}).limit(50_000).toArray();
    const by = new Map<string, Row[]>();
    for (const row of rows) by.set(text(row.applicationId), [...(by.get(text(row.applicationId)) || []), row]);
    return by;
  }

  /** Linked applications grouped by Slack account (one person can hold applications for several roles). */
  function byAccount(everyone: SlackPerson[]) {
    const map = new Map<string, SlackPerson[]>();
    for (const person of everyone) if (person.account) map.set(person.account.id, [...(map.get(person.account.id) || []), person]);
    return map;
  }
  /** What one person should have: every one of their applications' wants combined, minus an exception made on any of them. */
  function wantedForAccount(apps: SlackPerson[], ruleList: Rule[], overridesBy: Map<string, Row[]>) {
    const wanted = new Map<string, Want>(), excluded = new Set<string>();
    for (const person of apps) {
      const own = wantedFor(person, ruleList, overridesBy.get(person.app._id) || []);
      for (const [key, want] of own.wanted) { const entry = wanted.get(key) || { ...want, reasons: [] }; entry.reasons.push(...want.reasons); wanted.set(key, entry); }
      for (const key of own.excluded) excluded.add(key);
    }
    for (const key of excluded) wanted.delete(key);
    return { wanted, excluded };
  }

  /** Grant key → what should exist, for every linked Slack account. */
  async function desiredState(everyone: SlackPerson[]) {
    const [ruleList, overridesBy] = await Promise.all([readRules(), overridesByApplication()]);
    const desired = new Map<string, Want & { slackUserId: string; applicationIds: string[] }>();
    for (const [slackUserId, apps] of byAccount(everyone)) {
      const { wanted } = wantedForAccount(apps, ruleList, overridesBy);
      for (const want of wanted.values()) desired.set(grantKey(want.kind, want.targetId, slackUserId), { ...want, slackUserId, applicationIds: apps.map(person => person.app._id) });
    }
    return { desired, ruleList, overridesBy };
  }

  function targetName(kind: TargetKind, targetId: string, targets: Targets) {
    if (kind === "channel") { const channel = targets.channels.find(entry => entry.id === targetId); return channel ? `#${channel.name}` : targetId; }
    const group = targets.groups.find(entry => entry.id === targetId);
    return group ? `@${group.handle}` : targetId;
  }

  /** Why the app can't add people to a channel or group right now (null when it can). */
  function targetProblem(kind: TargetKind, targetId: string, targets: Targets): string | null {
    if (kind === "channel") {
      const channel = targets.channels.find(entry => entry.id === targetId);
      if (!channel) return "The app can't see this channel any more: it was deleted, or it's private and @Olentra Portal was removed from it. Invite the app to it in Slack.";
      if (channel.isArchived) return `#${channel.name} is archived.`;
      if (channel.isPrivate && !channel.botIsMember) return `Invite @Olentra Portal to #${channel.name} in Slack so it can add people there.`;
      return null;
    }
    if (!targets.groupsAvailable) return "User groups need a paid Slack plan.";
    const group = targets.groups.find(entry => entry.id === targetId);
    if (!group) return "This user group no longer exists in Slack.";
    if (group.disabled) return `@${group.handle} is turned off in Slack.`;
    return null;
  }

  async function setGrant(key: string, fields: Partial<Grant>, unset: string[] = []) {
    const { kind, targetId } = splitKey(key.split("#")[0]!), slackUserId = key.split("#")[1]!;
    await grants.updateOne({ _id: key }, {
      $set: { kind, targetId, slackUserId, ...fields, updatedAt: new Date(now()) },
      ...(unset.length ? { $unset: Object.fromEntries(unset.map(field => [field, ""])) } : {}),
    }, { upsert: true });
  }

  /**
   * One pass: works out who should be where, reads the members of every channel and group involved,
   * then adds and removes within the per-run limits. Returns what it did.
   */
  async function apply(client: SlackClient, everyone: SlackPerson[], members: SlackMember[], { force = false, confirmRemovals = false, approvedBy = null }: { force?: boolean; confirmRemovals?: boolean; approvedBy?: { id: string; name: string } | null } = {}) {
    const result = { added: 0, removed: 0, errors: 0, waiting: 0, removalsWaiting: 0, paused: 0 };
    const { desired } = await desiredState(everyone);
    const existing = await grants.find({}).limit(200_000).toArray() as unknown as Grant[];
    const managed = existing.filter(grant => grant.status !== "removed");
    if (!desired.size && !managed.length) {
      await state.updateOne({ _id: "access" }, { $set: { appliedAt: new Date(now()) }, $unset: { removalsPaused: "", removalsApproved: "", error: "" } }, { upsert: true });
      return result;
    }
    const targets = await refreshTargets(client, force);
    const at = new Date(now());
    const grantBy = new Map(existing.map(grant => [grant._id, grant]));
    const memberBy = new Map(members.map(member => [member.id, member]));
    const appsBySlackUser = new Map<string, Row[]>();
    for (const person of everyone) if (person.account) appsBySlackUser.set(person.account.id, [...(appsBySlackUser.get(person.account.id) || []), person.app]);
    const who = (slackUserId: string) => {
      const app = appsBySlackUser.get(slackUserId)?.[0], member = memberBy.get(slackUserId);
      return { targetId: app?._id || slackUserId, detail: { name: text(app?.name), slackUserId, slackName: member ? memberName(member) : "" } };
    };

    // Who is in each channel and group involved right now (null: the app can't reach it).
    const involved = new Set<string>([...desired.values()].map(want => targetKey(want.kind, want.targetId)));
    for (const grant of managed) if (grant.status === "added") involved.add(targetKey(grant.kind, grant.targetId));
    const actual = new Map<string, Set<string> | null>(), unreachable = new Map<string, string>();
    for (const key of involved) {
      const { kind, targetId } = splitKey(key);
      const problem = targetProblem(kind, targetId, targets);
      if (problem) { actual.set(key, null); unreachable.set(key, problem); continue; }
      try {
        if (kind === "channel") {
          const channel = targets.channels.find(entry => entry.id === targetId)!;
          // The app has to be in a public channel to add people to it.
          if (!channel.botIsMember) { await client.joinChannel(targetId); channel.botIsMember = true; await state.updateOne({ _id: "channels" }, { $set: { channels: targets.channels } }); }
          actual.set(key, new Set(await client.channelMembers(targetId)));
        } else {
          actual.set(key, new Set(targets.groups.find(entry => entry.id === targetId)!.userIds));
        }
      } catch (error) {
        actual.set(key, null);
        unreachable.set(key, slackAdvice(error));
      }
    }

    // Removals: people the portal added who no longer qualify and are still there.
    const due = managed.filter(grant => grant.status === "added" && !desired.has(grant._id) && actual.get(targetKey(grant.kind, grant.targetId))?.has(grant.slackUserId));
    // An admin's approval covers the whole wave they saw, across the runs it takes; a bigger wave asks again.
    const accessRow = await state.findOne({ _id: "access" });
    const approved = typeof accessRow?.removalsApproved?.count === "number" ? accessRow.removalsApproved.count as number : 0;
    const paused = due.length > REMOVAL_PAUSE_THRESHOLD && !confirmRemovals && !(approved && due.length <= approved);
    const newlyApproved = confirmRemovals && due.length > REMOVAL_PAUSE_THRESHOLD;
    if (newlyApproved) await record(approvedBy || SYNC_ACTOR, "slack.removalsApproved", "slack", { count: due.length });
    result.paused = paused ? due.length : 0;
    const groupChanges = new Map<string, { add: Set<string>; remove: Set<string> }>();
    const changesFor = (groupId: string) => { if (!groupChanges.has(groupId)) groupChanges.set(groupId, { add: new Set(), remove: new Set() }); return groupChanges.get(groupId)!; };
    let addsLeft = MAX_ADDS_PER_RUN, removalsLeft = paused ? 0 : MAX_REMOVALS_PER_RUN;

    // New and waiting additions go first; failed ones are retried after them (and not before RETRY_AFTER_MS).
    const ordered = [...desired].sort(([a], [b]) => Number(grantBy.get(a)?.status === "error") - Number(grantBy.get(b)?.status === "error"));
    for (const [key, want] of ordered) {
      const tkey = targetKey(want.kind, want.targetId), inTarget = actual.get(tkey), grant = grantBy.get(key);
      // No user groups on this plan (the Free plan): Setup says so once, rather than a failure per intern and group.
      if (want.kind === "usergroup" && !targets.groupsAvailable) {
        if (grant?.status === "error" || grant?.status === "pending") await grants.deleteOne({ _id: key });
        continue;
      }
      if (!inTarget) {
        if (grant?.status !== "added" && grant?.status !== "preexisting" && grant?.status !== "left") { await setGrant(key, { status: "error", lastError: unreachable.get(tkey) || "Slack couldn't be reached." }); result.errors++; }
        continue;
      }
      if (inTarget.has(want.slackUserId)) {
        // Already there without the portal adding them (or they came back): never removed by the portal.
        if (!grant || (grant.status !== "added" && grant.status !== "preexisting")) await setGrant(key, { status: "preexisting" }, ["lastError"]);
        continue;
      }
      if (grant && (grant.status === "added" || grant.status === "preexisting" || grant.status === "left")) {
        // They left, or someone removed them in Slack: not forced back. An admin can add them again.
        if (grant.status !== "left") await setGrant(key, { status: "left" }, ["lastError"]);
        continue;
      }
      if (want.kind === "usergroup" && memberBy.get(want.slackUserId)?.guest) {
        if (grant?.lastError !== "Slack doesn't allow guests in user groups.") await setGrant(key, { status: "error", lastError: "Slack doesn't allow guests in user groups." });
        result.errors++;
        continue;
      }
      if (grant?.status === "error" && (grant.permanent || (grant.retryAt instanceof Date && grant.retryAt.getTime() > now()))) { result.errors++; continue; }
      if (addsLeft <= 0) { if (!grant) await setGrant(key, { status: "pending" }); result.waiting++; continue; }
      addsLeft--;
      if (want.kind === "usergroup") { changesFor(want.targetId).add.add(want.slackUserId); continue; }
      try {
        await client.invite(want.targetId, want.slackUserId);
        inTarget.add(want.slackUserId);
        await setGrant(key, { status: "added", addedAt: at }, ["lastError", "removedAt", "permanent", "retryAt"]);
        result.added++;
        const person = who(want.slackUserId);
        await record(SYNC_ACTOR, "slack.channelAdded", person.targetId, { ...person.detail, channel: targetName("channel", want.targetId, targets), why: want.reasons.includes("manual") ? "manual" : "rule" });
      } catch (error) {
        await setGrant(key, { status: "error", lastError: slackAdvice(error), permanent: error instanceof SlackError && PERMANENT_ADD_ERRORS.has(error.code), retryAt: new Date(now() + RETRY_AFTER_MS) });
        result.errors++;
      }
    }

    for (const grant of due) {
      if (removalsLeft <= 0) { result.removalsWaiting++; continue; }
      if (grant.kind === "usergroup") { changesFor(grant.targetId).remove.add(grant.slackUserId); removalsLeft--; continue; }
      removalsLeft--;
      try {
        await client.kick(grant.targetId, grant.slackUserId);
        actual.get(targetKey(grant.kind, grant.targetId))?.delete(grant.slackUserId);
        await setGrant(grant._id, { status: "removed", removedAt: at }, ["lastError"]);
        result.removed++;
        const person = who(grant.slackUserId);
        await record(SYNC_ACTOR, "slack.channelRemoved", person.targetId, { ...person.detail, channel: targetName("channel", grant.targetId, targets) });
      } catch (error) {
        await setGrant(grant._id, { lastError: slackAdvice(error) });
        result.errors++;
      }
    }

    // User groups: Slack replaces the whole member list, so start from a fresh copy and change only the portal's people.
    for (const [groupId, change] of groupChanges) {
      const groupName = targetName("usergroup", groupId, targets);
      try {
        const current = await client.userGroupMembers(groupId);
        const fresh = new Set(current);
        // Judged against the fresh list: someone already in was not added by the portal; someone already gone needs no removal.
        for (const userId of [...change.add].filter(userId => fresh.has(userId))) { change.add.delete(userId); await setGrant(grantKey("usergroup", groupId, userId), { status: "preexisting" }, ["lastError", "permanent", "retryAt"]); }
        for (const userId of [...change.remove].filter(userId => !fresh.has(userId))) { change.remove.delete(userId); await setGrant(grantKey("usergroup", groupId, userId), { status: "removed", removedAt: at }, ["lastError"]); }
        const next = new Set(current);
        for (const userId of change.add) next.add(userId);
        for (const userId of change.remove) next.delete(userId);
        const keepOne = next.size === 0;
        if (keepOne) for (const userId of change.remove) next.add(userId);
        const changed = next.size !== current.length || current.some(userId => !next.has(userId));
        if (changed) await client.setUserGroupMembers(groupId, [...next]);
        const group = targets.groups.find(entry => entry.id === groupId);
        if (group) { group.userIds = [...next]; await state.updateOne({ _id: "usergroups" }, { $set: { groups: targets.groups } }); }
        for (const userId of change.add) {
          await setGrant(grantKey("usergroup", groupId, userId), { status: "added", addedAt: at }, ["lastError", "removedAt", "permanent", "retryAt"]);
          result.added++;
          const person = who(userId);
          await record(SYNC_ACTOR, "slack.groupAdded", person.targetId, { ...person.detail, group: groupName });
        }
        for (const userId of change.remove) {
          if (keepOne) { await setGrant(grantKey("usergroup", groupId, userId), { lastError: "Slack doesn't allow an empty user group. Turn the group off in Slack instead." }); result.errors++; continue; }
          await setGrant(grantKey("usergroup", groupId, userId), { status: "removed", removedAt: at }, ["lastError"]);
          result.removed++;
          const person = who(userId);
          await record(SYNC_ACTOR, "slack.groupRemoved", person.targetId, { ...person.detail, group: groupName });
        }
      } catch (error) {
        const advice = slackAdvice(error);
        for (const userId of change.add) await setGrant(grantKey("usergroup", groupId, userId), { status: "error", lastError: advice, permanent: error instanceof SlackError && PERMANENT_ADD_ERRORS.has(error.code), retryAt: new Date(now() + RETRY_AFTER_MS) });
        for (const userId of change.remove) await setGrant(grantKey("usergroup", groupId, userId), { lastError: advice });
        result.errors += change.add.size + change.remove.size;
      }
    }

    // Rows nobody wants any more: already gone, or never the portal's to remove.
    for (const grant of managed) {
      if (desired.has(grant._id)) continue;
      if (grant.status === "added") {
        const inTarget = actual.get(targetKey(grant.kind, grant.targetId));
        if (inTarget && !inTarget.has(grant.slackUserId)) await setGrant(grant._id, { status: "removed", removedAt: at });
        continue;
      }
      // Someone who left stays "left" even while nobody wants it, so switching a rule off and on doesn't push them back in.
      if (grant.status === "left") continue;
      await grants.deleteOne({ _id: grant._id });
    }
    await grants.deleteMany({ status: "removed", removedAt: { $lt: new Date(now() - 90 * 86400_000) } });
    await grants.deleteMany({ status: "left", updatedAt: { $lt: new Date(now() - LEFT_KEPT_MS) } });
    const waveDone = !paused && result.removalsWaiting === 0;
    await state.updateOne({ _id: "access" }, {
      $set: { appliedAt: at, ...(paused ? { removalsPaused: due.length } : {}), ...(newlyApproved && !waveDone ? { removalsApproved: { count: due.length, at, by: approvedBy?.id ?? null, byName: approvedBy?.name ?? null } } : {}) },
      $unset: { error: "", ...(paused ? {} : { removalsPaused: "" }), ...(waveDone ? { removalsApproved: "" } : {}) },
    }, { upsert: true });
    return result;
  }

  /** Problems an admin should know about, for the Setup tab. */
  async function problems() {
    const [access, targets, ruleList, errorCount] = await Promise.all([state.findOne({ _id: "access" }), readTargets(), readRules(), grants.countDocuments({ status: "error" })]);
    const list: { code: string; message: string }[] = [];
    if (typeof access?.removalsPaused === "number") list.push({ code: "removals_paused", message: `Removals are paused: ${access.removalsPaused} people would be taken out of channels or groups at once. Check the access rules, then press "Apply removals".` });
    if (access?.error) list.push({ code: "access_failed", message: text(access.error) });
    const broken = ruleList.filter(rule => rule.enabled && [...rule.channelIds.map(targetId => targetProblem("channel", targetId, targets)), ...rule.userGroupIds.map(targetId => targetProblem("usergroup", targetId, targets))].some(Boolean));
    if (broken.length) list.push({ code: "rule_targets", message: `${broken.length === 1 ? `The rule "${broken[0]!.name}" has` : `${broken.length} rules have`} a channel or group the app can't use. Open Access rules to see why.` });
    if (errorCount) list.push({ code: "access_errors", message: `${errorCount} ${errorCount === 1 ? "addition" : "additions"} to channels or groups failed. The Interns tab shows who and why.` });
    return list;
  }

  /** Per application: how many channels and groups they should be in, are in, and couldn't be added to. */
  async function summaries(everyone: SlackPerson[]) {
    const [ruleList, overridesBy, grantRows, groupRow] = await Promise.all([readRules(), overridesByApplication(), grants.find({ status: { $ne: "removed" } }).limit(200_000).toArray(), state.findOne({ _id: "usergroups" })]);
    const grantBy = new Map(grantRows.map(row => [row._id, row as unknown as Grant]));
    // Without user groups on the plan, only channels count.
    const groupsAvailable = groupRow?.available !== false;
    const out = new Map<string, { wanted: number; done: number; waiting: number; problems: number }>();
    for (const [slackUserId, apps] of byAccount(everyone)) {
      const wants = [...wantedForAccount(apps, ruleList, overridesBy).wanted.values()].filter(want => groupsAvailable || want.kind !== "usergroup");
      const summary = { wanted: wants.length, done: 0, waiting: 0, problems: 0 };
      for (const want of wants) {
        const status = grantBy.get(grantKey(want.kind, want.targetId, slackUserId))?.status;
        if (status === "added" || status === "preexisting") summary.done++;
        else if (status === "error") summary.problems++;
        else if (status !== "left") summary.waiting++;
      }
      for (const person of apps) out.set(person.app._id, summary);
    }
    return out;
  }

  function validateRule(input: Record<string, any>, targets: Targets) {
    const name = stringValue(input.name).slice(0, 80);
    if (!name) throw new DomainError("INVALID_REQUEST", "Give the rule a name.");
    const audience = input.audience && typeof input.audience === "object" ? input.audience : {};
    const programIds = strings(audience.programIds, 50), batches = strings(audience.batches, 50).map(batch => batch.slice(0, 60));
    const schedules = strings(audience.schedules, 2);
    if (schedules.some(schedule => !SCHEDULES.some(entry => entry.id === schedule))) throw new DomainError("INVALID_REQUEST", "Choose full-time, part-time or both.");
    if (programIds.some(programId => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(programId))) throw new DomainError("INVALID_REQUEST", "Choose roles from the list.");
    const channelIds = strings(input.channelIds, MAX_TARGETS_PER_RULE + 1), userGroupIds = strings(input.userGroupIds, MAX_TARGETS_PER_RULE + 1);
    if (channelIds.length > MAX_TARGETS_PER_RULE || userGroupIds.length > MAX_TARGETS_PER_RULE) throw new DomainError("INVALID_REQUEST", `A rule can have at most ${MAX_TARGETS_PER_RULE} channels and ${MAX_TARGETS_PER_RULE} user groups.`);
    if (!channelIds.length && !userGroupIds.length) throw new DomainError("INVALID_REQUEST", "Choose at least one channel or user group.");
    for (const channelId of channelIds) {
      const channel = targets.channels.find(entry => entry.id === channelId);
      if (!CHANNEL_ID.test(channelId) || !channel) throw new DomainError("INVALID_REQUEST", "Choose channels from the list. If one is missing, press Refresh, or invite @Olentra Portal to it if it's private.");
      if (channel.isGeneral) throw new DomainError("INVALID_REQUEST", `Everyone is already in #${channel.name}, so it can't be part of a rule.`);
    }
    if (userGroupIds.length && !targets.groupsAvailable) throw new DomainError("INVALID_REQUEST", "User groups need a paid Slack plan.");
    for (const groupId of userGroupIds) if (!GROUP_ID.test(groupId) || !targets.groups.some(entry => entry.id === groupId)) throw new DomainError("INVALID_REQUEST", "Choose user groups from the list. If one is missing, press Refresh.");
    return { name, audience: { programIds, schedules, batches }, channelIds, userGroupIds, keepAfterEnd: input.keepAfterEnd === true, enabled: input.enabled !== false };
  }

  async function options(everyone: SlackPerson[]) {
    const [programRows, config] = await Promise.all([programs.find({}, { projection: { name: 1, order: 1 } }).limit(100).toArray(), settings.findOne({ _id: "program" }, { projection: { defaultBatch: 1 } })]);
    const batches = new Set<string>([text(config?.defaultBatch), ...everyone.map(person => person.batch)].filter(Boolean));
    return {
      programs: programRows.sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0)).map(row => ({ id: row._id, name: text(row.name) || row._id })),
      schedules: SCHEDULES,
      batches: [...batches].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
    };
  }

  function ruleView(rule: Rule, everyone: SlackPerson[], targets: Targets) {
    const matching = everyone.filter(person => person.eligible && rule.test === (person.app.test === true) && audienceMatches(rule, person));
    return {
      id: rule._id, name: rule.name, audience: rule.audience, keepAfterEnd: rule.keepAfterEnd, enabled: rule.enabled, batchChannels: rule.batchChannels,
      channels: rule.channelIds.map(targetId => ({ id: targetId, name: targetName("channel", targetId, targets), problem: targetProblem("channel", targetId, targets) })),
      userGroups: rule.userGroupIds.map(targetId => ({ id: targetId, name: targetName("usergroup", targetId, targets), problem: targetProblem("usergroup", targetId, targets) })),
      matches: matching.length, inSlack: matching.filter(person => person.account && !person.account.deactivatedOn).length,
      updatedOn: iso(rule.updatedOn), updatedByName: rule.updatedByName || null,
    };
  }

  async function listRules(params: Record<string, any>, actor: Principal) {
    const test = dataScope(params, actor) === "test";
    const [ruleList, everyone, targets] = await Promise.all([readRules(), people(), readTargets()]);
    return {
      rules: ruleList.filter(rule => rule.test === test).map(rule => ruleView(rule, everyone, targets)),
      options: await options(everyone),
      userGroupsAvailable: targets.groupsAvailable,
      limit: MAX_RULES,
    };
  }

  async function saveRule(params: Record<string, any>, actor: Principal) {
    const targets = await readTargets();
    const fields = validateRule(params, targets);
    const test = dataScope(params, actor) === "test";
    const existingId = stringValue(params.id), at = new Date(now());
    const ruleId = existingId || id("SLR");
    if (existingId) {
      const existing = await rules.findOne({ _id: existingId });
      if (!existing || (existing.test === true) !== test) throw new DomainError("NOT_FOUND", "This rule no longer exists.");
      await rules.updateOne({ _id: existingId }, { $set: { ...fields, updatedOn: at, updatedBy: actor.id, updatedByName: actor.name } });
    } else {
      if (await rules.countDocuments({}) >= MAX_RULES) throw new DomainError("CONFLICT", `There can be at most ${MAX_RULES} access rules.`);
      await rules.insertOne({ _id: ruleId, ...fields, test, createdOn: at, createdBy: actor.id, createdByName: actor.name, updatedOn: at, updatedBy: actor.id, updatedByName: actor.name });
    }
    const saved = normalizeRule((await rules.findOne({ _id: ruleId }))!);
    await record(actor, "slack.ruleSaved", saved._id, { name: saved.name, created: !existingId, channels: saved.channelIds.map(targetId => targetName("channel", targetId, targets)), groups: saved.userGroupIds.map(targetId => targetName("usergroup", targetId, targets)) });
    nudge();
    return ruleView(saved, await people(), targets);
  }

  async function deleteRule(params: Record<string, any>, actor: Principal) {
    const ruleId = stringValue(params.id);
    const existing = ruleId ? await rules.findOne({ _id: ruleId }) : null;
    if (!existing || (existing.test === true) !== (dataScope(params, actor) === "test")) throw new DomainError("NOT_FOUND", "This rule no longer exists.");
    await rules.deleteOne({ _id: ruleId });
    await record(actor, "slack.ruleDeleted", ruleId, { name: text(existing.name) });
    nudge();
    return { deleted: true, id: ruleId };
  }

  async function listTargets(params: Record<string, any>) {
    let targets = await readTargets();
    if (params.refresh === true && slack) targets = await refreshTargets(slack, true).catch(error => { throw new DomainError("SERVICE_UNAVAILABLE", slackAdvice(error)); });
    const ruleList = await readRules();
    const usedBy = (kind: TargetKind, targetId: string) => ruleList.filter(rule => (kind === "channel" ? rule.channelIds : rule.userGroupIds).includes(targetId)).map(rule => rule.name);
    return {
      channels: targets.channels.filter(channel => !channel.isArchived).sort((a, b) => a.name.localeCompare(b.name)).map(channel => ({ ...channel, usedBy: usedBy("channel", channel.id) })),
      userGroups: targets.groups.filter(group => !group.disabled).sort((a, b) => a.handle.localeCompare(b.handle)).map(group => ({ id: group.id, handle: group.handle, name: group.name, description: group.description, members: group.userIds.length, usedBy: usedBy("usergroup", group.id) })),
      userGroupsAvailable: targets.groupsAvailable,
      syncedAt: iso(targets.syncedAt),
      error: targets.error,
    };
  }

  async function createChannel(params: Record<string, any>, actor: Principal) {
    const client = requireSlack();
    // Slack channel names: lower case, no spaces or full stops, at most 80 characters.
    const name = stringValue(params.name).toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9_-]/g, "").replace(/-{2,}/g, "-").replace(/^-|-$/g, "").slice(0, 80);
    if (!name) throw new DomainError("INVALID_REQUEST", "Give the channel a name (letters, numbers and hyphens).");
    let channel: SlackChannel;
    try { channel = await client.createChannel(name, params.isPrivate === true); }
    catch (error) {
      if (error instanceof SlackError && error.code === "name_taken") throw new DomainError("CONFLICT", `There's already a channel called #${name}. Pick it from the list instead.`);
      throw new DomainError("SERVICE_UNAVAILABLE", slackAdvice(error));
    }
    const targets = await readTargets();
    await state.updateOne({ _id: "channels" }, { $set: { channels: [...targets.channels.filter(entry => entry.id !== channel.id), { ...channel, botIsMember: true }] } }, { upsert: true });
    await record(actor, "slack.channelCreated", channel.id, { channel: `#${channel.name}`, private: channel.isPrivate });
    return { ...channel, botIsMember: true };
  }

  async function createUserGroup(params: Record<string, any>, actor: Principal) {
    const client = requireSlack();
    const name = stringValue(params.name).slice(0, 80);
    const handle = stringValue(params.handle).replace(/^@/, "").toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9._-]/g, "").slice(0, 21);
    if (!name || !handle) throw new DomainError("INVALID_REQUEST", "Give the user group a name and an @handle (letters, numbers, hyphens).");
    let group: SlackUserGroup;
    try { group = await client.createUserGroup({ name, handle, description: stringValue(params.description).slice(0, 140) }); }
    catch (error) {
      if (error instanceof SlackError && /already_exists|taken/.test(error.code)) throw new DomainError("CONFLICT", `A user group with that name or @${handle} already exists. Pick it from the list instead.`);
      throw new DomainError("SERVICE_UNAVAILABLE", slackAdvice(error));
    }
    const targets = await readTargets();
    await state.updateOne({ _id: "usergroups" }, { $set: { groups: [...targets.groups.filter(entry => entry.id !== group.id), group], available: true } }, { upsert: true });
    await record(actor, "slack.groupCreated", group.id, { group: `@${group.handle}`, name: group.name });
    return { id: group.id, handle: group.handle, name: group.name, description: group.description, members: group.userIds.length, usedBy: [] };
  }

  async function personFor(applicationId: string) {
    if (!applicationId) throw new DomainError("INVALID_REQUEST", "Choose an intern.");
    const person = (await people()).find(entry => entry.app._id === applicationId);
    if (!person) throw new DomainError("NOT_FOUND", "This intern hasn't accepted an offer, so they aren't managed here.");
    return person;
  }

  /** Every application linked to the same Slack account as this one (just this one when it isn't linked). */
  async function samePerson(person: SlackPerson) {
    if (!person.account) return [person];
    return (await people()).filter(entry => entry.account?.id === person.account!.id);
  }

  /** How many channel and group memberships the portal added for a Slack account (what unlinking it would take back). */
  const addedCount = (slackUserId: string) => grants.countDocuments({ slackUserId, status: "added" });

  /** One intern's channels and groups: what they should have, why, and where it stands. */
  async function access(params: Record<string, any>) {
    const person = await personFor(stringValue(params.applicationId));
    const [ruleList, overridesBy, targets, apps] = await Promise.all([readRules(), overridesByApplication(), readTargets(), samePerson(person)]);
    // The person, not just this application: a Slack account gets what all their applications want.
    const { wanted, excluded } = person.account ? wantedForAccount(apps, ruleList, overridesBy) : wantedFor(person, ruleList, overridesBy.get(person.app._id) || []);
    const ruleNames = new Map(ruleList.map(rule => [rule._id, rule.name]));
    const grantRows = person.account ? await grants.find({ slackUserId: person.account.id }).toArray() as unknown as Grant[] : [];
    const grantBy = new Map(grantRows.map(row => [targetKey(row.kind, row.targetId), row]));
    // Everything that's wanted, excluded by hand, or still on record.
    const keys = new Set<string>([...wanted.keys(), ...excluded, ...grantRows.filter(row => row.status !== "removed").map(row => targetKey(row.kind, row.targetId))]);
    const ruleWants = new Set<string>();
    for (const rule of apps.flatMap(entry => rulesFor(entry, ruleList))) for (const key of [...rule.channelIds.map(targetId => targetKey("channel", targetId)), ...rule.userGroupIds.map(targetId => targetKey("usergroup", targetId))]) ruleWants.add(key);
    const items = [...keys].map(key => {
      const { kind, targetId } = splitKey(key), want = wanted.get(key), grant = grantBy.get(key);
      const status = excluded.has(key) ? (grant?.status === "added" ? "removing" : "excluded")
        : !want ? (grant?.status === "added" ? "removing" : grant?.status === "preexisting" ? "in" : "not_added")
        : grant?.status === "added" || grant?.status === "preexisting" ? "in" : grant?.status === "left" ? "left" : grant?.status === "error" ? "error" : "adding";
      return {
        kind, id: targetId, name: targetName(kind, targetId, targets), status, lastError: status === "error" ? text(grant?.lastError) || null : null,
        reasons: (want?.reasons || []).map(reason => reason === "manual" ? { type: "manual" } : { type: "rule", id: reason.slice(5), name: ruleNames.get(reason.slice(5)) || "A rule" }),
        byRule: ruleWants.has(key), problem: targetProblem(kind, targetId, targets),
      };
    }).sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
    return { applicationId: person.app._id, name: text(person.app.name), eligible: person.eligible, inSlack: Boolean(person.account && !person.account.deactivatedOn), items };
  }

  /** Adds one channel or group for one intern, or takes it away (an exclusion when a rule wants it). */
  async function setAccess(params: Record<string, any>, actor: Principal) {
    const person = await personFor(stringValue(params.applicationId));
    const kind: TargetKind = params.kind === "usergroup" ? "usergroup" : "channel";
    const targetId = stringValue(params.targetId), on = params.on === true;
    const targets = await readTargets();
    if (!(kind === "channel" ? CHANNEL_ID : GROUP_ID).test(targetId)) throw new DomainError("INVALID_REQUEST", "Choose a channel or user group.");
    if (on) {
      if (!person.eligible) throw new DomainError("CONFLICT", "This internship has ended, so the portal won't add them anywhere new. Use a rule with \"keep after the internship\" for alumni channels.");
      const problem = targetProblem(kind, targetId, targets);
      if (problem) throw new DomainError("CONFLICT", problem);
      if (kind === "channel" && targets.channels.find(entry => entry.id === targetId)?.isGeneral) throw new DomainError("INVALID_REQUEST", "Everyone is already in the general channel.");
    }
    const [ruleList, apps] = await Promise.all([readRules(), samePerson(person)]);
    const ruleWants = apps.flatMap(entry => rulesFor(entry, ruleList)).some(rule => (kind === "channel" ? rule.channelIds : rule.userGroupIds).includes(targetId));
    const overrideId = `${person.app._id}#${targetKey(kind, targetId)}`, at = new Date(now());
    // Exceptions and additions on the person's other applications for this target are replaced by this decision.
    const others = apps.filter(entry => entry.app._id !== person.app._id).map(entry => `${entry.app._id}#${targetKey(kind, targetId)}`);
    if (others.length) await overrides.deleteMany({ _id: { $in: others } });
    if (on && ruleWants) await overrides.deleteOne({ _id: overrideId });
    else if (on) await overrides.updateOne({ _id: overrideId }, { $set: { applicationId: person.app._id, kind, targetId, mode: "add", by: actor.id, byName: actor.name, on: at } }, { upsert: true });
    else if (ruleWants) await overrides.updateOne({ _id: overrideId }, { $set: { applicationId: person.app._id, kind, targetId, mode: "remove", by: actor.id, byName: actor.name, on: at } }, { upsert: true });
    else await overrides.deleteOne({ _id: overrideId });
    // Adding again after they left (or after a failure) starts over.
    if (on && person.account) {
      const grant = await grants.findOne({ _id: grantKey(kind, targetId, person.account.id) });
      if (grant && (grant.status === "left" || grant.status === "error" || grant.status === "removed")) await grants.deleteOne({ _id: grant._id });
    }
    await record(actor, on ? "slack.accessAdded" : "slack.accessRemoved", person.app._id, { name: text(person.app.name), [kind === "channel" ? "channel" : "group"]: targetName(kind, targetId, targets) });
    nudge();
    return access({ applicationId: person.app._id });
  }

  /** "#name" of each channel the portal put someone in (or found them in). */
  async function channelNamesFor(slackUserId: string) {
    const [rows, targets] = await Promise.all([grants.find({ slackUserId, kind: "channel", status: { $in: ["added", "preexisting"] } }).toArray(), readTargets()]);
    return rows.map(row => targets.channels.find(channel => channel.id === row.targetId)).filter((channel): channel is SlackChannel => Boolean(channel) && !channel!.isArchived).map(channel => `#${channel.name}`).sort();
  }

  /** The channels the portal put someone in (or found them in), with links that open Slack, for their own portal. */
  async function channelsFor(slackUserId: string, workspaceUrl: string) {
    const [rows, targets] = await Promise.all([grants.find({ slackUserId, kind: "channel", status: { $in: ["added", "preexisting"] } }).toArray(), readTargets()]);
    return rows
      .map(row => targets.channels.find(channel => channel.id === row.targetId))
      .filter((channel): channel is SlackChannel => Boolean(channel) && !channel!.isArchived)
      .map(channel => ({ name: `#${channel.name}`, url: `${workspaceUrl}archives/${channel.id}` }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async function execute(method: string, params: Record<string, any>, actor: Principal): Promise<any> {
    if (method === "slack.targets") return listTargets(params);
    if (method === "slack.rules.list") return listRules(params, actor);
    if (method === "slack.rules.save") return saveRule(params, actor);
    if (method === "slack.rules.delete") return deleteRule(params, actor);
    if (method === "slack.channel.create") return createChannel(params, actor);
    if (method === "slack.usergroup.create") return createUserGroup(params, actor);
    if (method === "slack.access") return access(params);
    if (method === "slack.access.set") return setAccess(params, actor);
    throw new DomainError("INVALID_REQUEST", "Unknown Slack action.");
  }

  return { initialize, supports: (method: string) => methods.has(method), execute, apply, problems, summaries, readTargets, refreshTargets, channelsFor, channelNamesFor, addedCount };
}
export type SlackChannels = ReturnType<typeof createSlackChannels>;
