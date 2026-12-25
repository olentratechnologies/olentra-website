import { compensationLabel, policyClauses } from "../../programs/internship-policies.mjs";
import { civilDaysBetween, decisionDeadline, earliestStartDate, formatDeadline, maxOpenDays, normalizeLeadDays, offerWindowProblem } from "../../programs/offer-policy.mjs";
import { internScheduleLabel } from "../../programs/opportunities.mjs";
import { joiningBatchFor } from "../../programs/batches";
import { civilToday, displayDate, legacyDuration } from "../../programs/schedule.mjs";
import { invalid } from "../param-check";
import type { CardField, ChangeRule, FieldSpec, Plan, PlanContext } from "../write-rules";
import { applicationId, applicationIds, applicationsFor, bool, names, oneOf, peopleOf, plural, prose, refuse, str, tally, testMode, who, type ApplicationRow } from "./helpers";
import { emailsRightAway, everyone, nameById, oneByOne, problems, skippedRows, type Skipped } from "./offers-shared";

/**
 * Changes to offers. Handlers read end to end: offer.preview, .send, .enrollDirect, .revise and
 * .revision.withdraw (modules/lifecycle/offer-schedules.ts), offer.remind, .extend, .extendMany and
 * .notifyExpired (modules/lifecycle/lifecycle.service.ts). Terms are worked out as the dashboard's
 * wizard does (apps/web/src/lib/intern/offer-wizard.mjs, components/intern/dashboard/BulkOfferForm.jsx);
 * dates, length and deadline always come from the portal's own preview.
 */
const PAGE = "Offers";
type Kind = "formal" | "instant" | "direct";
const IN_PROCESS = ["Applied", "Under Review", "Shortlisted", "Selected"];
/** The wizard's own choices and texts (BulkOfferForm.jsx). A test compares the texts with that file. */
const OPEN_FOR = [1, 2, 3, 5, 7, 10, 14, 30], OPEN_FOR_DEFAULT = 7;
export const DEFAULT_MESSAGES: Record<Kind, string> = {
  formal: "We’re excited to welcome you to the Olentra internship program. Review your offer and take the next step in your journey.",
  instant: "We’re excited to welcome you to the Olentra internship program. Activate your portal and accept your offer to get started.",
  direct: "Welcome to the Olentra internship program! We’re glad you’re joining us.",
};
const KIND_TEXT: Record<Kind, string> = {
  formal: "Formal offer. They accept or decline in their portal before the deadline.",
  instant: "Instant offer. They activate their portal from the email and accept by the end of the start day. Accepting makes them an intern straight away.",
  direct: "Joined directly, with no offer to accept. They become active interns now.",
};
const PROFILES: Record<string, string> = { standard: "Standard internship", extended: "Extended / Team Lead internship" };

const startOn: FieldSpec = { type: "day", about: "First day. Leave out only if the person gave none: the portal's earliest date is used and shown on the card." };
const stipend: FieldSpec = { type: "int", min: 0, max: 10_000_000, about: "Monthly stipend in rupees, as the person said. Left out: the role's own stipend." };
const openFor: FieldSpec = { type: "int", min: 1, max: 30, about: "Days to answer, formal offers only. Left out: 7, or fewer if the start date needs it." };
const message = prose(2000, "Welcome message, in the person's words. Left out: the portal's standard one.");
const agreementNote = prose(500, "How and when they agreed, as the person told you. Ask; never make it up.");
const profile = oneOf(["standard", "extended"], "Internship terms, only where policies are in use. Extended is for one named person.");
const duration: FieldSpec = { type: "object", fields: { quantity: { type: "int", min: 1, max: 1000 }, unit: oneOf(["months", "weeks", "days"]) }, required: ["quantity", "unit"], about: "Only for an exception to the role's normal length. Needs duration_reason." };
const durationReason = prose(2000, "Why the length differs. The applicant can see it.");
const several: FieldSpec = { type: "list", of: { type: "id" }, min: 2, max: 100, about: "application_id of each person (they start with OL-)." };

