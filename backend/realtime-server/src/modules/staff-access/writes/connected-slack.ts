import { DomainError } from "../../../shared/errors";
import { stillInterning } from "../../lifecycle/still-interning";
import { compareBatches, joiningBatchFor } from "../../programs/batches";
import { invalid } from "../param-check";
import type { CardField, ChangeRule, FieldSpec, Person, PlanContext } from "../write-rules";
import { applicationId, applicationIds, applicationsFor, bool, everyone, id, missing, names, oneOf, peopleOf, plural, prose, refuse, str, testMode, text } from "./helpers";

/**
 * Changes to the interns' Slack workspace. File notes are relative to src/.
 *
 * Handlers read end to end: slack.sync, .link, .unlink, .ignore, .keep, .invite.send, .settings.save,
 * .workspace.switch (modules/slack/slack-access.ts), .access.set, .rules.*, .channel.create,
 * .usergroup.create (modules/slack/slack-channels.ts), .batches.* (modules/slack/slack-batches.ts),
 * .message.send, .messages.saveSettings (modules/slack/slack-messages.ts).
 *
 * None of them runs in a transaction, so an action repeats safely only where saving twice is the same
 * as once. The invite link lets anyone join: it is never read into a plan, a card or an answer.
 */
const PAGE = "Slack";
type Row = Record<string, any>;
const MESSAGE = 3000, RECIPIENTS = 200;
const SCHEDULE_NAMES: Record<string, string> = { full_time: "full-time", part_time: "part-time" };
const channelId = id("id of the channel, from the slack_channels lookup.");
const batchName = text(80, "The batch's name, such as Batch 2.");
const SOON = "Within a few minutes, at the next Slack sync";
const NOBODY: CardField = { label: "Told", value: "Nobody" };

type Intern = Person & { batch: string; program: string; schedule: string; slack: string | null };
/**
 * Everyone still interning on the chat's side, as Slack access counts them (modules/slack/slack-access.ts, `people`).
 * `linked` adds people who finished but are in Slack, `everyBatch` those of batches before the first one on Slack.
 */
async function interning(ctx: PlanContext, wanted: (person: Intern) => boolean, { linked = false, everyBatch = false } = {}): Promise<Intern[]> {
  const offers: Row[] = await ctx.collection("offers").find({ status: { $in: ["Accepted", "Withdrawn"] } }, { projection: { applicationId: 1, status: 1, startOn: 1 } }).toArray(), offerBy = new Map<string, Row>(offers.map(row => [row.applicationId, row]));
  const applications: Row[] = await ctx.collection("applications").find({ $or: [{ _id: { $in: [...offerBy.keys()] } }, { "slackAccount.id": { $type: "string" } }], test: ctx.scope === "test" ? true : { $ne: true } }).toArray(), interns: Row[] = await ctx.collection("interns").find({ applicationId: { $in: applications.map(row => row._id) } }).toArray();
  const internBy = new Map<string, Row>(interns.map(row => [row.applicationId, row])), config = await ctx.collection("settings").findOne({ _id: "program" }), first = everyBatch ? "" : str((await ctx.collection("slack_state").findOne({ _id: "batches" }))?.fromBatch);
  const slackOf = (row: Row) => row.slackAccount?.id && !row.slackAccount.deactivatedOn ? String(row.slackAccount.id) : null;
  return applications.filter(row => stillInterning({ offer: offerBy.get(row._id), application: row, intern: internBy.get(row._id) }) || (linked && slackOf(row)))
    .map(row => ({ id: row._id, name: str(row.name) || "Unnamed intern", ...(str(row.email) ? { email: str(row.email) } : {}), batch: str(internBy.get(row._id)?.batch) || joiningBatchFor(config, row), program: str(row.programId), schedule: str(row.schedule), slack: slackOf(row) }))
    .filter(person => (person.slack || !first || compareBatches(person.batch, first) >= 0) && wanted(person))
    .sort((a, b) => a.name.localeCompare(b.name));
}
/** Who gets an invite by itself at the next sync (slack-access.ts, `autoInvite`). */
async function waitingForInvite(ctx: PlanContext, unlinking?: string) {
  const linkVersion = Number((await ctx.collection("slack_state").findOne({ _id: "settings" }))?.linkVersion) || 0, invited = new Set((await ctx.collection("slack_invites").find({}).toArray()).filter((row: Row) => (Number(row.linkVersion) || 0) >= linkVersion).map((row: Row) => row._id));
  const members = new Set(((await ctx.collection("slack_state").findOne({ _id: "members" }))?.members ?? []).filter((row: Row) => !row.deleted).map((row: Row) => row.email));
  return plain(await interning(ctx, person => (!person.slack || person.id === unlinking) && !!person.email && !invited.has(person.id) && !members.has(person.email.toLowerCase())));
}
const plain = (people: Person[]): Person[] => people.map(({ id, name, email }) => ({ id, name, ...(email ? { email } : {}) }));
/** The person's other applications share their Slack account, so a change to it touches them too. */
async function sameSlackAccount(ctx: PlanContext, row: Row): Promise<Person[]> {
  const others = row.slackAccount?.id ? await ctx.collection("applications").find({ "slackAccount.id": row.slackAccount.id, _id: { $ne: row._id } }).sort({ _id: 1 }).toArray() : [];
  return others.map((other: Row) => ({ id: other._id, name: str(other.name), ...(str(other.email) ? { email: str(other.email) } : {}) }));
}
async function channelOf(ctx: PlanContext, id: string): Promise<Row> {
  const channel = (await ctx.read("slack.targets")).channels.find((item: Row) => item.id === id);
  return channel ?? missing(`There is no Slack channel ${id} in the portal's list. Use the slack_channels lookup.`);
}
const checkMessage = (value: string, toPeople: boolean) => {
  const used = [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]!), unknown = used.find(name => !["firstName", "fullName", "channels"].includes(name));
  if (unknown) throw invalid(`{${unknown}} isn't available. Use {firstName}, {fullName} or {channels}.`);
  if (used.length && !toPeople) throw invalid("{firstName}, {fullName} and {channels} only work in messages to people, not in a channel.");
  return value;
};
const messageText = prose(MESSAGE, "The exact message, as agreed with the person. {firstName}, {fullName} and {channels} are filled in for each person.");
const batchKnown = async (ctx: PlanContext, batch: string) => {
  const { batches } = await ctx.read("slack.batches"), found = batches.find((row: Row) => row.batch.toLowerCase() === batch.toLowerCase());
  return found ?? missing(`There is no batch called ${batch}. The batches are ${batches.map((row: Row) => row.batch).join(", ")}.`);
};

