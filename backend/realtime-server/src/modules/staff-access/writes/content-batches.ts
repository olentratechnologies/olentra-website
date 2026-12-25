import { MAX_WELCOME_RECIPIENTS, sessionTimeLabel } from "../../lifecycle/batch-welcome";
import type { CardField, ChangeRule, FieldSpec, PlanContext } from "../write-rules";
import { batchFor, emailText, instant, int } from "./content-shared";
import { applicationId, applicationIds, applicationsFor, missing, names, plural, prose, refuse, testMode, text, who } from "./helpers";

/**
 * A batch's welcome email and first session. Handlers read end to end: modules/lifecycle/batch-welcome.ts.
 * Every one filters by Test mode. The host's link is never offered.
 */
const PAGE = "Offers", batch = text(120, "Such as Batch 2.");
const sessionParams: Record<string, FieldSpec> = { batch, title: text(120, "The session's name."), starts_at: instant("When the session starts."), minutes: int(15, 240), note: prose(1000, "An extra note from the team, shown in the email.") };
type Someone = { applicationId: string; name: string; email: string };
type Status = { batch: string; record: { session: { title: string; startsAt: string; minutes: number } } | null; audience: Someone[]; newcomers: Someone[]; leftOut: Someone[]; recipients: (Someone & { stillInAudience: boolean; delivery: { status: string; error: string | null } | null })[]; zoom: { ready: boolean; hostEmail: string | null; problem: string | null }; sessionStarted: boolean; open: { count: number } };

const peopleOf = (rows: readonly Someone[]) => rows.map(row => ({ id: row.applicationId, name: row.name || row.email, email: row.email }));
const statusOf = async (ctx: PlanContext, name: string): Promise<Status> => ctx.read("batchWelcome.status", { batch: await batchFor(ctx, name) });
const session = (value: { title: string; startsAt: string; minutes: number }) => `${value.title}\n${sessionTimeLabel(value.startsAt)}, ${value.minutes} minutes`;
/** The real email for the first person on the list. Its joining link is a made-up one, which the card doesn't need. */
async function preview(ctx: PlanContext, status: Status, input: Record<string, any>) {
  const params = { batch: status.batch, session: { title: input.title, startsAt: input.starts_at, minutes: input.minutes }, note: input.note ?? "" }, email = await ctx.read("batchWelcome.preview", params);
  const example = email.previewFor ? ` (as ${email.previewFor.name} gets it)` : "";
  return { params, clash: email.clash as string | null, fields: [{ label: "Session", value: session(params.session) }, { label: `Email subject${example}`, value: email.subject }, { label: `Email text${example}`, value: String(email.text).replace(/https?:\/\/\S*zoom\.us\/\S*/gi, "(their own Zoom link)") }] as CardField[] };
}
function readyFor(status: Status) {
  if (!status.record) return refuse(`${status.batch}'s welcome email hasn't been sent yet. Use send_batch_welcome.`);
  if (status.sessionStarted) refuse("The session has already started.");
  return status.record;
}
const tooMany = (count: number) => { if (count > MAX_WELCOME_RECIPIENTS) refuse(`That is ${count} people, and a welcome email goes to at most ${MAX_WELCOME_RECIPIENTS} at once.`); };