const at = (iso: unknown) => formatDeadline(str(iso)) || "no deadline";
const dates = (offer: any) => `${str(offer.durationLabel) || legacyDuration(offer.startOn, offer.endOn)}: ${displayDate(offer.startOn)} to ${displayDate(offer.endOn)}`;
const settingsOf = async (ctx: PlanContext) => await ctx.collection("settings").findOne({ _id: "program" }) ?? {};
const offerOf = (ctx: PlanContext, id: string) => ctx.collection("offers").findOne({ applicationId: id });
/** What the server needs to know that these exact policies were on the card. */
const reviewed = (preview: any, chosen = preview.policy?.profile) => preview.policy ? { ...(chosen ? { policyProfile: chosen } : {}), policyDigest: preview.policy.digest } : {};
const policyFields = (policy: any): CardField[] => policy ? [
  { label: "Internship terms", value: `${PROFILES[policy.profile] ?? policy.profile}, policies v${policy.version}. ${policy.issuer}, effective ${displayDate(policy.effectiveDate)}.` },
  { label: "What the terms say", value: (policyClauses(policy) as { heading: string; body: string }[]).map(clause => `${clause.heading} ${clause.body}`).join("\n") },
] : [];
/** The wizard's rule: 7 days, or the longest choice that still leaves the days needed before the start. */
const defaultWindow = (longest: number) => OPEN_FOR_DEFAULT <= longest ? OPEN_FOR_DEFAULT : [...OPEN_FOR].reverse().find(days => days <= longest) ?? 1;
const override = (input: Record<string, any>) => {
  if (Boolean(input.duration) !== Boolean(input.duration_reason)) throw invalid("Give \"duration\" and \"duration_reason\" together.");
  return input.duration ? { durationOverride: input.duration, reason: input.duration_reason } : {};
};

/** Refuses whoever this kind of offer can't go to, as the server would one by one. */
async function checkCanGet(kind: Kind, rows: ApplicationRow[], ctx: PlanContext) {
  const closed = rows.filter(row => !IN_PROCESS.includes(row.status));
  if (closed.length) refuse(`${names(closed)} ${closed.length === 1 ? "is" : "are"} no longer in the hiring process: ${tally(closed.map(row => row.status))}.`);
  const early = rows.filter(row => row.status !== "Selected");
  if (kind === "formal" && early.length) refuse(`A formal offer needs people to be Selected first, and ${names(early)} ${early.length === 1 ? "isn't" : "aren't"}. Move them to Selected, or ask whether an instant offer is meant: it selects them as it goes out.`);
  const ids = rows.map(row => row.id), offers = await ctx.collection("offers").find({ applicationId: { $in: ids } }, { projection: { applicationId: 1, status: 1 } }).toArray();
  const statusOf = new Map(offers.map((offer: any) => [String(offer.applicationId), str(offer.status)]));
  const accepted = rows.filter(row => statusOf.get(row.id) === "Accepted"), sent = rows.filter(row => statusOf.get(row.id) === "Sent");
  if (accepted.length) refuse(`${names(accepted)} already accepted an offer. To change its dates, revise the offer.`);
  if (sent.length && kind !== "direct") refuse(`${names(sent)} already ${sent.length === 1 ? "has" : "have"} an offer that wasn't answered. Extend its deadline or revise it instead.`);
  const checked = kind === "direct" ? rows : early;
  const staff = await ctx.collection("accounts").find({ role: "company", email: { $in: checked.map(row => row.email.toLowerCase()) } }, { projection: { email: 1 } }).toArray();
  const clash = checked.filter(row => staff.some((account: any) => account.email === row.email.toLowerCase()));
  if (clash.length) refuse(`The email address of ${names(clash)} belongs to a staff account. They need a separate applicant address first.`);
  if (kind === "direct") {
    const interns = await ctx.collection("interns").distinct("applicationId", { applicationId: { $in: ids } }), already = rows.filter(row => interns.includes(row.id));
    if (already.length) refuse(`${names(already)} ${already.length === 1 ? "is already an intern" : "are already interns"}.`);
  }
  return { replaced: sent };
}