const ruleFields: Record<string, FieldSpec> = {
  name: text(80), roles: { type: "list", of: id(), max: 50, min: 0, about: "Role ids, from the slack_access_rules lookup. Empty for every role." }, batches: { type: "list", of: text(60), max: 50, min: 0, about: "Batch names. Empty for every batch." }, schedule: oneOf(["full_time", "part_time", "both"]),
  channel_ids: { type: "list", of: id(), max: 20, min: 0, about: "The full list of channel ids, from the slack_channels lookup." }, user_group_ids: { type: "list", of: id(), max: 20, min: 0, about: "The full list of user group ids, from the slack_channels lookup." }, keep_after_internship: bool("Keep people in after their internship ends."),
};
type Rule = { name: string; audience: { programIds: string[]; batches: string[]; schedules: string[] }; channelIds: string[]; userGroupIds: string[]; keepAfterEnd: boolean; enabled: boolean };
/** Checks what the portal would refuse, and gives the names to show for a rule. */
async function describeRule(ctx: PlanContext, rule: Rule, options: Row, newBatches: string[] = []) {
  const targets = await ctx.read("slack.targets");
  const roles = rule.audience.programIds.map(id => options.programs.find((row: Row) => row.id === id)?.name ?? missing(`There is no role ${id}. The slack_access_rules lookup lists them.`));
  if (newBatches.length) for (const batch of newBatches) if ((await batchKnown(ctx, batch)).batch !== batch) refuse(`Write the batch's name exactly: ${(await batchKnown(ctx, batch)).batch}.`);
  const channels = rule.channelIds.map(id => targets.channels.find((row: Row) => row.id === id) ?? missing(`There is no Slack channel ${id} in the portal's list.`)), groups = rule.userGroupIds.map(id => targets.userGroups.find((row: Row) => row.id === id) ?? missing(`There is no Slack user group ${id} in the portal's list.`));
  const general = channels.find(row => row.isGeneral);
  if (general) refuse(`Everyone is already in #${general.name}, so it can't be part of a rule.`);
  if (groups.length && !targets.userGroupsAvailable) refuse("User groups need a paid Slack plan.");
  if (!channels.length && !groups.length) refuse("A rule needs at least one channel or user group.");
  return {
    audience: [roles.length ? roles.join(", ") : "Every role", rule.audience.batches.length ? rule.audience.batches.join(", ") : "every batch", rule.audience.schedules.length === 1 ? `${SCHEDULE_NAMES[rule.audience.schedules[0]!]} only` : "full-time and part-time"].join(", "),
    places: [...channels.map(row => `#${row.name}`), ...groups.map(row => `@${row.handle}`)].join(", "), after: rule.keepAfterEnd ? "They stay in" : "They are taken out",
  };
}
const matching = (ctx: PlanContext, rule: Rule) => interning(ctx, person => (!rule.audience.programIds.length || rule.audience.programIds.includes(person.program)) && (!rule.audience.batches.length || rule.audience.batches.includes(person.batch)) && (!rule.audience.schedules.length || rule.audience.schedules.includes(person.schedule)), { linked: rule.keepAfterEnd });
const ruleOf = async (ctx: PlanContext, id: string) => {
  const list = await ctx.read("slack.rules.list"), found = list.rules.find((row: Row) => row.id === id);
  if (!found) return missing(`There is no access rule ${id}. The slack_access_rules lookup lists them.`);
  const rule: Rule = { name: found.name, audience: found.audience, channelIds: found.channels.map((row: Row) => row.id), userGroupIds: found.userGroups.map((row: Row) => row.id), keepAfterEnd: found.keepAfterEnd, enabled: found.enabled };
  return { found: found as Row, rule, options: list.options as Row };
};
const merged = (input: Row, old: Rule): Rule => ({
  name: input.name ?? old.name, audience: { programIds: input.roles ?? old.audience.programIds, batches: input.batches ?? old.audience.batches, schedules: input.schedule ? input.schedule === "both" ? [] : [input.schedule] : old.audience.schedules },
  channelIds: input.channel_ids ?? old.channelIds, userGroupIds: input.user_group_ids ?? old.userGroupIds, keepAfterEnd: input.keep_after_internship ?? old.keepAfterEnd, enabled: old.enabled,
});
const matchedLine = (people: Person[]): CardField => people.length ? everyone(people) : { label: "People", value: "Nobody matches right now" };

/** The queue a message went into; Slack delivers it at the next sync. */
const sentOutcome = (result: Row) => result.kind === "channel" ? `The post is queued for ${result.channel}. Message id: ${result.id}.` : `Queued for ${plural(result.counts.pending + result.counts.sent, "person", "people")}.${result.counts.skipped ? ` ${result.counts.skipped} skipped: not in Slack.` : ""} Message id: ${result.id}.`;

