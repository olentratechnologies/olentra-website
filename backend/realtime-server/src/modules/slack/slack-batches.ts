import type { Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import { id, stringValue } from "../../shared/ids";
import type { Principal } from "../../shared/principal";
import { compareBatches } from "../programs/batches";
import { SlackError, type SlackChannel, type SlackClient, type SlackMember } from "./slack-client";
import { MAX_RULES, slackAdvice } from "./slack-channels";

type Row = Document & { _id: string };
type Logger = { warn: (message: string, fields?: Record<string, unknown>) => void };
type Targets = { channels: SlackChannel[] };
/** The batches staff can pick (the portal's own list). */
type Known = { has: (batch: string) => Promise<boolean>; names: () => Promise<string[]> };

/** The three channels every batch gets, and who the rule for each one is for. */
export const BATCH_CHANNELS = [
  { kind: "fulltime", suffix: "announcements-fulltime", isPrivate: true, schedules: ["full_time"], rule: "Full-time announcements", purpose: (batch: string) => `Official announcements for ${batch} full-time interns.` },
  { kind: "parttime", suffix: "announcements-parttime", isPrivate: true, schedules: ["part_time"], rule: "Part-time announcements", purpose: (batch: string) => `Official announcements for ${batch} part-time interns.` },
  { kind: "help", suffix: "help", isPrivate: false, schedules: [] as string[], rule: "Help", purpose: (batch: string) => `Questions and technical help for ${batch} interns.` },
] as const;
type Kind = typeof BATCH_CHANNELS[number]["kind"];
/** Batches set up in one sync run; the rest follow in the next run. */
export const MAX_BATCHES_PER_RUN = 2;
/** After this many failed tries a batch waits for an admin ("Try again"). */
export const MAX_ATTEMPTS = 5;
const SYNC_ACTOR = { id: "slack", name: "Slack sync" };
/** Slack channel names are at most 80 characters; the longest suffix and its hyphen take 23. */
const MAX_SLUG = 80 - "-announcements-fulltime".length;

/**
 * - pending: asked for; the next sync run creates what's missing.
 * - ready: the three channels and their three rules exist.
 * - needs_attention: something an admin has to fix first (`error` says what), then "Try again".
 */
export type BatchStatus = "pending" | "ready" | "needs_attention";
type BatchRow = {
  batch: string; slug: string; status: BatchStatus; error?: string | null; attempts?: number;
  channels: Partial<Record<Kind, string>>; ruleIds: Partial<Record<Kind, string>>;
  /** Channels the app made itself (the others existed already and were taken over as they were). */
  created?: Kind[];
  requestedBy?: string; requestedOn?: Date; readyOn?: Date;
};

const text = (value: unknown) => (typeof value === "string" ? value : "");
const iso = (value: unknown) => (value instanceof Date ? value.toISOString() : null);
const message = (error: unknown) => String((error as Error)?.message || error).slice(0, 400);

/** "Batch 3" → "batch3": lower case, letters and digits only, short enough for the longest channel name. */
export const batchSlug = (batch: string) => batch.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "").slice(0, MAX_SLUG);
export const batchChannelName = (slug: string, kind: Kind) => `${slug}-${BATCH_CHANNELS.find(entry => entry.kind === kind)!.suffix}`;

/**
 * A batch's Slack channels: two private announcement channels (full-time, part-time) and a public
 * help channel, each with an access rule that puts that batch's interns in it. Asked for when an
 * admin creates a batch (or presses "Create Slack channels"); the sync does the work, one step at a
 * time and saved after each, so a failure or a restart continues where it stopped. A channel that
 * already has the name is taken over as it is, never duplicated.
 *
 * Also holds "Slack starts with batch": interns of earlier batches are left out of Slack altogether.
 */