/** The terms and the card of a new offer or a direct enrolment, for one person or many. */
async function newOffer(kind: Kind, ids: string[], input: Record<string, any>, ctx: PlanContext) {
  const rows = await applicationsFor(ctx, ids), people = peopleOf(rows), one = rows.length === 1;
  if (!one && (input.duration || input.policy_profile)) refuse("A different length or a policy profile is set for one person at a time.");
  if (kind !== "formal" && input.open_for_days !== undefined) refuse(kind === "instant" ? "An instant offer is open until the end of the start day, so it takes no number of days." : "Someone who joins directly has nothing to answer, so there is no number of days.");
  const { replaced } = await checkCanGet(kind, rows, ctx);

  const roleIds = [...new Set(rows.map(row => str(row.row.programId)))];
  const roles = new Map<string, any>((await ctx.collection("programs").find({ _id: { $in: roleIds } }, { projection: { stipend: 1, payType: 1 } }).toArray()).map((role: any) => [String(role._id), role]));
  const noRole = rows.filter(row => !roles.has(str(row.row.programId)));
  if (noRole.length) refuse(`The internship role of ${names(noRole)} isn't in the portal any more.`);
  const commission = [...roles.values()].filter(role => role.payType === "commission").length;
  if (commission && commission < roles.size) refuse("Send commission-based offers separately, so everyone sees the correct compensation.");
  const most = [...new Set([...roles.values()].map(role => commission ? 0 : Number(role.stipend ?? 0)))], limit = Math.min(...most);
  if (input.stipend === undefined && most.length > 1) refuse("These roles have different stipends. Ask which stipend to offer, or prepare one role at a time.");
  const pay = input.stipend ?? limit;
  if (pay > limit) refuse(commission ? "A commission-based role has no fixed stipend." : `The stipend can be at most ₹${limit.toLocaleString("en-IN")} a month for ${roles.size === 1 ? "this role" : "these roles"}.`);

  const config = await settingsOf(ctx), lead = normalizeLeadDays(config.onboardingLeadDays), today = civilToday(ctx.now);
  const earliest = kind === "formal" ? earliestStartDate(today, lead) : today, first = input.start_on ?? earliest;
  if (first < earliest) refuse(kind === "formal" ? `Formal offers must close ${lead} days before the internship starts, so the start date must be ${displayDate(earliest)} or later.` : "The start date must be today or later.");
  const longest = maxOpenDays(first, today, lead), days = input.open_for_days ?? defaultWindow(longest);
  if (kind === "formal" && days > longest) refuse(`For a start on ${displayDate(first)} the offer can be open for at most ${plural(longest, "day")}.`);

  // One preview for each role: roles can have their own length. The first shows whether policies are in use.
  const route = kind === "instant" ? { route: "instant" } : kind === "direct" ? { direct: true } : { expiresInDays: days }, exception = override(input);
  const previews = new Map<string, any>();
  for (const roleId of roleIds) {
    const asked = { applicationId: rows.find(row => str(row.row.programId) === roleId)!.id, startOn: first, ...route, ...exception };
    let preview = await ctx.read("offer.preview", asked);
    if (input.policy_profile && !preview.policy) refuse("Internship policies aren't in use for new offers yet, so leave out \"policy_profile\".");
    if (input.policy_profile && preview.policy.profile !== input.policy_profile) preview = await ctx.read("offer.preview", { ...asked, policyProfile: input.policy_profile });
    previews.set(roleId, preview);
  }
  const preview = previews.get(roleIds[0]!);
  if ([...previews.values()].some(other => other.endOn !== preview.endOn || other.durationLabel !== preview.durationLabel)) refuse("These people are in roles with different internship lengths. Prepare one role at a time.");

  const text = input.message || DEFAULT_MESSAGES[kind];
  const items = rows.map(row => {
    const own = previews.get(str(row.row.programId));
    return {
      applicationId: row.id, startOn: own.startOn, endOn: own.endOn, configRevision: own.configRevision, stipend: pay, message: text, ...reviewed(own), ...exception,
      ...(kind === "formal" ? { expiresInDays: days } : kind === "instant" ? { route: "instant" } : { agreementNote: input.agreement_note }),
    };
  });
  const schedules = rows.map(row => `${internScheduleLabel(row.row.schedule)}, ${str(row.row.workMode) || "remote"}`), early = rows.filter(row => row.status !== "Selected");
  const defaults = [input.start_on ? "" : "start date", input.stipend === undefined && !commission ? "stipend" : "", kind === "formal" && input.open_for_days === undefined ? "days to answer" : "", input.message ? "" : "welcome message"].filter(Boolean);
  const batches = rows.map(row => joiningBatchFor(config, row.row) || "no batch");
  const emails = kind === "formal" ? `${emailsRightAway(rows.length, "Your Olentra internship offer")}. The offer letter PDF follows when they accept.`
    : kind === "instant" ? `${plural(rows.length, "instant offer email")} with a one-time portal link, right away. The offer letter PDF follows when they accept.`
    : `${plural(rows.length, "welcome email")} with portal access and the offer letter PDF, right away.`;
  const fields: CardField[] = [
    everyone(people),
    { label: "How", value: KIND_TEXT[kind] },
    { label: "Role", value: one ? rows[0]!.program : tally(rows.map(row => row.program)) },
    { label: "Schedule", value: one ? schedules[0]! : tally(schedules) },
    ...(kind === "formal" ? [] : [{ label: "Application status", value: `Now: ${one ? rows[0]!.status : tally(rows.map(row => row.status))}. Becomes: ${kind === "direct" ? "Joined" : "Selected"}` }]),
    { label: "Length", value: preview.durationLabel }, { label: "Starts", value: displayDate(preview.startOn) }, { label: "Ends", value: displayDate(preview.endOn) },
    { label: "Pay", value: compensationLabel({ ...preview, stipend: pay }) },
    { label: "Respond by", value: kind === "direct" ? "Nothing to answer: they join now" : at(preview.expiresOn) },
    ...(exception.reason ? [{ label: "Reason for the different length", value: exception.reason }] : []),
    ...(kind === "direct" ? [{ label: "How they agreed", value: input.agreement_note }, { label: "Batch", value: one ? batches[0]! : tally(batches) }] : []),
    { label: "Welcome message", value: text },
    ...policyFields(preview.policy),
    ...(defaults.length ? [{ label: "Portal defaults used", value: `Nobody said otherwise, so the portal's own: ${defaults.join(", ")}` }] : []),
    { label: "Emails", value: emails }, { label: "Also", value: "A notification in their portal" },
  ];
  const notes = [
    kind === "direct" ? `This can't be undone here. They still upload their onboarding documents afterwards${preview.policy ? ", and confirm the policies in their portal first" : ""}. They can see how they agreed on their timeline. If automatic Slack invitations are on, Slack's invitation email follows.` : "",
    kind === "direct" && replaced.length ? `${names(replaced)} ${replaced.length === 1 ? "has" : "have"} an unanswered offer, which this replaces.` : "",
    kind === "instant" && early.length ? `${names(early)} ${early.length === 1 ? "is" : "are"} selected as the offer goes out, with no separate selection email.` : "",
    kind !== "direct" ? "An offer can't be taken back here once it is sent." : "",
    new Set(rows.map(row => str(row.row.schedule))).size > 1 ? "Full-time and part-time people are mixed here, and they all get the same terms." : "",
  ].filter(Boolean);
  return { rows, items, people, fields, note: notes.join(" "), preview, detail: { names: nameById(rows), respondBy: kind === "direct" ? "" : at(preview.expiresOn), startOn: displayDate(preview.startOn) } };
}
const manyOutcome = (result: { done: number; failed: Skipped[] }, plan: Pick<Plan, "detail">, what: string) => `${plural(result.done, "person", "people")} ${what}.${problems(result.failed, plan.detail?.names)}`;