export const SLACK_CHANGES: Record<string, ChangeRule> = {
  // ---- People ----
  invite_to_slack: {
    page: PAGE, title: "Email interns the Slack invite", level: "approve", test: "people", repeat: "never",
    description: "Emails chosen interns the invite to the Slack workspace. Only for people still interning who aren't in Slack yet. The link itself is never shown here.",
    words: "send resend invitation join workspace link",
    methods: ["slack.invite.send", "slack.overview"], params: { application_ids: { ...applicationIds, max: 50 } as FieldSpec }, required: ["application_ids"],
    async plan(input, ctx) {
      const rows = await applicationsFor(ctx, input.application_ids), { invite } = await ctx.read("slack.overview");
      if (!["valid", "expiring"].includes(invite.status)) refuse(invite.status === "expired" ? "The Slack invite link has expired. An admin needs to paste a new one on the Slack page, Setup tab." : "There is no Slack invite link yet. An admin adds it on the Slack page, Setup tab.");
      const able = new Set((await interning(ctx, person => input.application_ids.includes(person.id))).map(person => person.id)), out = rows.filter(row => !able.has(row.id)), inside = rows.filter(row => row.row.slackAccount?.id);
      if (out.length) refuse(`${names(out)} ${out.length === 1 ? "isn't" : "aren't"} someone Slack is for: they need an accepted offer, a running internship and a batch that uses Slack.`);
      if (inside.length) refuse(`${names(inside)} ${inside.length === 1 ? "is" : "are"} already in Slack. Leave them out.`);
      const people = peopleOf(rows);
      return { params: { applicationIds: rows.map(row => row.id), ...testMode(ctx) }, people, detail: { names: Object.fromEntries(rows.map(row => [row.id, row.name])) }, title: rows.length === 1 ? `Invite ${rows[0]!.name} to Slack` : `Invite ${rows.length} interns to Slack`, fields: [everyone(people), { label: "Emails", value: `${plural(rows.length, "Slack invite email")}, right away` }, { label: "Invite", value: `The workspace's current link, which works until ${invite.expiresOn}` }], note: "Someone emailed in the last 10 minutes is skipped." };
    },
    outcome: (result, plan) => `${plural(result.queued, "invite")} queued.${result.skipped.length ? ` Skipped: ${result.skipped.map((row: Row) => `${plan.detail!.names[row.applicationId]} (${SKIPPED[row.reason] ?? row.reason})`).join(", ")}.` : ""}`,
  },
  keep_in_slack: {
    page: PAGE, title: "Keep someone in Slack", level: "now", test: "people", repeat: "key",
    description: "Marks someone who finished as kept in Slack on purpose, so they aren't listed for deactivation, or removes the mark. Nothing changes in Slack. Run it again with keep the other way to undo.",
    words: "alumni hired deactivate stay finished",
    methods: ["slack.keep"], params: { application_id: applicationId, keep: bool("Default true.") }, required: ["application_id"],
    async plan(input, ctx) {
      const [row] = await applicationsFor(ctx, [input.application_id]), keep = input.keep !== false, people = peopleOf([row!]);
      if (!row!.row.slackAccount?.id) refuse(`${row!.name} has no linked Slack account.`);
      if ((row!.row.slackAccount.keep === true) === keep) refuse(`${row!.name} is ${keep ? "already marked" : "not marked"} as kept in Slack.`);
      return { params: { applicationId: row!.id, keep }, people, detail: { name: row!.name }, title: keep ? `Keep ${row!.name} in Slack` : `Stop keeping ${row!.name} in Slack`, fields: [everyone(people), { label: "Becomes", value: keep ? "Kept on purpose" : "Not marked" }] };
    },
    outcome: (result, plan) => result.kept ? `${plan.detail!.name} is marked as kept in Slack. Before, they weren't.` : `${plan.detail!.name} is no longer marked as kept in Slack. Before, they were.`,
  },
  link_slack_account: {
    page: PAGE, title: "Link someone's Slack account", level: "approve", test: "refuse", repeat: "key",
    description: "Links an intern to a Slack member the portal couldn't match by email. Find the member with the slack_unmatched_members lookup. They then get the channels their access rules give.",
    words: "match connect member unmatched",
    methods: ["slack.link", "slack.unmatched"], params: { application_id: applicationId, slack_member_id: id("id of the Slack member, from the slack_unmatched_members lookup.") }, required: ["application_id", "slack_member_id"],
    async plan(input, ctx) {
      const [row] = await applicationsFor(ctx, [input.application_id]), lists = await Promise.all(["unknown", "staff", "ignored"].map(show => ctx.read("slack.unmatched", { show })));
      const member: Row = lists.flatMap(list => list.items).find((item: Row) => item.id === input.slack_member_id) ?? missing("That Slack member isn't in the list of unmatched members. Look them up again.");
      if (!row!.row.slackAccount && !await ctx.collection("offers").findOne({ applicationId: row!.id, status: { $in: ["Accepted", "Withdrawn"] } })) refuse(`${row!.name} hasn't accepted an offer, so they aren't managed in Slack.`);
      const people = peopleOf([row!]);
      return { params: { applicationId: row!.id, slackUserId: member.id }, people, detail: { name: row!.name, member: member.name }, title: `Link ${row!.name} to ${member.name} in Slack`, fields: [everyone(people), { label: "Slack member", value: `${member.name}${member.realName && member.realName !== member.name ? `, ${member.realName}` : ""}${member.email ? ` (${member.email})` : ""}` }, { label: "Now", value: row!.row.slackAccount ? `Linked to ${row!.row.slackAccount.name}. That account loses the channels the portal gave it${row!.row.slackAccount.keep ? ", and the \"keep in Slack\" mark is dropped" : ""}` : "Not linked" }, { label: "In Slack", value: `${SOON}, they are added to the channels their access rules give. If the welcome message is on, they get it` }, ...(member.kind === "unknown" ? [] : [{ label: "Check", value: member.kind === "staff" ? "The portal thinks this member is staff" : "This member was set to be ignored" }])] };
    },
    outcome: (_result, plan) => `${plan.detail!.name} is linked to ${plan.detail!.member} in Slack.`,
  },
  unlink_slack_account: {
    page: PAGE, title: "Unlink someone's Slack account", level: "approve", test: "people", repeat: "never",
    description: "Removes the link between a person and their Slack account. The channels and groups the portal added are taken back at the next sync, unless another of their applications needs them. They stay in the workspace.",
    words: "disconnect wrong account remove",
    methods: ["slack.unlink"], params: { application_id: applicationId }, required: ["application_id"],
    async plan(input, ctx) {
      const [row] = await applicationsFor(ctx, [input.application_id]), account = row!.row.slackAccount, people = peopleOf([row!]);
      if (!account?.id) refuse(`${row!.name} has no linked Slack account.`);
      const others = await sameSlackAccount(ctx, row!.row), added = others.length ? 0 : await ctx.collection("slack_grants").countDocuments({ slackUserId: account.id, status: "added" });
      const settings = await ctx.collection("slack_state").findOne({ _id: "settings" }), invite = settings?.autoInvite === true && (await waitingForInvite(ctx, row!.id)).some(person => person.id === row!.id);
      return { params: { applicationId: row!.id }, people: [...people, ...others], detail: { name: row!.name }, title: `Unlink ${row!.name}'s Slack account`, fields: [everyone(people), { label: "Linked to", value: `${account.name || "A Slack member"}${account.email ? ` (${account.email})` : ""}` }, { label: "In Slack", value: added ? `${SOON}, they are taken out of ${plural(added, "channel or group", "channels and groups")} the portal added` : "Nothing is taken away" }, invite ? { label: "Emails", value: "1 Slack invite, by itself at the next sync: automatic invites are on, and they were never sent the current link" } : NOBODY], note: "The portal won't link the same account again by itself. link_slack_account does it by hand." };
    },
    outcome: (result, plan) => `${plan.detail!.name} is unlinked.${result.removals ? ` ${plural(result.removals, "channel or group", "channels and groups")} will be taken back.` : ""}`,
  },
  ignore_slack_member: {
    page: PAGE, title: "Ignore an unmatched Slack member", level: "approve", test: "refuse", repeat: "key",
    description: "Takes a Slack member who isn't an intern off the unmatched list, or puts them back. Nothing changes in Slack.",
    words: "hide guest unknown stop ignoring",
    methods: ["slack.ignore", "slack.unmatched"], params: { slack_member_id: id("id of the Slack member, from the slack_unmatched_members lookup."), ignore: bool("Default true.") }, required: ["slack_member_id"],
    async plan(input, ctx) {
      const ignored = input.ignore !== false, lists = await Promise.all((ignored ? ["unknown", "staff"] : ["ignored"]).map(show => ctx.read("slack.unmatched", { show })));
      const member: Row = lists.flatMap(list => list.items).find((item: Row) => item.id === input.slack_member_id) ?? missing(ignored ? "That member isn't on the unmatched list." : "That member isn't being ignored.");
      return { params: { slackUserId: member.id, ignored }, detail: { member: member.name }, title: `${ignored ? "Ignore" : "Stop ignoring"} ${member.name} in Slack`, fields: [{ label: "Slack member", value: `${member.name}${member.email ? ` (${member.email})` : ""}` }, { label: "Becomes", value: ignored ? "Off the unmatched list" : "Back on the unmatched list" }, NOBODY] };
    },
    outcome: (result, plan) => `${plan.detail!.member} is ${result.ignored ? "ignored" : "back on the list"}.`,
  },
  set_slack_access: {
    page: PAGE, title: "Add or remove one person's Slack access", level: "approve", test: "people", repeat: "key",
    description: "Adds one intern to a Slack channel or user group, or takes them out, whatever the access rules say. The slack_access lookup shows where they are now.",
    words: "channel group membership exception exclude put",
    methods: ["slack.access.set", "slack.access", "slack.targets"], params: { application_id: applicationId, target_id: id("id of the channel or user group, from the slack_channels lookup."), on: bool("true to add, false to take out.") }, required: ["application_id", "target_id", "on"],
    async plan(input, ctx) {
      const [row] = await applicationsFor(ctx, [input.application_id]), targets = await ctx.read("slack.targets"), access = await ctx.read("slack.access", { applicationId: row!.id });
      const channel = targets.channels.find((item: Row) => item.id === input.target_id), group = targets.userGroups.find((item: Row) => item.id === input.target_id), item = access.items.find((entry: Row) => entry.id === input.target_id);
      if (!channel && !group) missing("That channel or user group isn't in the portal's list. Use the slack_channels lookup.");
      if (channel?.isGeneral) refuse("Everyone is always in the general channel.");
      if (input.on && !access.eligible) refuse(`${row!.name}'s internship has ended, so the portal won't add them anywhere new.`);
      if (input.on && channel?.isPrivate && !channel.botIsMember) refuse(`The app isn't in #${channel.name}. In Slack, someone in the channel needs to add @Olentra Portal first.`);
      if (input.on ? item?.status === "in" || item?.status === "adding" : !item || ["excluded", "removing", "not_added"].includes(item.status)) refuse(`${row!.name} ${input.on ? "already has this access" : "doesn't have this access"}.`);
      const place = channel ? `#${channel.name}` : `@${group.handle}`, people = peopleOf([row!]);
      return {
        params: { applicationId: row!.id, kind: channel ? "channel" : "usergroup", targetId: input.target_id, on: input.on }, people: [...people, ...await sameSlackAccount(ctx, row!.row)], detail: { name: row!.name, place }, title: input.on ? `Add ${row!.name} to ${place}` : `Take ${row!.name} out of ${place}`,
        fields: [everyone(people), { label: "Now", value: !item ? "Not in it" : item.status === "in" ? "In it" : item.status === "excluded" ? "Kept out by staff" : item.status === "left" ? "Left it" : item.status === "error" ? `Couldn't be added: ${item.lastError || "Slack refused"}` : "Not in it yet" }, { label: "Becomes", value: input.on ? `In ${place}` : `Out of ${place}${item?.byRule ? ", even though an access rule gives it" : ""}` }, { label: "In Slack", value: access.inSlack ? `${SOON}` : "When they join Slack" }, { label: "Told", value: "Nobody by the portal. Slack may show it to them." }],
        ...(!input.on && item?.status === "in" ? { note: "The portal only takes out people it added itself. Someone who was already there stays until they are removed in Slack." } : {}),
      };
    },
    outcome: (result, plan) => `Saved. ${plan.detail!.name} ${plan.params.on ? "will be added to" : "will be taken out of"} ${plan.detail!.place}${result.inSlack ? " within a few minutes" : " once they are in Slack"}.`,
  },

  // ---- Access rules ----
  add_slack_access_rule: {
    page: PAGE, title: "Add a Slack access rule", level: "approve", test: "scoped", repeat: "never", group: true,
    description: "Adds a rule that puts matching interns (by role, batch and schedule) in Slack channels and user groups, now and as people join. For one person use set_slack_access.",
    words: "automatic channels groups create new",
    methods: ["slack.rules.save", "slack.rules.list", "slack.targets"], params: ruleFields, required: ["name"],
    async plan(input, ctx) {
      const rule = merged(input, { name: "", audience: { programIds: [], batches: [], schedules: [] }, channelIds: [], userGroupIds: [], keepAfterEnd: false, enabled: true }), { options, rules } = await ctx.read("slack.rules.list");
      if (rules.some((row: Row) => row.name.toLowerCase() === rule.name.toLowerCase())) refuse(`There is already a rule called "${rule.name}". Change it with change_slack_access_rule.`);
      const shown = await describeRule(ctx, rule, options, input.batches), people = plain(await matching(ctx, rule));
      return { params: { ...rule, ...testMode(ctx) }, ...(people.length ? { people } : {}), title: `Add the Slack rule "${rule.name}"`, fields: [{ label: "For", value: shown.audience }, matchedLine(people), { label: "Added to", value: shown.places }, { label: "After the internship", value: shown.after }, { label: "In Slack", value: `${SOON}, matching people who are in Slack are added` }, { label: "Told", value: "Nobody by the portal. Slack may show it to them." }] };
    },
    outcome: result => `The rule "${result.name}" is on. It matches ${plural(result.matches, "intern")}, ${result.inSlack} of them in Slack.`,
  },
  change_slack_access_rule: {
    page: PAGE, title: "Change a Slack access rule", level: "approve", test: "scoped", repeat: "key", group: true,
    description: "Changes a Slack access rule's name, audience, channels or groups. Send only what changes. People who no longer match lose the access the portal gave them. To turn it on or off use switch_slack_access_rule.",
    words: "edit update channels groups audience",
    methods: ["slack.rules.save", "slack.rules.list", "slack.targets"], params: { rule_id: id("id of the rule, from the slack_access_rules lookup."), ...ruleFields }, required: ["rule_id"],
    async plan(input, ctx) {
      const { found, rule: old, options } = await ruleOf(ctx, input.rule_id), rule = merged(input, old), next = await describeRule(ctx, rule, options, input.batches);
      const now = { audience: ruleAudience(old, options), places: [...found.channels.map((row: Row) => row.name), ...found.userGroups.map((row: Row) => row.name)].join(", ") || "None", after: old.keepAfterEnd ? "They stay in" : "They are taken out" };
      const same = JSON.stringify(rule) === JSON.stringify(old);
      if (same) refuse("The rule is already like that.");
      const before = await matching(ctx, old), after = await matching(ctx, rule), lost = before.filter(person => !after.some(other => other.id === person.id)), people = plain([...after, ...lost]);
      const moved = (label: string, from: string, to: string) => ({ label, value: from.toLowerCase() === to.toLowerCase() ? to : `${from} → ${to}` });
      return {
        params: { id: found.id, ...rule, ...testMode(ctx) }, ...(people.length ? { people } : {}), title: `Change the Slack rule "${old.name}"`,
        fields: [...(rule.name === old.name ? [] : [moved("Name", old.name, rule.name)]), moved("For", now.audience, next.audience), moved("Added to", now.places, next.places), moved("After the internship", now.after, next.after), matchedLine(plain(after)), ...(lost.length ? [{ label: `No longer match (${lost.length})`, value: names(lost, 100) }] : []), { label: "In Slack", value: rule.enabled ? `${SOON}, people are added, and those who no longer qualify are taken out` : "Nothing while the rule is off" }, { label: "Told", value: "Nobody by the portal" }],
        ...(found.batchChannels ? { note: `This rule was made with ${found.batchChannels}'s channels.` } : {}),
      };
    },
    outcome: result => `The rule "${result.name}" is saved. It matches ${plural(result.matches, "intern")}, ${result.inSlack} of them in Slack.`,
  },
  switch_slack_access_rule: {
    page: PAGE, title: "Turn a Slack access rule on or off", level: "approve", test: "scoped", repeat: "key", group: true,
    description: "Turns a Slack access rule on or off. When it goes off, people lose the channels and groups the portal gave them through it, unless another rule gives the same.",
    words: "enable disable pause",
    methods: ["slack.rules.save", "slack.rules.list"], params: { rule_id: id("id of the rule, from the slack_access_rules lookup."), on: bool() }, required: ["rule_id", "on"],
    async plan(input, ctx) {
      const { found, rule, options } = await ruleOf(ctx, input.rule_id);
      if (rule.enabled === input.on) refuse(`"${rule.name}" is already ${input.on ? "on" : "off"}.`);
      const shown = await describeRule(ctx, rule, options), people = plain(await matching(ctx, rule));
      return { params: { id: found.id, ...rule, enabled: input.on, ...testMode(ctx) }, ...(people.length ? { people } : {}), title: `Turn the Slack rule "${rule.name}" ${input.on ? "on" : "off"}`, fields: [{ label: "For", value: shown.audience }, matchedLine(people), { label: input.on ? "Added to" : "Taken out of", value: shown.places }, { label: "In Slack", value: input.on ? SOON : `${SOON}, unless another rule gives the same. More than 30 removals at once wait for an admin` }, { label: "Told", value: "Nobody by the portal" }] };
    },
    outcome: result => `The rule "${result.name}" is ${result.enabled ? "on" : "off"}.`,
  },
  delete_slack_access_rule: {
    page: PAGE, title: "Delete a Slack access rule", level: "approve", test: "scoped", repeat: "never", group: true,
    description: "Deletes a Slack access rule. People lose the channels and groups the portal gave them through it, unless another rule gives the same. To stop it for a while use switch_slack_access_rule.",
    words: "remove",
    methods: ["slack.rules.delete", "slack.rules.list"], params: { rule_id: id("id of the rule, from the slack_access_rules lookup.") }, required: ["rule_id"],
    async plan(input, ctx) {
      const { found, rule, options } = await ruleOf(ctx, input.rule_id), people = plain(await matching(ctx, rule));
      return { params: { id: found.id, ...testMode(ctx) }, ...(people.length ? { people } : {}), detail: { name: rule.name }, title: `Delete the Slack rule "${rule.name}"`, fields: [{ label: "For", value: ruleAudience(rule, options) }, matchedLine(people), { label: "Gives", value: [...found.channels, ...found.userGroups].map((row: Row) => row.name).join(", ") || "Nothing" }, { label: "In Slack", value: rule.enabled ? `${SOON}, they are taken out, unless another rule gives the same. More than 30 removals at once wait for an admin` : "Nothing changes: the rule is off" }, { label: "Told", value: "Nobody by the portal" }], note: "It can't be undone, but the rule can be made again." };
    },
    outcome: (_result, plan) => `The rule "${plan.detail!.name}" is deleted.`,
  },

  // ---- Channels and batches ----
  create_slack_channel: {
    page: PAGE, title: "Create a Slack channel", level: "approve", test: "refuse", repeat: "never",
    description: "Creates a channel in the Slack workspace with the app in it. Nobody is added: add people with a rule or set_slack_access. A batch's usual channels are made with create_batch_slack_channels.",
    words: "new make private public",
    methods: ["slack.channel.create", "slack.targets"], params: { name: text(80, "Lower case with hyphens, such as batch3-design."), private: bool("Default false.") }, required: ["name"],
    async plan(input, ctx) {
      const name = str(input.name).toLowerCase().replace(/^#/, "").replace(/\s+/g, "-").replace(/[^a-z0-9_-]/g, "").replace(/-{2,}/g, "-").replace(/^-|-$/g, "");
      if (!name) throw invalid("\"name\" needs letters or numbers.");
      if ((await ctx.read("slack.targets")).channels.some((row: Row) => row.name === name)) refuse(`There is already a channel called #${name}.`);
      return { params: { name, isPrivate: input.private === true }, title: `Create #${name} in Slack`, fields: [{ label: "Channel", value: `#${name}` }, { label: "Who can see it", value: input.private ? "Only people added to it" : "Everyone in the workspace" }, { label: "Members", value: "Only the portal's app" }, NOBODY], note: "The portal can't delete a channel. That is done in Slack." };
    },
    outcome: result => `#${result.name} is created. Its id is ${result.id}.`,
  },
  create_slack_user_group: {
    page: PAGE, title: "Create a Slack user group", level: "approve", test: "refuse", repeat: "never",
    description: "Creates a user group in Slack: an @handle that notifies everyone in it. It starts empty. It needs a paid Slack plan.",
    words: "new handle mention team",
    methods: ["slack.usergroup.create", "slack.targets"], params: { name: text(80), handle: text(21, "Without the @, such as batch3-interns."), description: text(140) }, required: ["name", "handle"],
    async plan(input, ctx) {
      const handle = str(input.handle).replace(/^@/, "").toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9._-]/g, ""), targets = await ctx.read("slack.targets");
      if (!handle) throw invalid("\"handle\" needs letters or numbers.");
      if (!targets.userGroupsAvailable) refuse("User groups need a paid Slack plan.");
      if (targets.userGroups.some((row: Row) => row.handle === handle)) refuse(`There is already a user group @${handle}.`);
      return { params: { name: input.name, handle, description: input.description ?? "" }, title: `Create @${handle} in Slack`, fields: [{ label: "Name", value: input.name }, { label: "Handle", value: `@${handle}` }, ...(input.description ? [{ label: "Description", value: input.description }] : []), { label: "Members", value: "Nobody yet" }, NOBODY] };
    },
    outcome: result => `@${result.handle} is created. Its id is ${result.id}.`,
  },
  create_batch_slack_channels: {
    page: PAGE, title: "Create a batch's Slack channels", level: "approve", test: "refuse", repeat: "key", group: true,
    description: "Makes a batch's three channels (full-time announcements, part-time announcements, help) with the access rules that add its interns. Also tries again when an earlier try got stuck.",
    words: "retry setup announcements help",
    methods: ["slack.batches.create", "slack.batches"], params: { batch: batchName }, required: ["batch"],
    async plan(input, ctx) {
      const row = await batchKnown(ctx, input.batch), pattern = (await ctx.read("slack.batches")).pattern;
      if (row.outside) refuse(`Slack starts with a later batch, so ${row.batch} is left out. Change that with set_first_slack_batch first.`);
      if (row.status === "ready") refuse(`${row.batch}'s channels are ready.`);
      const slug = row.batch.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, ""), people = plain(await interning(ctx, person => person.batch === row.batch));
      if (!slug) refuse(`"${row.batch}" has no letters or numbers to make channel names from. Create the channels by hand.`);
      return { params: { batch: row.batch }, ...(people.length ? { people } : {}), title: `Create ${row.batch}'s Slack channels`, fields: [{ label: "Channels", value: pattern.map((item: Row) => `#${item.name.replace("batchN", slug)} (${item.isPrivate ? "private" : "public"})`).join(", ") }, { label: "Now", value: row.status === "none" ? "Not made" : row.error ? `Stuck: ${row.error}` : "Waiting to be made" }, matchedLine(people), { label: "In Slack", value: `${SOON}, the channels are made, the batch's interns who are in Slack are added, and so are the workspace's owners and admins` }, { label: "Told", value: "Nobody by the portal" }], note: "A channel that already has one of these names is used as it is." };
    },
    outcome: (_result, plan) => `${plan.params.batch}'s channels are asked for. They are made at the next Slack sync, within a few minutes.`,
  },
  switch_auto_batch_channels: {
    page: PAGE, title: "Make Slack channels for new batches", level: "approve", test: "refuse", repeat: "key",
    description: "Turns on or off that every new batch gets its three Slack channels and access rules by itself. Batches that exist now aren't touched.",
    words: "automatic auto create batch channels setting",
    methods: ["slack.batches.settings", "slack.batches"], params: { on: bool() }, required: ["on"],
    async plan(input, ctx) {
      const now = await ctx.read("slack.batches");
      if (now.autoCreate === input.on) refuse(`This is already ${input.on ? "on" : "off"}.`);
      return { params: { autoCreate: input.on }, title: `Turn ${input.on ? "on" : "off"} automatic batch channels`, fields: [{ label: "Now", value: now.autoCreate ? "On" : "Off" }, { label: "Becomes", value: input.on ? "On: each new batch gets its channels and rules when it is created" : "Off: a batch's channels are made only when asked for" }, NOBODY] };
    },
    outcome: result => `Automatic batch channels are ${result.autoCreate ? "on" : "off"}.`,
  },
  set_first_slack_batch: {
    page: PAGE, title: "Choose the first batch on Slack", level: "typed", test: "refuse", repeat: "key", group: true,
    description: "Sets the batch Slack starts with. Interns of earlier batches are left out of invites, channels and messages, unless they are already linked to Slack. Leave the batch out to include every batch.",
    words: "from batch start older setting",
    methods: ["slack.batches.settings", "slack.batches", "slack.overview"], params: { batch: text(80, "The batch's name. Leave out for every batch.") },
    async plan(input, ctx) {
      const now = await ctx.read("slack.batches"), row = input.batch ? await batchKnown(ctx, input.batch) : null, next = row?.batch ?? "", overview = await ctx.read("slack.overview");
      if ((now.fromBatch ?? "") === next) refuse(next ? `Slack already starts with ${next}.` : "Every batch is already included.");
      const wider = !next || (now.fromBatch && compareBatches(next, now.fromBatch) < 0);
      const inside = (person: Intern, first: string) => !!person.slack || !first || compareBatches(person.batch, first) >= 0, moved = await interning(ctx, person => inside(person, now.fromBatch ?? "") !== inside(person, next), { everyBatch: true });
      const joins = plain(moved.filter(person => inside(person, next))), leaves = plain(moved.filter(person => !inside(person, next)));
      return { params: { fromBatch: next }, ...(moved.length ? { people: plain(moved) } : {}), phrase: next || "every batch", title: next ? `Start Slack with ${next}` : "Use Slack for every batch", fields: [{ label: "Now", value: now.fromBatch ? `From ${now.fromBatch}, with ${plural(overview.scope.leftOut, "intern")} left out` : "Every batch" }, { label: "Becomes", value: next ? `From ${next}. Earlier batches: ${now.batches.filter((item: Row) => compareBatches(item.batch, next) < 0).map((item: Row) => item.batch).join(", ") || "none"}` : "Every batch" }, ...(joins.length ? [{ label: `Newly included (${joins.length})`, value: names(joins, 100) }] : []), ...(leaves.length ? [{ label: `Left out (${leaves.length})`, value: names(leaves, 100) }] : []), { label: "Emails", value: wider && overview.invite.autoInvite ? "Automatic invites are on, so newly included interns who aren't in Slack are emailed an invite at the next sync" : "None" }], note: "People already linked to Slack stay managed whatever their batch." };
    },
    outcome: result => result.fromBatch ? `Slack now starts with ${result.fromBatch}.` : "Slack now covers every batch.",
  },

  // ---- Messages ----
  send_slack_message: {
    page: PAGE, title: "Message people on Slack", level: "approve", test: "people", repeat: "never",
    description: "Sends chosen interns a direct message on Slack from the Olentra app. For everyone in a batch use send_slack_message_to_batch, for a channel post_in_slack_channel.",
    words: "dm direct tell notify write",
    methods: ["slack.message.send"], params: { application_ids: applicationIds, message: messageText }, required: ["application_ids", "message"],
    async plan(input, ctx) {
      const rows = await applicationsFor(ctx, input.application_ids), body = checkMessage(input.message, true), able = rows.filter(row => row.row.slackAccount?.id && !row.row.slackAccount.deactivatedOn), out = rows.filter(row => !able.includes(row));
      if (!able.length) refuse(rows.length === 1 ? `${rows[0]!.name} isn't in Slack.` : "None of them are in Slack.");
      const inSlack = await interning(ctx, person => person.slack !== null), chosen = new Set(able.map(row => row.id));
      for (const batch of new Set(inSlack.filter(person => chosen.has(person.id)).map(person => person.batch))) {
        const all = inSlack.filter(person => person.batch === batch);
        if (all.length > 1 && all.every(person => chosen.has(person.id))) refuse(`That is everyone in ${batch} who is on Slack. Use send_slack_message_to_batch, which asks the person to confirm the batch.`);
      }
      const people = peopleOf(able);
      return { params: { applicationIds: able.map(row => row.id), text: body, ...testMode(ctx) }, people, title: able.length === 1 ? `Message ${able[0]!.name} on Slack` : `Message ${able.length} interns on Slack`, fields: [everyone(people), { label: "Message", value: body }, { label: "Sent", value: `As direct messages from the Olentra app, ${plural(able.length, "person", "people")}, within a few minutes` }, ...(out.length ? [{ label: "Not in Slack", value: `${names(out)}. They get nothing` }] : [])], note: "A Slack message can't be taken back from here." };
    },
    outcome: sentOutcome,
  },
  send_slack_message_to_batch: {
    page: PAGE, title: "Message a whole batch on Slack", level: "typed", test: "refuse", repeat: "never",
    description: "Sends every intern of a batch who is on Slack a direct message from the Olentra app. To post once where everyone sees it use post_in_slack_channel.",
    words: "dm everyone all broadcast announce",
    methods: ["slack.message.send", "slack.batches"], params: { batch: batchName, message: messageText }, required: ["batch", "message"],
    async plan(input, ctx) {
      const { batch } = await batchKnown(ctx, input.batch), body = checkMessage(input.message, true), all = await interning(ctx, person => person.batch === batch), able = all.filter(person => person.slack);
      if (!able.length) refuse(`Nobody in ${batch} is on Slack.`);
      const people = plain(able), waiting = all.filter(person => !person.slack);
      return { params: { applicationIds: people.map(person => person.id), text: body }, people, phrase: batch, title: `Message all of ${batch} on Slack`, fields: [everyone(people), { label: "Message", value: body }, { label: "Sent", value: `As direct messages from the Olentra app, ${plural(people.length, "person", "people")}, starting within a few minutes` }, ...(waiting.length ? [{ label: "Not in Slack", value: `${names(waiting)}. They get nothing` }] : [])], note: "A Slack message can't be taken back from here." };
    },
    // The portal takes 200 people a message.
    async run(plan, ctx) {
      const ids: string[] = plan.params.applicationIds, results: Row[] = [];
      let stopped = "";
      for (let from = 0; from < ids.length && !stopped; from += RECIPIENTS) {
        try { results.push(await ctx.execute("slack.message.send", { applicationIds: ids.slice(from, from + RECIPIENTS), text: plan.params.text }, `${ctx.key}-${from}`)); }
        // The first part is on its way by then: say so, instead of calling the whole message failed.
        catch (error) { if (!results.length || !(error instanceof DomainError)) throw error; stopped = `The last ${ids.length - from} weren't sent it: ${error.message}`; }
      }
      return { results, stopped };
    },
    outcome: ({ results, stopped }: { results: Row[]; stopped: string }) => `Queued for ${plural(results.reduce((sum, row) => sum + row.counts.pending + row.counts.sent, 0), "person", "people")}. Message id: ${results.map(row => row.id).join(", ")}.${stopped ? ` ${stopped}` : ""}`,
  },
  post_in_slack_channel: {
    page: PAGE, title: "Post in a Slack channel", level: "typed", test: "refuse", repeat: "never",
    description: "Posts one message in a Slack channel as the Olentra app. Everyone in the channel can read it. Names can't be filled in.",
    words: "announce announcement everyone broadcast",
    methods: ["slack.message.send", "slack.targets"], params: { channel_id: channelId, message: prose(MESSAGE, "The exact message, as agreed with the person.") }, required: ["channel_id", "message"],
    async plan(input, ctx) {
      const channel = await channelOf(ctx, input.channel_id), body = checkMessage(input.message, false);
      if (channel.isPrivate && !channel.botIsMember) refuse(`The app isn't in #${channel.name}. In Slack, someone in the channel needs to add @Olentra Portal first.`);
      return { params: { channelId: channel.id, text: body }, phrase: channel.name, title: `Post in #${channel.name}`, fields: [{ label: "Channel", value: `#${channel.name}, ${channel.isPrivate ? "private" : "public"}` }, { label: "Who sees it", value: typeof channel.memberCount === "number" ? `${plural(channel.memberCount, "member")} when the list was last read` : "Everyone in the channel" }, { label: "Message", value: body }, { label: "Sent", value: "Once, from the Olentra app, within a few minutes" }], note: "A post can't be taken back from here. It can be deleted in Slack." };
    },
    outcome: sentOutcome,
  },
  change_slack_automatic_message: {
    page: PAGE, title: "Change the Slack welcome or farewell", level: "approve", test: "refuse", repeat: "key",
    description: "Turns the automatic Slack welcome or farewell message on or off, or changes its text. The welcome goes to people as they join Slack, the farewell when their internship ends. slack_messages shows both.",
    words: "automatic goodbye greeting edit text",
    methods: ["slack.messages.saveSettings", "slack.messages"], params: { which: oneOf(["welcome", "farewell"]), on: bool(), message: messageText }, required: ["which"],
    async plan(input, ctx) {
      const now = await ctx.read("slack.messages"), old = now[input.which], next = { enabled: input.on ?? old.enabled, text: input.message ? checkMessage(input.message, true) : old.text }, other = input.which === "welcome" ? "farewell" : "welcome";
      if (next.enabled === old.enabled && next.text === old.text) refuse(`The ${input.which} message is already like that.`);
      return {
        params: { [input.which]: next, [other]: { enabled: now[other].enabled, text: now[other].text } }, detail: { which: input.which }, title: `Change the Slack ${input.which} message`,
        fields: [{ label: "Now", value: old.enabled ? "On" : "Off" }, { label: "Becomes", value: next.enabled ? "On" : "Off" }, ...(next.text === old.text ? [] : [{ label: "Text now", value: old.text }]), { label: next.text === old.text ? "Text" : "New text", value: next.text }, { label: "Sent to", value: !next.enabled ? "Nobody while it is off" : input.which === "welcome" ? "Each intern once, the first time they are linked to Slack from now on" : "Each intern once, when their internship ends from now on" }],
      };
    },
    outcome: (result, plan) => `The ${plan.detail!.which} message is saved and ${result[plan.detail!.which].enabled ? "on" : "off"}.`,
  },

  // ---- The workspace ----
  switch_slack_auto_invites: {
    page: PAGE, title: "Turn automatic Slack invites on or off", level: "typed", test: "refuse", repeat: "key", group: true,
    description: "Turns on or off that interns who should be in Slack are emailed the invite by themselves. The invite link stays as it is: a new link is pasted on the Slack page by an admin.",
    words: "auto invite email join setting",
    methods: ["slack.settings.save", "slack.overview"], params: { on: bool() }, required: ["on"],
    async plan(input, ctx) {
      const { invite } = await ctx.read("slack.overview");
      if (invite.autoInvite === input.on) refuse(`Automatic invites are already ${input.on ? "on" : "off"}.`);
      if (!["valid", "expiring"].includes(invite.status)) refuse(invite.status === "expired" ? "The invite link has expired. An admin needs to paste a new one on the Slack page, Setup tab, first." : "There is no invite link yet. An admin adds it on the Slack page, Setup tab, first.");
      const people = input.on ? await waitingForInvite(ctx) : [];
      // The link stays out of the plan, which is stored: `run` reads it again.
      return { params: { autoInvite: input.on }, ...(people.length ? { people } : {}), phrase: input.on ? "turn on" : "turn off", title: `Turn automatic Slack invites ${input.on ? "on" : "off"}`, fields: [{ label: "Now", value: invite.autoInvite ? "On" : "Off" }, { label: "Becomes", value: input.on ? `On, with the current link, which works until ${invite.expiresOn}` : "Off. Staff send invites themselves" }, { label: "Emails", value: input.on ? `${plural(people.length, "intern")} waiting now ${people.length === 1 ? "is" : "are"} emailed at the next sync, then each new intern once` : "None" }, ...(people.length ? [{ label: "Emailed at the next sync", value: names(people, 100) }] : [])] };
    },
    async run(plan, ctx) {
      const { invite } = await ctx.execute("slack.overview", {}, ctx.key);
      const saved = await ctx.execute("slack.settings.save", { inviteLink: invite.inviteLink ?? "", expiresOn: invite.expiresOn ?? "", autoInvite: plan.params.autoInvite }, ctx.key);
      return { autoInvite: saved.autoInvite };
    },
    outcome: result => `Automatic Slack invites are ${result.autoInvite ? "on" : "off"}.`,
  },
  sync_slack: {
    page: PAGE, title: "Sync Slack now", level: "approve", test: "refuse", repeat: "key", group: true,
    description: "Reads the workspace's members and channels from Slack now and applies everything that is due, as the portal does every few minutes. Large removals still wait: apply_slack_removals does those.",
    words: "refresh update members reload",
    methods: ["slack.sync", "slack.overview"], params: {},
    async plan(_input, ctx) {
      const now = await ctx.read("slack.overview");
      if (!now.enabled) refuse("Slack isn't connected on this server.");
      const people = plain(await interning(ctx, () => true, { linked: true })), waiting = now.invite.autoInvite ? await waitingForInvite(ctx) : [];
      return { params: {}, ...(people.length ? { people } : {}), title: "Sync Slack now", fields: [{ label: "Workspace", value: now.workspace?.name ?? "Not read yet" }, { label: "What happens", value: "New members are matched to interns, people are added to and taken out of channels and groups by the access rules, and queued messages go out" }, { label: "Emails", value: waiting.length ? `Automatic invites are on: ${plural(Math.min(50, waiting.length), "invite email")}, to ${names(waiting, 100)}` : "None" }, ...(people.length ? [{ label: `Everyone it covers (${people.length})`, value: names(people, 100) }] : [])] };
    },
    outcome: syncOutcome,
  },
  apply_slack_removals: {
    page: PAGE, title: "Apply paused Slack removals", level: "typed", test: "refuse", repeat: "key", group: true,
    description: "Lets a large number of removals from Slack channels and groups go ahead. The portal pauses them when more than 30 people would be taken out at once, in case a rule is wrong. Check the access rules first.",
    words: "confirm approve many remove paused",
    methods: ["slack.sync", "slack.overview", "slack.rules.list"], params: {},
    async plan(_input, ctx) {
      const count = (await ctx.collection("slack_state").findOne({ _id: "access" }))?.removalsPaused;
      if (typeof count !== "number") return refuse("No removals are paused.");
      const { rules } = await ctx.read("slack.rules.list"), on = rules.filter((row: Row) => row.enabled), leaving = await losingAccess(ctx), people = leaving.map(({ person }) => person);
      return { params: { confirmRemovals: true }, ...(people.length ? { people } : {}), phrase: `remove ${count}`, title: `Apply ${count} paused Slack removals`, fields: [{ label: "Taken out", value: `${count} channel and group memberships the portal gave, for people who no longer qualify` }, ...(leaving.length ? [{ label: `Who loses what (${leaving.length})`, value: leaving.map(({ person, places }) => `${person.name}: ${places.join(", ")}`).join("\n") }] : []), { label: "Rules that are on", value: on.map((row: Row) => row.name).join(", ") || "None" }, { label: "In Slack", value: "It starts now, about 20 at a time every few minutes. The rest of a normal sync runs too" }, { label: "Told", value: "Nobody by the portal. Slack may show it to them." }], note: "To put someone back, change the rule or use set_slack_access." };
    },
    outcome: syncOutcome,
  },
  switch_slack_workspace: {
    page: PAGE, title: "Move the portal to another Slack workspace", level: "typed", test: "refuse", repeat: "never", group: true,
    description: "Moves the portal to the workspace its new Slack token belongs to. Everything saved about the old one is cleared: links to people, exceptions, invites, the invite link. Rules and automatic messages go off. Only when the portal reports a changed workspace.",
    words: "change migrate new workspace token",
    methods: ["slack.workspace.switch", "slack.overview"], params: {},
    async plan(_input, ctx) {
      const { workspaceSwitch: move } = await ctx.read("slack.overview");
      if (!move) return refuse("The portal is already connected to the workspace its Slack token belongs to. A different workspace needs a new token on the server first.");
      const people = plain(await interning(ctx, person => !!person.slack, { linked: true, everyBatch: true })), rules = await ctx.collection("slack_rules").countDocuments({ enabled: { $ne: false } });
      return { params: { confirm: move.to.name }, ...(people.length ? { people } : {}), phrase: move.to.name, title: `Move the portal to ${move.to.name}`, fields: [{ label: "Now", value: move.from.name || "Another workspace" }, { label: "Becomes", value: move.to.name }, { label: "Cleared", value: `${plural(move.linked, "person", "people")} unlinked from Slack, all exceptions and invite records, the ignored list, the batch channels the portal made, messages still waiting to be sent, and the invite link. Automatic invites go off` }, ...(people.length ? [{ label: `Unlinked (${people.length})`, value: names(people, 100) }] : []), { label: "Turned off", value: `${plural(rules, "access rule")}, and the welcome and farewell messages` }, { label: "In Slack", value: "Nothing is changed in the old workspace. In the new one, members are matched to interns again by email" }, { label: "Emails", value: "None" }], note: "This can't be undone. The invite link and rules have to be set up again." };
    },
    outcome: result => `The portal now uses ${result.workspace.name}. ${plural(result.unlinked, "person", "people")} unlinked and ${plural(result.rulesSwitchedOff, "rule")} turned off. An admin now needs to add the new invite link and check the rules.`,
  },
};