export function createSlackBatches({ collection, slack, now, logger, record, nudge, readTargets, refreshTargets }: {
  collection: (name: string) => Collection<Row>;
  slack: SlackClient | null;
  now: () => number;
  logger: Logger;
  record: (actor: { id: string; name: string }, action: string, targetId: string, detail?: Document) => Promise<void>;
  nudge: () => void;
  readTargets: () => Promise<Targets>;
  refreshTargets: (client: SlackClient, force: boolean) => Promise<Targets>;
}) {
  const state = collection("slack_state"), rules = collection("slack_rules");
  const methods = new Set(["slack.batches", "slack.batches.create", "slack.batches.settings"]);

  async function read() {
    const row = await state.findOne({ _id: "batches" });
    return {
      // Off until an admin switches it on, so nothing is made in a workspace that isn't meant for interns.
      autoCreate: row?.autoCreate === true,
      fromBatch: text(row?.fromBatch),
      rows: (Array.isArray(row?.rows) ? row!.rows : []) as BatchRow[],
    };
  }
  const saveRows = (rows: BatchRow[]) => state.updateOne({ _id: "batches" }, { $set: { rows } }, { upsert: true });

  /** Whether a batch is from before "Slack starts with batch" (never, while that isn't set). */
  async function outsideCheck() {
    const { fromBatch } = await read();
    return (batch: string) => Boolean(fromBatch) && Boolean(batch) && compareBatches(batch, fromBatch) < 0;
  }

  /** Marks a batch as wanting its channels. The sync creates them. */
  async function request(batch: string, actor: { id: string; name: string }) {
    const slug = batchSlug(batch);
    const { rows } = await read();
    const existing = rows.find(row => row.batch === batch);
    const next: BatchRow = { channels: {}, ruleIds: {}, ...existing, batch, slug, status: "pending", error: null, attempts: 0, requestedBy: actor.name, requestedOn: new Date(now()) };
    await saveRows([...rows.filter(row => row.batch !== batch), next]);
    nudge();
    return next;
  }

  /** Called after an admin creates a batch: asks for its channels when that's switched on. Never throws. */
  async function batchCreated(batch: string, actor: { id: string; name: string }) {
    try {
      if (!slack || !batch) return false;
      const settings = await read();
      // Asked for once: a repeated request (a retry of the same click) changes nothing.
      if (!settings.autoCreate || settings.rows.some(row => row.batch === batch) || (await outsideCheck())(batch)) return false;
      await request(batch, actor);
      return true;
    } catch (error) {
      logger.warn("Asking for a batch's Slack channels failed", { batch, error: message(error) });
      return false;
    }
  }

  /** Why a batch can't have channels at all (null when it can). */
  function slugProblem(row: BatchRow, rows: BatchRow[]) {
    if (!row.slug) return `"${row.batch}" has no letters or numbers to make channel names from. Create the channels in Slack by hand.`;
    const clash = rows.find(other => other.batch !== row.batch && other.slug === row.slug);
    if (clash) return `"${row.batch}" and "${clash.batch}" would get the same channel names (${row.slug}-…). Create the channels for one of them in Slack by hand.`;
    return null;
  }

  /**
   * Creates what's missing for the batches that are waiting: channels first, then their rules.
   * `members` gives the workspace's owners and admins, who are added to every batch channel
   * (Slack hides a private channel from everyone who isn't in it, owners included).
   */
  async function ensure(client: SlackClient, members: SlackMember[]) {
    const result = { ready: 0, waiting: 0, needsAttention: 0 };
    let { rows } = await read();
    const pending = rows.filter(row => row.status === "pending");
    if (!pending.length) return result;
    result.waiting = Math.max(0, pending.length - MAX_BATCHES_PER_RUN);
    // A fresh list, so a channel made by hand a moment ago is found by name rather than made twice.
    let targets: Targets;
    try { targets = await refreshTargets(client, true); }
    catch (error) { logger.warn("Reading Slack channels for a batch failed", { error: message(error) }); result.waiting = pending.length; return result; }
    const staff = members.filter(member => !member.bot && !member.deleted && !member.guest && (member.owner || member.admin)).map(member => member.id);

    for (const queued of pending.slice(0, MAX_BATCHES_PER_RUN)) {
      const row: BatchRow = { ...queued, channels: { ...queued.channels }, ruleIds: { ...queued.ruleIds }, created: [...(queued.created || [])] };
      const save = async () => { rows = [...rows.filter(entry => entry.batch !== row.batch), row]; await saveRows(rows); };
      const stop = async (error: string) => { row.status = "needs_attention"; row.error = error; await save(); result.needsAttention++; };
      const problem = slugProblem(row, rows);
      if (problem) { await stop(problem); continue; }
      try {
        let blocked: string | null = null;
        for (const spec of BATCH_CHANNELS) {
          const name = batchChannelName(row.slug, spec.kind);
          const saved = row.channels[spec.kind];
          let channel = (saved ? targets.channels.find(entry => entry.id === saved) : undefined) || targets.channels.find(entry => entry.name === name);
          if (channel?.isArchived) { blocked = `#${name} is archived in Slack. Unarchive it, or rename it so a new one can be made, then press Try again.`; break; }
          if (!channel) {
            try { channel = { ...await client.createChannel(name, spec.isPrivate), botIsMember: true }; }
            catch (error) {
              // The name exists and the app can't see it: a private channel it isn't in.
              if (error instanceof SlackError && error.code === "name_taken") { blocked = `There's already a channel called #${name} that the app can't see. In Slack, run /invite @Olentra Portal in it, then press Try again.`; break; }
              if (error instanceof SlackError && error.code === "restricted_action") { blocked = "A Slack setting stops apps creating channels. In Slack admin → Settings & permissions → Permissions → Channel Management, let everyone create channels, then press Try again."; break; }
              throw error;
            }
            targets.channels.push(channel);
            await state.updateOne({ _id: "channels" }, { $set: { channels: targets.channels } }, { upsert: true });
            row.created = [...new Set([...(row.created || []), spec.kind])];
            row.channels[spec.kind] = channel.id;
            await save();
            await record(SYNC_ACTOR, "slack.channelCreated", channel.id, { channel: `#${channel.name}`, private: channel.isPrivate, batch: row.batch });
            // The description is a nicety: a failure doesn't hold the batch up.
            await client.setPurpose(channel.id, spec.purpose(row.batch)).catch(error => logger.warn("Setting a Slack channel's description failed", { channel: name, error: message(error) }));
          } else if (!channel.botIsMember) {
            if (channel.isPrivate) { blocked = `The app isn't in #${name}. In Slack, run /invite @Olentra Portal in it, then press Try again.`; break; }
            await client.joinChannel(channel.id);
            channel.botIsMember = true;
            await state.updateOne({ _id: "channels" }, { $set: { channels: targets.channels } }, { upsert: true });
          }
          if (row.channels[spec.kind] !== channel.id) { row.channels[spec.kind] = channel.id; await save(); }
          // Staff are added to channels the app made. One it took over keeps the members it has.
          if (row.created?.includes(spec.kind)) {
            for (const userId of staff) await client.invite(channel.id, userId).catch(error => logger.warn("Adding staff to a batch's Slack channel failed", { channel: name, error: message(error) }));
          }
        }
        if (blocked) { await stop(blocked); continue; }

        for (const spec of BATCH_CHANNELS) {
          const channelId = row.channels[spec.kind]!;
          const existing = row.ruleIds[spec.kind] ? await rules.findOne({ _id: row.ruleIds[spec.kind]! }) : null;
          const at = new Date(now());
          if (existing) {
            const channelIds = Array.isArray(existing.channelIds) ? existing.channelIds as string[] : [];
            if (!channelIds.includes(channelId) || existing.enabled === false) await rules.updateOne({ _id: existing._id }, { $set: { channelIds: [...new Set([...channelIds, channelId])], enabled: true, updatedOn: at, updatedBy: SYNC_ACTOR.id, updatedByName: SYNC_ACTOR.name } });
            continue;
          }
          if (await rules.countDocuments({}) >= MAX_RULES) { blocked = `There can be at most ${MAX_RULES} access rules. Delete rules of batches that have ended, then press Try again.`; break; }
          const ruleId = id("SLR");
          await rules.insertOne({
            _id: ruleId, name: `${row.batch} · ${spec.rule}`.slice(0, 80), audience: { programIds: [], schedules: [...spec.schedules], batches: [row.batch] },
            channelIds: [channelId], userGroupIds: [], keepAfterEnd: false, enabled: true, test: false, batchChannels: row.batch,
            createdOn: at, createdBy: SYNC_ACTOR.id, createdByName: SYNC_ACTOR.name, updatedOn: at, updatedBy: SYNC_ACTOR.id, updatedByName: SYNC_ACTOR.name,
          });
          row.ruleIds[spec.kind] = ruleId;
          await save();
        }
        if (blocked) { await stop(blocked); continue; }

        row.status = "ready"; row.error = null; row.attempts = 0; row.readyOn = new Date(now());
        await save();
        result.ready++;
        await record(SYNC_ACTOR, "slack.batchChannelsCreated", "slack", {
          batch: row.batch, requestedBy: row.requestedBy || null,
          channels: BATCH_CHANNELS.map(spec => `#${batchChannelName(row.slug, spec.kind)}`),
          created: row.created || [],
        });
      } catch (error) {
        // Slack was unreachable or refused: tried again next run, then left for an admin.
        row.attempts = (Number(row.attempts) || 0) + 1;
        row.error = slackAdvice(error);
        if (row.attempts >= MAX_ATTEMPTS) { row.status = "needs_attention"; result.needsAttention++; } else result.waiting++;
        await save();
        logger.warn("Creating a batch's Slack channels failed", { batch: row.batch, attempts: row.attempts, error: message(error) });
      }
    }
    return result;
  }

  function view(row: BatchRow, targets: Targets) {
    return {
      batch: row.batch, status: row.status, error: row.error || null,
      channels: BATCH_CHANNELS.map(spec => {
        const channel = targets.channels.find(entry => entry.id === row.channels[spec.kind]);
        return { kind: spec.kind, name: `#${channel?.name || batchChannelName(row.slug, spec.kind)}`, isPrivate: channel ? channel.isPrivate : spec.isPrivate, exists: Boolean(row.channels[spec.kind]) };
      }),
      requestedBy: row.requestedBy || null, requestedOn: iso(row.requestedOn), readyOn: iso(row.readyOn),
    };
  }

  /** Every batch staff can pick, each with its Slack channels (status "none" until they're asked for). */
  async function list(known: Known) {
    const [settings, targets, names] = await Promise.all([read(), readTargets(), known.names()]);
    const outside = (batch: string) => Boolean(settings.fromBatch) && compareBatches(batch, settings.fromBatch) < 0;
    const all = [...new Set([...names, ...settings.rows.map(row => row.batch)])].sort(compareBatches);
    return {
      enabled: Boolean(slack), autoCreate: settings.autoCreate, fromBatch: settings.fromBatch || null,
      batches: all.map(batch => {
        const row = settings.rows.find(entry => entry.batch === batch);
        return row ? { ...view(row, targets), outside: outside(batch) } : { batch, status: "none", error: null, channels: [], requestedBy: null, requestedOn: null, readyOn: null, outside: outside(batch) };
      }),
      pattern: BATCH_CHANNELS.map(spec => ({ kind: spec.kind, name: `batchN-${spec.suffix}`, isPrivate: spec.isPrivate })),
    };
  }

  async function create(params: Record<string, any>, actor: Principal, known: Known) {
    if (!slack) throw new DomainError("SERVICE_UNAVAILABLE", "Slack isn't connected yet.");
    const batch = stringValue(params.batch).replace(/\s+/g, " ").slice(0, 120);
    if (!batch || !(await known.has(batch))) throw new DomainError("INVALID_REQUEST", "Choose an existing batch.");
    if ((await outsideCheck())(batch)) throw new DomainError("CONFLICT", `Slack starts with a later batch, so ${batch} is left out. Change "Slack starts with batch" first.`);
    await request(batch, actor);
    return list(known);
  }

  async function saveSettings(params: Record<string, any>, actor: Principal, known: Known) {
    const current = await read();
    const autoCreate = params.autoCreate === undefined ? current.autoCreate : params.autoCreate === true;
    const fromBatch = params.fromBatch === undefined ? current.fromBatch : stringValue(params.fromBatch).replace(/\s+/g, " ").slice(0, 120);
    if (fromBatch && fromBatch !== current.fromBatch && !(await known.has(fromBatch))) throw new DomainError("INVALID_REQUEST", "Choose an existing batch.");
    await state.updateOne({ _id: "batches" }, { $set: { autoCreate, fromBatch, updatedOn: new Date(now()), updatedBy: actor.id, updatedByName: actor.name } }, { upsert: true });
    await record(actor, "slack.batchSettingsSaved", "slack", { autoCreate, fromBatch: fromBatch || null, ...(fromBatch !== current.fromBatch ? { fromBatchWas: current.fromBatch || null } : {}) });
    nudge();
    return list(known);
  }

  /** Problems for the Setup tab. */
  async function problems() {
    const { rows } = await read();
    const stuck = rows.filter(row => row.status === "needs_attention");
    return stuck.map(row => ({ code: "batch_channels", message: `${row.batch}'s Slack channels aren't ready: ${row.error || "something went wrong."}` }));
  }

  /** Forgets every batch's channels (they belong to a workspace the portal has left). */
  const reset = () => state.updateOne({ _id: "batches" }, { $set: { rows: [] } });

  async function execute(method: string, params: Record<string, any>, actor: Principal, known: Known): Promise<any> {
    if (method === "slack.batches") return list(known);
    if (method === "slack.batches.create") return create(params, actor, known);
    if (method === "slack.batches.settings") return saveSettings(params, actor, known);
    throw new DomainError("INVALID_REQUEST", "Unknown Slack action.");
  }

  return { supports: (method: string) => methods.has(method), execute, ensure, batchCreated, outsideCheck, problems, reset, read };
}
export type SlackBatches = ReturnType<typeof createSlackBatches>;