/** The unanswered offer a change is about. Someone who withdrew or was rejected can't answer it any more. */
async function openOffer(ctx: PlanContext, id: string) {
  const [row] = await applicationsFor(ctx, [id]), offer = await offerOf(ctx, id);
  if (offer?.status !== "Sent" || row!.status !== "Selected") return refuse(`${row!.name} has no offer waiting for an answer.${offer ? ` The offer is ${str(offer.status)} and the application ${row!.status}.` : ""}`);
  return { row: row!, offer };
}

export const OFFER_SEND_CHANGES: Record<string, ChangeRule> = {
  send_offer: {
    page: PAGE, title: "Send an offer to one person", level: "approve", test: "people", repeat: "key",
    description: "Sends one applicant a formal offer (they must be Selected, and accept before a deadline) or an instant offer (selects them, and accepting makes them an intern at once), and emails them. Ask which kind if it wasn't said. For several people use send_offers_to_many; for someone who already agreed use enrol_directly.",
    words: "internship offer letter formal instant hire make",
    methods: ["offer.send", "offer.preview"],
    params: { application_id: applicationId, kind: oneOf(["formal", "instant"], "What the person asked for. Ask if they didn't say."), start_on: startOn, stipend, open_for_days: openFor, message, duration, duration_reason: durationReason, policy_profile: profile },
    required: ["application_id", "kind"],
    async plan(input, ctx) {
      const made = await newOffer(input.kind, [input.application_id], input, ctx);
      return { params: made.items[0]!, people: made.people, detail: made.detail, title: `Send ${made.rows[0]!.name} ${input.kind === "formal" ? "a formal" : "an instant"} offer`, fields: made.fields, note: made.note };
    },
    outcome: (_result, plan) => `The offer was sent. They can answer until ${plan.detail?.respondBy}.`,
  },

  send_offers_to_many: {
    page: PAGE, title: "Send offers to several people", level: "typed", test: "people", repeat: "key",
    description: "Sends 2 to 100 applicants the same formal or instant offer and emails each of them. Formal offers need everyone to be Selected. Everyone gets the same start date, stipend and message, so their roles must have the same length. Ask which kind if it wasn't said.",
    words: "bulk offers batch internship offer letters formal instant everyone",
    methods: ["offer.send", "offer.preview"],
    params: { application_ids: several, kind: oneOf(["formal", "instant"], "What the person asked for. Ask if they didn't say."), start_on: startOn, stipend, open_for_days: openFor, message },
    required: ["application_ids", "kind"],
    async plan(input, ctx) {
      const made = await newOffer(input.kind, input.application_ids, input, ctx), count = made.items.length;
      return { params: { offers: made.items }, people: made.people, detail: made.detail, title: `Send ${count} ${input.kind} offers`, fields: made.fields, note: made.note, phrase: `OFFER ${count}` };
    },
    run: (plan, ctx) => oneByOne("offer.send", plan.params.offers, ctx),
    outcome: (result, plan) => `${manyOutcome(result, plan, "sent an offer")} They can answer until ${plan.detail?.respondBy}.`,
  },

  enrol_directly: {
    page: PAGE, title: "Join people directly, without an offer", level: "typed", test: "people", repeat: "key",
    description: "For people who already agreed in person or on a call: records the offer as accepted for them and makes them active interns now, with a welcome email and their offer letter. It can't be undone. Needs how and when they agreed. A different length or policy profile is for one person at a time.",
    words: "enroll enrol join direct skip offer agreed in person add intern",
    methods: ["offer.enrollDirect", "offer.preview"],
    params: { application_ids: applicationIds, agreement_note: agreementNote, start_on: startOn, stipend, message, duration, duration_reason: durationReason, policy_profile: profile },
    required: ["application_ids", "agreement_note"],
    async plan(input, ctx) {
      if (input.agreement_note.length < 5) throw invalid("Say how and when they agreed, in \"agreement_note\".");
      const made = await newOffer("direct", input.application_ids, input, ctx), count = made.items.length;
      return { params: { enrolments: made.items }, people: made.people, detail: made.detail, title: count === 1 ? `Make ${made.rows[0]!.name} an intern now` : `Make ${count} people interns now`, fields: made.fields, note: made.note, phrase: `ENROL ${count}` };
    },
    run: (plan, ctx) => oneByOne("offer.enrollDirect", plan.params.enrolments, ctx),
    outcome: (result, plan) => `${manyOutcome(result, plan, "joined")} The start date is ${plan.detail?.startOn}.`,
  },

  remind_about_offer: {
    page: PAGE, title: "Remind someone to answer their offer", level: "approve", test: "people", repeat: "key",
    description: "Emails one person a reminder about their open offer. On an offer's last day the portal sends one reminder itself, so a second one that day needs again: true, and only if the person asks for it knowing that.",
    words: "nudge chase follow up unanswered offer reminder",
    methods: ["offer.remind"], params: { application_id: applicationId, again: bool("Send a second reminder on the last day.") }, required: ["application_id"],
    async plan(input, ctx) {
      const { row, offer } = await openOffer(ctx, input.application_id), now = ctx.now.getTime(), ends = Date.parse(offer.expiresOn);
      if (!Number.isFinite(ends)) refuse("This offer has no deadline, and the portal only sends reminders about one.");
      if (ends <= now) refuse(`${row.name}'s offer expired on ${at(offer.expiresOn)}. Extend it instead.`);
      // The portal's own rule (lifecycle.service.ts, offer.remind).
      const covered = ends <= now + 86_400_000 && offer.reminderSentFor === offer.expiresOn && (offer.reminderSentVersion ?? Number(offer.currentVersion || 1)) === Number(offer.currentVersion || 1);
      if (covered && !input.again) refuse(`${row.name} already got the reminder for the last day. Ask whether a second one today is wanted, then use again: true.`);
      if (Date.parse(offer.lastManualReminderAt) >= now - 10 * 60_000 && covered) refuse("A reminder was sent in the last 10 minutes. Wait a little before sending another.");
      return {
        params: { applicationId: row.id, ...(covered ? { force: true } : {}) }, people: peopleOf([row]), title: `Remind ${row.name} about their offer`,
        fields: [who(peopleOf([row])), { label: "Offer", value: `${row.program}. ${dates(offer)}` }, { label: "They have until", value: at(offer.expiresOn) }, { label: "Last reminder", value: offer.lastReminderQueuedAt ? at(offer.lastReminderQueuedAt) : "None" }, { label: "Emails", value: emailsRightAway(1, "Personal offer reminder") }],
        ...(covered ? { note: "They already got a reminder for the last day. This is a second one." } : {}),
      };
    },
    outcome: result => result.queued ? "The reminder is on its way." : `No reminder was sent. ${result.reason ?? ""}`.trim(),
  },

  set_offer_deadline: {
    page: PAGE, title: "Move one offer's deadline to a date", level: "approve", test: "people", repeat: "key",
    description: "Gives one person until a later date to answer their formal offer, and emails the offer again with the new deadline. The date is at most 30 days away and must leave the days needed before the start date. To add days to one or many offers use extend_offers.",
    words: "extend more time offer expiry until deadline",
    methods: ["offer.extend"], params: { application_id: applicationId, respond_by: { type: "day", about: "The last day to answer. The offer closes at 11:59 PM India time." } }, required: ["application_id", "respond_by"],
    async plan(input, ctx) {
      const { row, offer } = await openOffer(ctx, input.application_id);
      if (offer.route === "instant") refuse("An instant offer stays open until the end of its start date. Revise the offer to move the start date.");
      const days = civilDaysBetween(civilToday(ctx.now), input.respond_by), until = decisionDeadline(ctx.now.toISOString(), days);
      if (days < 1 || days > 30) refuse("The new deadline must be from tomorrow to 30 days from today.");
      if (offer.expiresOn && until <= offer.expiresOn) refuse(`The deadline is already ${at(offer.expiresOn)}. Choose a later date.`);
      const problem = offerWindowProblem({ startOn: offer.startOn, deadlineIso: until, leadDays: normalizeLeadDays((await settingsOf(ctx)).onboardingLeadDays) });
      if (problem) refuse(`${problem} To give more time, revise the offer with a later start date.`);
      return {
        params: { applicationId: row.id, days }, people: peopleOf([row]), detail: { until: at(until) }, title: `Give ${row.name} more time to answer`,
        fields: [who(peopleOf([row])), { label: "Offer", value: `${row.program}. ${dates(offer)}` }, { label: "Deadline now", value: at(offer.expiresOn) }, { label: "Becomes", value: at(until) }, { label: "Emails", value: "1 offer email with the new deadline, right away" }, { label: "Also", value: "A notification in their portal" }],
      };
    },
    outcome: (_result, plan) => `The offer is now open until ${plan.detail?.until}.`,
  },

  extend_offers: {
    page: PAGE, title: "Extend offers by some days", level: "approve", test: "people", repeat: "key",
    description: "Moves the deadline of one or more unanswered formal offers later by 1 to 30 days and emails each person. Days count from each offer's own deadline, or from today if it has passed, so expired offers open again. Offers too close to their start date are left out: revise those.",
    words: "extension more time deadline expired reopen bulk",
    methods: ["offer.extendMany", "offer.extendable"], params: { application_ids: applicationIds, days: { type: "int", min: 1, max: 30, about: "Days to add. Left out: 3, the portal's default." } }, required: ["application_ids"],
    async plan(input, ctx) {
      const rows = await applicationsFor(ctx, input.application_ids), days = input.days ?? 3;
      const listed = new Map<string, any>((await ctx.read("offer.extendable", { days })).items.map((item: any) => [item.applicationId, item]));
      const can = rows.filter(row => listed.has(row.id) && !listed.get(row.id).blocked), left = rows.filter(row => !can.includes(row));
      const why = left.map(row => `${row.name}: ${listed.get(row.id)?.blocked ?? "No offer is waiting for an answer."}`).join(" ");
      if (!can.length) refuse(`None of these offers can be extended by ${plural(days, "day")}. ${why}`);
      const people = peopleOf(can), moves = can.map(row => { const item = listed.get(row.id); return `${at(item.expiresOn)}${item.state === "Expired" ? " (expired)" : ""} → ${at(item.newExpiresOn)}`; });
      const groups = [...new Set(moves)].map(move => can.length === 1 ? move : `${move}: ${plural(moves.filter(other => other === move).length, "person", "people")}`);
      return {
        params: { days, applicationIds: can.map(row => row.id), ...testMode(ctx) }, people, detail: { names: nameById(can), days }, title: can.length === 1 ? `Extend ${can[0]!.name}'s offer by ${plural(days, "day")}` : `Extend ${can.length} offers by ${plural(days, "day")}`,
        fields: [everyone(people), { label: "Deadline", value: groups.join("\n") }, { label: "Days added", value: `${days}${input.days === undefined ? " (the portal's default)" : ""}` }, { label: "Emails", value: emailsRightAway(can.length, "Extended offer") }, { label: "Also", value: "A notification in their portal" }],
        ...(left.length ? { note: `Left out: ${why}` } : {}),
      };
    },
    outcome: (result, plan) => `${plural(result.extended, "offer")} extended by ${plural(plan.detail?.days, "day")}.${problems(skippedRows(result.skipped), plan.detail?.names)}`,
  },

  tell_offer_expired: {
    page: PAGE, title: "Tell people their offer expired", level: "approve", test: "people", repeat: "key",
    description: "Emails people whose offer passed its deadline with no answer that it expired. Anyone already told is left out, unless that email failed. It doesn't change the offer; to give them more time use extend_offers.",
    words: "expired notice lapsed notify deadline passed",
    methods: ["offer.notifyExpired", "offer.expiredNotices"], params: { application_ids: applicationIds }, required: ["application_ids"],
    async plan(input, ctx) {
      const rows = await applicationsFor(ctx, input.application_ids);
      const listed = new Map<string, any>((await ctx.read("offer.expiredNotices")).items.map((item: any) => [item.applicationId, item]));
      const reason = (row: ApplicationRow) => { const item = listed.get(row.id); return !item ? "The offer isn't expired, or was answered." : item.blocked ?? (item.notified ? "Already told." : ""); };
      const can = rows.filter(row => !reason(row)), left = rows.filter(row => reason(row)), why = left.map(row => `${row.name}: ${reason(row)}`).join(" ");
      if (!can.length) refuse(`Nobody here needs this email. ${why}`);
      const people = peopleOf(can), expired = can.map(row => at(listed.get(row.id).expiresOn));
      return {
        params: { applicationIds: can.map(row => row.id), ...testMode(ctx) }, people, detail: { names: nameById(can) }, title: can.length === 1 ? `Tell ${can[0]!.name} their offer expired` : `Tell ${can.length} people their offer expired`,
        fields: [who(people), { label: "Expired", value: can.length === 1 ? expired[0]! : [...new Set(expired)].map(day => `${day}: ${expired.filter(other => other === day).length}`).join("\n") }, { label: "Emails", value: emailsRightAway(can.length, "Offer expired") }],
        ...(left.length ? { note: `Left out: ${why}` } : {}),
      };
    },
    outcome: (result, plan) => `${plural(result.notified, "email")} on the way.${problems(skippedRows(result.skipped), plan.detail?.names)}`,
  },

  revise_offer: {
    page: PAGE, title: "Revise an offer's dates or terms", level: "approve", test: "people", repeat: "key",
    description: "Proposes new dates (or a different length, or policy terms) for one person's open or accepted offer and emails them. An accepted offer stays as it is until they accept the revision; an open offer is replaced at once. The reason is sent to them. Pay and the welcome message stay the same.",
    words: "change start date schedule revision reschedule internship postpone longer shorter",
    methods: ["offer.revise", "offer.preview"],
    params: {
      application_id: applicationId, start_on: { type: "day", about: "New first day. Left out: the start date stays." }, reason: prose(2000, "Why, in the person's words. The applicant reads it."),
      days_to_answer: { type: "int", min: 1, max: 30, about: "Left out: 7, or fewer if the start date needs it." }, duration, policy_profile: profile,
    },
    required: ["application_id", "reason"],
    async plan(input, ctx) {
      const [row] = await applicationsFor(ctx, [input.application_id]), id = row!.id, offer = await offerOf(ctx, id), today = civilToday(ctx.now);
      if (!offer || !["Sent", "Accepted"].includes(offer.status) || !["Selected", "Joined"].includes(row!.status)) return refuse(`Only an open or accepted offer can be revised. ${row!.name} has ${offer ? `an offer that is ${offer.status}, and the application is ${row!.status}` : "no offer"}.`);
      if (offer.pendingRevision && offer.pendingRevision.expiresOn > ctx.now.toISOString()) refuse(`${row!.name} already has a revision to answer by ${at(offer.pendingRevision.expiresOn)}. Withdraw it first.`);
      if (await ctx.collection("interns").findOne({ applicationId: id, status: { $in: ["Completed", "Dropped"] } }) || await ctx.collection("certificates").findOne({ applicationId: id })) refuse("This internship is over or has its certificate, so the offer can't be revised.");
      const first = input.start_on ?? offer.startOn, moves = first !== offer.startOn, instant = offer.status === "Sent" && offer.route === "instant";
      if (first < today && (moves || instant)) refuse("The new start date must be today or later.");
      if (instant && input.days_to_answer !== undefined) refuse("An instant offer is open until the end of the start day, so it takes no number of days.");
      const lead = normalizeLeadDays((await settingsOf(ctx)).onboardingLeadDays), days = input.days_to_answer ?? defaultWindow(moves ? maxOpenDays(first, today, lead) : 30);
      const asked = { applicationId: id, revising: true, startOn: first, reason: input.reason, expiresInDays: days, ...(input.policy_profile ? { policyProfile: input.policy_profile } : {}), ...(input.duration ? { durationOverride: input.duration } : {}) };
      const preview = await ctx.read("offer.preview", asked), role = await ctx.collection("programs").findOne({ _id: row!.row.programId }, { projection: { stipend: 1 } });
      if (Number(offer.stipend ?? 0) > Number(role?.stipend ?? 0) && preview.payType !== "commission") refuse("The stipend on this offer is above the role's limit today, so the portal won't revise it. Raise the role's stipend first.");
      const accepted = offer.status === "Accepted", people = peopleOf([row!]);
      return {
        params: { ...asked, configRevision: preview.configRevision, endOn: preview.endOn, ...reviewed(preview, input.policy_profile ?? null) }, people, detail: { accepted, until: at(preview.expiresOn) }, title: `Revise ${row!.name}'s offer`,
        fields: [
          who(people), { label: "Role", value: row!.program }, { label: "Now", value: dates(offer) }, { label: "Becomes", value: dates(preview) }, { label: "Schedule", value: `${preview.schedule}, ${preview.workMode}` },
          { label: "Pay", value: `${compensationLabel({ ...offer, payType: preview.payType })} (stays the same)` }, { label: "Respond by", value: `${at(preview.expiresOn)}${input.days_to_answer === undefined && !instant ? ` (the portal's default of ${plural(days, "day")})` : ""}` },
          { label: "Reason, sent to them", value: input.reason }, ...policyFields(preview.policy),
          { label: "Until they answer", value: accepted ? "The offer they accepted stays in effect" : "This replaces the offer they have now" },
          { label: "Emails", value: "1 revised offer email, right away" }, { label: "Also", value: "A notification in their portal" },
        ],
      };
    },
    outcome: (_result, plan) => `The revised offer was sent. They can answer until ${plan.detail?.until}.${plan.detail?.accepted ? " Until then the accepted dates stay in effect." : ""}`,
  },

  withdraw_offer_revision: {
    page: PAGE, title: "Withdraw an offer revision", level: "approve", test: "people", repeat: "key",
    description: "Takes back a revision of an accepted offer that the person hasn't answered. The offer they accepted stays in effect, and they are emailed. It doesn't withdraw the offer itself: the portal has no way to do that.",
    words: "cancel revision take back schedule change",
    methods: ["offer.revision.withdraw"], params: { application_id: applicationId }, required: ["application_id"],
    async plan(input, ctx) {
      const [row] = await applicationsFor(ctx, [input.application_id]), offer = await offerOf(ctx, row!.id), pending = offer?.pendingRevision, people = peopleOf([row!]);
      if (!pending) return refuse(`${row!.name} has no offer revision waiting for an answer.`);
      return {
        params: { applicationId: row!.id, version: Number(pending.version) }, people, title: `Withdraw the revision of ${row!.name}'s offer`,
        fields: [who(people), { label: "Withdrawn", value: dates(pending) }, { label: "Its reason was", value: str(pending.reason) || "None given" }, { label: "Stays in effect", value: dates(offer) }, { label: "Emails", value: "1 email that the revision was withdrawn, right away" }, { label: "Also", value: "A notification in their portal" }],
      };
    },
    outcome: () => "The revision was withdrawn. The offer they accepted stays in effect.",
  },
};