export const BATCH_WELCOME_CHANGES: Record<string, ChangeRule> = {
  send_batch_welcome: {
    page: PAGE, title: "Send a batch's welcome email", level: "typed", test: "scoped", repeat: "key", group: true,
    description: "Emails everyone in a batch who accepted an offer a welcome with their first session, and creates the Zoom meeting. It goes once per batch; later joiners get it with send_batch_welcome_to_new_people. Try send_batch_welcome_test first.",
    words: "orientation introduction first session kickoff zoom", methods: ["batchWelcome.send", "batchWelcome.status", "batchWelcome.preview"], params: { ...sessionParams, leave_out: applicationIds }, required: ["batch", "title", "starts_at", "minutes"],
    async plan(input, ctx) {
      const status = await statusOf(ctx, input.batch), skip = new Set<string>(input.leave_out ?? []), unknown = [...skip].find(one => !status.audience.some(row => row.applicationId === one));
      if (status.record) refuse(`${status.batch}'s welcome email was already sent. For people who accepted since, use send_batch_welcome_to_new_people.`);
      if (unknown) missing(`${unknown} isn't among the people in ${status.batch} who accepted an offer.`);
      if (!status.zoom.ready) refuse(status.zoom.problem ?? "Zoom isn't ready.");
      const people = peopleOf(status.audience.filter(row => !skip.has(row.applicationId)));
      if (!people.length) refuse(`Nobody in ${status.batch} would get it: no one there has accepted an offer.`);
      tooMany(people.length);
      const email = await preview(ctx, status, input);
      if (email.clash) refuse(email.clash);
      return {
        params: { ...email.params, leaveOut: [...skip], confirm: status.batch, ...testMode(ctx) }, people, phrase: status.batch, title: `Send ${status.batch}'s welcome email to ${plural(people.length, "person", "people")}`,
        fields: [who(people), ...email.fields, { label: "Emails", value: `${plural(people.length, "email")}, right away, and the same number of portal notifications` }, { label: "Zoom", value: "1 meeting is created on the company account, with a personal link for each person" }],
        note: `This goes once per batch.${skip.size ? ` Left out: ${names(peopleOf(status.audience.filter(row => skip.has(row.applicationId))))}.` : ""}${status.open.count ? ` ${plural(status.open.count, "offer")} in this batch ${status.open.count === 1 ? "is" : "are"} still unanswered; those people can get it later.` : ""}`,
      };
    },
    outcome: (result: { queued: number }, plan) => `${plan.params.batch}'s welcome email is queued for ${plural(result.queued, "person", "people")}, and the Zoom meeting is set up.`,
  },

  send_batch_welcome_test: {
    page: PAGE, title: "Send yourself a batch welcome test", level: "approve", test: "scoped", repeat: "key",
    description: "Emails you, and nobody else, what a batch's welcome email will look like. No Zoom meeting is created.", words: "preview try orientation", methods: ["batchWelcome.test", "batchWelcome.status", "batchWelcome.preview"], params: sessionParams, required: ["batch", "title", "starts_at", "minutes"],
    async plan(input, ctx) {
      const status = await statusOf(ctx, input.batch);
      if (!status.audience.length) refuse(`Nobody in ${status.batch} has accepted an offer yet, so there is no one to base the test on.`);
      const email = await preview(ctx, status, input);
      return { params: { ...email.params, ...testMode(ctx) }, title: `Send yourself ${status.batch}'s welcome email`, fields: [{ label: "To", value: `You (${ctx.actor.email})` }, ...email.fields, { label: "Emails", value: "1, only to you" }], ...(email.clash ? { note: email.clash } : {}) };
    },
    outcome: () => "The test email is on its way to you.",
  },

  send_batch_welcome_to_new_people: {
    page: PAGE, title: "Send the batch welcome to new people", level: "typed", test: "scoped", repeat: "key", group: true,
    description: "Sends a batch's welcome email, with the session already set, to people who accepted after it went out, or to the ones you name. Anyone not named is left out from then on.", words: "newcomers late joiners orientation", methods: ["batchWelcome.sendNewcomers", "batchWelcome.status"], params: { batch, application_ids: applicationIds }, required: ["batch"],
    async plan(input, ctx) {
      const status = await statusOf(ctx, input.batch), record = readyFor(status), unsent = [...status.newcomers, ...status.leftOut], wanted: string[] | undefined = input.application_ids;
      if (!status.zoom.ready) refuse(status.zoom.problem ?? "Zoom isn't ready.");
      const people = peopleOf(wanted ? wanted.map(one => unsent.find(row => row.applicationId === one) ?? refuse(`${one} has the email already, or hasn't accepted an offer in ${status.batch}.`)) : status.newcomers);
      if (!people.length) refuse(`Everyone in ${status.batch} who accepted has it already.`);
      tooMany(people.length);
      const others = wanted ? status.newcomers.filter(row => !wanted.includes(row.applicationId)) : [];
      return {
        params: { batch: status.batch, ...(wanted ? { applicationIds: wanted } : {}), confirm: status.batch, ...testMode(ctx) }, people, phrase: status.batch, title: `Send ${status.batch}'s welcome email to ${plural(people.length, "new person", "new people")}`,
        fields: [who(people), { label: "Session", value: session(record.session) }, ...await emailText(ctx, "batch-welcome", { batchName: status.batch }), { label: "Emails", value: `${plural(people.length, "email")}, right away, and the same number of portal notifications` }, { label: "Zoom", value: "Each person gets their own link to the meeting" }],
        ...(others.length ? { note: `Not included, and left out from now on: ${names(peopleOf(others))}.` } : {}),
      };
    },
    outcome: (result: { queued: number }, plan) => `${plan.params.batch}'s welcome email is queued for ${plural(result.queued, "person", "people")}.`,
  },

  // Zoom is changed before the portal's own record, so a lost answer can't simply be tried again.
  move_batch_session: {
    page: PAGE, title: "Move a batch's first session", level: "typed", test: "scoped", repeat: "never",
    description: "Changes the date, time or length of a batch's first session after its welcome email went out. The Zoom meeting moves, and everyone who got the welcome is emailed the new time. Their links stay the same.", words: "reschedule orientation change time zoom", methods: ["batchWelcome.move", "batchWelcome.status", "batchWelcome.preview"],
    params: { batch, starts_at: instant("The new start."), minutes: int(15, 240, "The new length. Leave out to keep it.") }, required: ["batch", "starts_at"],
    async plan(input, ctx) {
      const status = await statusOf(ctx, input.batch), before = readyFor(status).session, next = { title: before.title, startsAt: input.starts_at, minutes: input.minutes ?? before.minutes };
      if (Date.parse(next.startsAt) === Date.parse(before.startsAt) && next.minutes === before.minutes) refuse("That is the time it already has.");
      if (!status.zoom.ready) refuse(status.zoom.problem ?? "Zoom isn't ready.");
      const { clash } = await ctx.read("batchWelcome.preview", { batch: status.batch, session: next });
      if (clash) refuse(clash);
      const people = peopleOf(status.recipients), told = status.recipients.filter(row => row.delivery?.status === "sent" && row.stillInAudience).length;
      return {
        params: { batch: status.batch, startsAt: next.startsAt, minutes: next.minutes, confirm: status.batch, ...testMode(ctx) }, people, phrase: status.batch, title: `Move ${status.batch}'s first session`,
        fields: [who(people), { label: "Now", value: session(before) }, { label: "Becomes", value: session(next) }, ...(told ? await emailText(ctx, "batch-welcome-moved", { batchName: status.batch }) : []), { label: "Emails", value: told ? `${plural(told, "email")} about the new time, right away` : "None. Nobody has received the welcome email yet, and it will show the new time." }, { label: "Notifications", value: `${people.length} in the portal` }, { label: "Zoom", value: "The meeting is moved. Everyone's link stays the same." }],
      };
    },
    outcome: (result: { told: number; startsAt: string }) => `The session is now ${sessionTimeLabel(result.startsAt)}. ${result.told ? `Up to ${plural(result.told, "person", "people")} emailed; anyone who has left since is skipped.` : "Nobody needed an email."}`,
  },

  retry_batch_welcome: {
    page: PAGE, title: "Send one failed welcome email again", level: "approve", test: "scoped", repeat: "key",
    description: "Sends a batch's welcome email again to one person whose email failed.", words: "resend failed bounce orientation", methods: ["batchWelcome.retry", "batchWelcome.status"], params: { batch, application_id: applicationId }, required: ["batch", "application_id"],
    async plan(input, ctx) {
      await applicationsFor(ctx, [input.application_id]);
      const status = await statusOf(ctx, input.batch), record = readyFor(status), row = status.recipients.find(item => item.applicationId === input.application_id) ?? missing("This person wasn't sent the welcome email.");
      if (row.delivery?.status !== "failed") refuse(`Only an email that failed can be sent again. This one is ${row.delivery?.status ?? "waiting"}.`);
      if (!row.stillInAudience) refuse(`${row.name} is no longer among the people in ${status.batch} who accepted an offer.`);
      return { params: { batch: status.batch, applicationId: row.applicationId, ...testMode(ctx) }, people: peopleOf([row]), title: `Send ${row.name} the welcome email again`, fields: [who(peopleOf([row])), { label: "Why it failed", value: row.delivery?.error || "Unknown" }, { label: "Session", value: session(record.session) }, ...await emailText(ctx, "batch-welcome", { batchName: status.batch }), { label: "Emails", value: "1 email, right away" }] };
    },
    outcome: () => "The welcome email is queued again.",
  },
};
