import type { Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import { id, stringValue } from "../../shared/ids";
import type { Principal } from "../../shared/principal";
import { dataScope, rowInScope } from "../../shared/test-scope";
import { SlackError, type SlackChannel, type SlackClient } from "./slack-client";
import type { SlackPerson } from "./slack-channels";

type Row = Document & { _id: string };
type Logger = { warn: (message: string, fields?: Record<string, unknown>) => void };

export const MAX_MESSAGE_LENGTH = 3000;
export const MAX_RECIPIENTS = 200;
/** Direct messages and posts per sync run; the rest follow in the next run. */
export const MAX_SENDS_PER_RUN = 100;
/** A message to one person is tried this many times before it's marked failed. */
export const SEND_ATTEMPTS = 3;
export const MESSAGE_PLACEHOLDERS = ["firstName", "fullName", "channels"] as const;
export const DEFAULT_WELCOME = "Welcome to Olentra on Slack, {firstName}! You've been added to {channels}. Say hello there, and ask your mentor if you get stuck.";
export const DEFAULT_FAREWELL = "Thank you for interning with Olentra, {firstName}. Your internship has ended, so you'll be taken out of the intern channels soon. We wish you all the best!";
const SYNC_ACTOR = { id: "slack", name: "Slack sync" };
/** Errors that won't change on a retry (the person or channel is gone, or the text is refused). */
const PERMANENT = new Set(["channel_not_found", "not_in_channel", "is_archived", "msg_too_long", "no_text", "user_not_found", "user_disabled", "cannot_dm_bot", "invalid_blocks", "restricted_action"]);

const text = (value: unknown) => (typeof value === "string" ? value : "");
const iso = (value: unknown) => (value instanceof Date ? value.toISOString() : null);
const message = (error: unknown) => String((error as Error)?.message || error).slice(0, 300);
/** Slack reads &, < and > as markup, so text an admin types is escaped and arrives exactly as typed. */
export const escapeSlackText = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Fills {firstName}, {fullName} and {channels} into an admin's text (everything escaped for Slack). */
export function fillMessage(template: string, fields: { name: string; channels: string[] }) {
  const fullName = fields.name.trim() || "there";
  const values: Record<string, string> = { firstName: fullName.split(/\s+/)[0] || fullName, fullName, channels: fields.channels.length ? fields.channels.join(", ") : "your team's channels" };
  return escapeSlackText(template).replace(/\{(firstName|fullName|channels)\}/g, (_, key: string) => escapeSlackText(values[key]!));
}

function validateText(value: unknown, label: string) {
  const content = typeof value === "string" ? value.replace(/\r\n/g, "\n").trim() : "";
  if (!content) throw new DomainError("INVALID_REQUEST", `Write the ${label}.`);
  if (content.length > MAX_MESSAGE_LENGTH) throw new DomainError("INVALID_REQUEST", `Keep the ${label} under ${MAX_MESSAGE_LENGTH} characters.`);
  const unknown = [...content.matchAll(/\{(\w+)\}/g)].map(match => match[1]!).filter(name => !(MESSAGE_PLACEHOLDERS as readonly string[]).includes(name));
  if (unknown.length) throw new DomainError("INVALID_REQUEST", `{${unknown[0]}} isn't available. Use {firstName}, {fullName} or {channels}.`);
  return content;
}

/**
 * Phase 4: messages from the Slack app. A welcome message once per person, the first time they're
 * linked after welcomes were switched on; a farewell message when someone stops interning (seen as a
 * change between two runs, never for people who had already finished); and messages an admin sends to
 * chosen interns or posts in a channel, delivered by the sync with per-person status.
 */
export function createSlackMessages({ collection, now, logger, people, record, nudge, channelNamesFor }: {
  collection: (name: string) => Collection<Row>;
  now: () => number;
  logger: Logger;
  people: (onlyIds?: string[]) => Promise<SlackPerson[]>;
  record: (actor: { id: string; name: string }, action: string, targetId: string, detail?: Document) => Promise<void>;
  nudge: () => void;
  /** The channels the portal put someone in, as "#name". */
  channelNamesFor: (slackUserId: string) => Promise<string[]>;
}) {
  const state = collection("slack_state"), messages = collection("slack_messages"), applications = collection("applications");
  const methods = new Set(["slack.messages", "slack.messages.saveSettings", "slack.message.send", "slack.message.status"]);

  async function initialize() {
    await Promise.all([
      messages.createIndex({ status: 1, createdOn: 1 }),
      messages.createIndex({ createdOn: 1 }, { expireAfterSeconds: 90 * 86400 }),
      messages.createIndex({ "recipients.applicationId": 1 }),
    ]);
  }

  async function readSettings() {
    const row = await state.findOne({ _id: "messages" });
    const part = (value: any, fallback: string) => ({ enabled: value?.enabled === true, text: text(value?.text) || fallback, since: value?.since instanceof Date ? value.since : null });
    return { welcome: part(row?.welcome, DEFAULT_WELCOME), farewell: part(row?.farewell, DEFAULT_FAREWELL), eligibleUsers: Array.isArray(row?.eligibleUsers) ? row!.eligibleUsers as string[] : null };
  }

  async function saveSettings(params: Record<string, any>, actor: Principal) {
    const current = await readSettings(), at = new Date(now());
    const next = (key: "welcome" | "farewell", label: string) => {
      const input = params[key] && typeof params[key] === "object" ? params[key] : {};
      const enabled = input.enabled === true;
      const body = input.text === undefined ? current[key].text : validateText(input.text, label);
      // Switching on starts from now: nobody linked (or finished) earlier gets the message.
      return { enabled, text: body, since: enabled ? (current[key].enabled && current[key].since ? current[key].since : at) : null };
    };
    const welcome = next("welcome", "welcome message"), farewell = next("farewell", "farewell message");
    await state.updateOne({ _id: "messages" }, { $set: { welcome, farewell, updatedOn: at, updatedBy: actor.id, updatedByName: actor.name } }, { upsert: true });
    await record(actor, "slack.messagesSaved", "slack", { welcome: welcome.enabled, farewell: farewell.enabled });
    return settingsView(await readSettings());
  }

  const settingsView = (settings: Awaited<ReturnType<typeof readSettings>>) => ({
    welcome: { enabled: settings.welcome.enabled, text: settings.welcome.text, since: iso(settings.welcome.since) },
    farewell: { enabled: settings.farewell.enabled, text: settings.farewell.text, since: iso(settings.farewell.since) },
    placeholders: [...MESSAGE_PLACEHOLDERS],
  });

  async function readChannels() {
    const row = await state.findOne({ _id: "channels" });
    return (Array.isArray(row?.channels) ? row!.channels : []) as SlackChannel[];
  }

  /** Queues a message to chosen interns (one per Slack account) or a post in a channel. */
  async function send(params: Record<string, any>, actor: Principal) {
    const body = validateText(params.text, "message");
    const at = new Date(now()), messageId = id("SLM");
    const channelId = stringValue(params.channelId);
    if (channelId) {
      if (/\{(firstName|fullName|channels)\}/.test(body)) throw new DomainError("INVALID_REQUEST", "{firstName}, {fullName} and {channels} only work in messages to people, not in a channel post.");
      const channel = (await readChannels()).find(entry => entry.id === channelId);
      if (!channel || channel.isArchived) throw new DomainError("INVALID_REQUEST", "Choose a channel from the list.");
      if (channel.isPrivate && !channel.botIsMember) throw new DomainError("CONFLICT", `Invite @Olentra Portal to #${channel.name} in Slack first.`);
      await messages.insertOne({ _id: messageId, kind: "channel", text: body, channelId, channelName: channel.name, status: "sending", recipients: [], createdOn: at, createdBy: actor.id, createdByName: actor.name });
      await record(actor, "slack.messageSent", messageId, { kind: "channel", channel: `#${channel.name}`, preview: body.slice(0, 120) });
      nudge();
      return status({ id: messageId });
    }
    const ids = [...new Set((Array.isArray(params.applicationIds) ? params.applicationIds : []).map(stringValue).filter(Boolean))] as string[];
    if (!ids.length) throw new DomainError("INVALID_REQUEST", "Choose who to message, or a channel.");
    if (ids.length > MAX_RECIPIENTS) throw new DomainError("INVALID_REQUEST", `Message at most ${MAX_RECIPIENTS} people at a time.`);
    const scope = dataScope(params, actor), mine = await people(ids), seen = new Set<string>();
    const recipients = ids.map(applicationId => {
      const person = mine.find(entry => entry.app._id === applicationId);
      if (!person || !rowInScope(person.app, scope)) return { applicationId, slackUserId: null, name: "", status: "skipped", reason: "not_found" };
      const name = text(person.app.name);
      if (!person.account || person.account.deactivatedOn) return { applicationId, slackUserId: null, name, status: "skipped", reason: "not_in_slack" };
      if (seen.has(person.account.id)) return { applicationId, slackUserId: person.account.id, name, status: "skipped", reason: "duplicate" };
      seen.add(person.account.id);
      return { applicationId, slackUserId: person.account.id, name, status: "pending", attempts: 0 };
    });
    if (!seen.size) throw new DomainError("CONFLICT", "None of them are in Slack yet.");
    await messages.insertOne({ _id: messageId, kind: "dm", text: body, status: "sending", recipients, createdOn: at, createdBy: actor.id, createdByName: actor.name });
    await record(actor, "slack.messageSent", messageId, { kind: "dm", recipients: seen.size, preview: body.slice(0, 120) });
    nudge();
    return status({ id: messageId });
  }

  const view = (row: Row, full: boolean) => {
    const recipients = (Array.isArray(row.recipients) ? row.recipients : []) as Row[];
    const counts = { sent: 0, failed: 0, pending: 0, skipped: 0 };
    for (const recipient of recipients) counts[recipient.status as keyof typeof counts] = (counts[recipient.status as keyof typeof counts] || 0) + 1;
    return {
      id: row._id, kind: row.kind, text: text(row.text), channel: row.kind === "channel" ? `#${text(row.channelName)}` : null,
      status: row.status, error: text(row.error) || null, createdOn: iso(row.createdOn), createdByName: text(row.createdByName), doneOn: iso(row.doneOn),
      counts: row.kind === "channel" ? { sent: row.status === "done" && !row.error ? 1 : 0, failed: row.error ? 1 : 0, pending: row.status === "sending" ? 1 : 0, skipped: 0 } : counts,
      ...(full ? { recipients: recipients.map(recipient => ({ applicationId: recipient.applicationId, name: text(recipient.name), status: recipient.status, reason: text(recipient.reason) || null, error: text(recipient.error) || null })) } : {}),
    };
  };
  async function status(params: Record<string, any>) {
    const row = await messages.findOne({ _id: stringValue(params.id) });
    if (!row) throw new DomainError("NOT_FOUND", "This message couldn't be found (messages are kept 90 days).");
    return view(row, true);
  }
  async function overview() {
    const [settings, recent] = await Promise.all([readSettings(), messages.find({}).sort({ createdOn: -1 }).limit(20).toArray()]);
    return { ...settingsView(settings), recent: recent.map(row => view(row, false)) };
  }

  async function post(client: SlackClient, channel: string, body: string, channelInfo?: SlackChannel) {
    // The app has to be in a public channel to post there (it can't join private ones by itself).
    if (channelInfo && !channelInfo.botIsMember && !channelInfo.isPrivate) await client.joinChannel(channelInfo.id);
    await client.postMessage(channel, body);
  }

  /** Delivers queued messages, then welcome and farewell messages. Called by every sync run. */
  async function deliver(client: SlackClient, everyone: SlackPerson[]) {
    let budget = MAX_SENDS_PER_RUN;
    const result = { sent: 0, failed: 0, welcomed: 0, farewells: 0 };
    const queued = await messages.find({ status: "sending" }).sort({ createdOn: 1 }).limit(10).toArray();
    for (const row of queued) {
      const at = new Date(now());
      if (row.kind === "channel") {
        if (budget-- <= 0) break;
        try {
          await post(client, text(row.channelId), escapeSlackText(text(row.text)), (await readChannels()).find(entry => entry.id === row.channelId));
          await messages.updateOne({ _id: row._id }, { $set: { status: "done", doneOn: at } });
          result.sent++;
        } catch (error) {
          const attempts = (Number(row.attempts) || 0) + 1;
          const permanent = error instanceof SlackError && PERMANENT.has(error.code);
          await messages.updateOne({ _id: row._id }, { $set: { attempts, error: message(error), ...(permanent || attempts >= SEND_ATTEMPTS ? { status: "done", doneOn: at } : {}) } });
          if (permanent || attempts >= SEND_ATTEMPTS) result.failed++;
        }
        continue;
      }
      const recipients = (Array.isArray(row.recipients) ? row.recipients : []) as Row[];
      for (const recipient of recipients) {
        if (recipient.status !== "pending" || budget <= 0) continue;
        budget--;
        try {
          await client.postMessage(text(recipient.slackUserId), fillMessage(text(row.text), { name: text(recipient.name), channels: await channelNamesFor(text(recipient.slackUserId)) }));
          recipient.status = "sent"; delete recipient.error; result.sent++;
        } catch (error) {
          recipient.attempts = (Number(recipient.attempts) || 0) + 1;
          recipient.error = message(error);
          if ((error instanceof SlackError && PERMANENT.has(error.code)) || recipient.attempts >= SEND_ATTEMPTS) { recipient.status = "failed"; result.failed++; }
        }
      }
      const done = !recipients.some(recipient => recipient.status === "pending");
      await messages.updateOne({ _id: row._id }, { $set: { recipients, ...(done ? { status: "done", doneOn: at } : {}) } });
    }
    const settings = await readSettings();
    result.welcomed = await welcomes(client, everyone, settings, () => budget-- > 0);
    result.farewells = await farewells(client, everyone, settings, () => budget-- > 0);
    return result;
  }

  async function welcomes(client: SlackClient, everyone: SlackPerson[], settings: Awaited<ReturnType<typeof readSettings>>, canSend: () => boolean) {
    const since = settings.welcome.since;
    if (!settings.welcome.enabled || !since) return 0;
    const done = new Set<string>();
    let sent = 0;
    for (const person of everyone) {
      const account = person.app.slackAccount as Row | undefined;
      if (!person.eligible || !person.account || person.account.deactivatedOn || !account) continue;
      if (account.welcomedOn || !(account.linkedOn instanceof Date) || account.linkedOn <= since || (Number(account.welcomeAttempts) || 0) >= SEND_ATTEMPTS) continue;
      if (done.has(person.account.id) || !canSend()) continue;
      done.add(person.account.id);
      const at = new Date(now());
      try {
        await client.postMessage(person.account.id, fillMessage(settings.welcome.text, { name: text(person.app.name), channels: await channelNamesFor(person.account.id) }));
        await applications.updateMany({ "slackAccount.id": person.account.id }, { $set: { "slackAccount.welcomedOn": at }, $unset: { "slackAccount.welcomeError": "" } });
        await record(SYNC_ACTOR, "slack.welcomeSent", person.app._id, { name: text(person.app.name), slackUserId: person.account.id });
        sent++;
      } catch (error) {
        await applications.updateOne({ _id: person.app._id }, { $inc: { "slackAccount.welcomeAttempts": 1 }, $set: { "slackAccount.welcomeError": message(error) } });
        logger.warn("Slack welcome message failed", { applicationId: person.app._id, error: message(error) });
      }
    }
    return sent;
  }

  /** Someone who was interning (and in Slack) at the last run and isn't now gets the farewell message once. */
  async function farewells(client: SlackClient, everyone: SlackPerson[], settings: Awaited<ReturnType<typeof readSettings>>, canSend: () => boolean) {
    const active = (person: SlackPerson) => Boolean(person.account && !person.account.deactivatedOn);
    const current = new Set(everyone.filter(person => person.eligible && active(person)).map(person => person.account!.id));
    const previous = settings.eligibleUsers === null ? null : new Set(settings.eligibleUsers);
    let sent = 0;
    // Farewells still owed (it failed, or this run's sending budget ran out): kept on the list so the next run tries again.
    const owed = new Set<string>();
    if (previous) {
      // Interning again (a Dropped intern made Active): the next ending gets a farewell again.
      for (const slackUserId of current) if (!previous.has(slackUserId)) await applications.updateMany({ "slackAccount.id": slackUserId, $or: [{ "slackAccount.farewellOn": { $exists: true } }, { "slackAccount.farewellAttempts": { $exists: true } }] }, { $unset: { "slackAccount.farewellOn": "", "slackAccount.farewellAttempts": "", "slackAccount.farewellError": "" } });
      if (settings.farewell.enabled && settings.farewell.since) {
        for (const slackUserId of previous) {
          if (current.has(slackUserId)) continue;
          const person = everyone.find(entry => entry.account?.id === slackUserId && active(entry));
          const account = person?.app.slackAccount as Row | undefined;
          if (!person || !account || account.farewellOn || (Number(account.farewellAttempts) || 0) >= SEND_ATTEMPTS) continue;
          if (!canSend()) { owed.add(slackUserId); continue; }
          const at = new Date(now());
          try {
            await client.postMessage(slackUserId, fillMessage(settings.farewell.text, { name: text(person.app.name), channels: [] }));
            await applications.updateMany({ "slackAccount.id": slackUserId }, { $set: { "slackAccount.farewellOn": at }, $unset: { "slackAccount.farewellAttempts": "", "slackAccount.farewellError": "" } });
            await record(SYNC_ACTOR, "slack.farewellSent", person.app._id, { name: text(person.app.name), slackUserId });
            sent++;
          } catch (error) {
            const attempts = (Number(account.farewellAttempts) || 0) + 1;
            await applications.updateMany({ "slackAccount.id": slackUserId }, { $set: { "slackAccount.farewellAttempts": attempts, "slackAccount.farewellError": message(error) } });
            if (attempts < SEND_ATTEMPTS && !(error instanceof SlackError && PERMANENT.has(error.code))) owed.add(slackUserId);
            logger.warn("Slack farewell message failed", { applicationId: person.app._id, error: message(error) });
          }
        }
      }
    }
    const next = [...new Set([...current, ...owed])].sort();
    if (!previous || next.length !== previous.size || next.some(slackUserId => !previous.has(slackUserId))) await state.updateOne({ _id: "messages" }, { $set: { eligibleUsers: next } }, { upsert: true });
    return sent;
  }

  async function execute(method: string, params: Record<string, any>, actor: Principal): Promise<any> {
    if (method === "slack.messages") return overview();
    if (method === "slack.messages.saveSettings") return saveSettings(params, actor);
    if (method === "slack.message.send") return send(params, actor);
    if (method === "slack.message.status") return status(params);
    throw new DomainError("INVALID_REQUEST", "Unknown Slack action.");
  }

  return { initialize, supports: (method: string) => methods.has(method), execute, deliver };
}
export type SlackMessages = ReturnType<typeof createSlackMessages>;