const SKIPPED: Record<string, string> = { not_found: "not found", not_interning: "not interning", in_slack: "already in Slack", no_email: "no email", just_sent: "emailed a few minutes ago" };
function ruleAudience(rule: Rule, options: Row) {
  return [rule.audience.programIds.length ? rule.audience.programIds.map(id => options.programs.find((row: Row) => row.id === id)?.name ?? id).join(", ") : "Every role", rule.audience.batches.length ? rule.audience.batches.join(", ") : "every batch", rule.audience.schedules.length === 1 ? `${SCHEDULE_NAMES[rule.audience.schedules[0]!]} only` : "full-time and part-time"].join(", ");
}
/** Who is taken out of what once paused removals go ahead: access the portal gave that nothing gives any more. */
async function losingAccess(ctx: PlanContext): Promise<{ person: Person; places: string[] }[]> {
  const holders = new Set((await ctx.collection("slack_grants").find({ status: "added" }).toArray()).map((row: Row) => row.slackUserId)), people = await interning(ctx, person => holders.has(person.slack), { linked: true, everyBatch: true }), out: { person: Person; places: string[] }[] = [];
  for (const person of people) {
    const places = (await ctx.read("slack.access", { applicationId: person.id })).items.filter((item: Row) => item.status === "removing").map((item: Row) => item.name);
    if (places.length) out.push({ person: plain([person])[0]!, places });
  }
  return out;
}
function syncOutcome(result: Row) {
  const access = result.access ?? {}, parts = [`${plural(result.members ?? 0, "member")} in Slack.`, result.linked && `${plural(result.linked, "person", "people")} newly matched.`, access.added && `${access.added} added to channels and groups.`, access.removed && `${access.removed} taken out.`, access.paused && `${access.paused} removals are paused until an admin confirms them.`, access.removalsWaiting && `${access.removalsWaiting} removals follow in the next runs.`, result.invited && `${plural(result.invited, "invite")} emailed.`].filter(Boolean);
  return `Slack is synced. ${parts.join(" ")}`;
}
