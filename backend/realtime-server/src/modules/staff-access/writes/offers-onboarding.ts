import { needsPolicyConfirmation } from "../../lifecycle/offer-agreement";
import type { ChecklistItem } from "../../onboarding/documents";
import { joiningBatchFor } from "../../programs/batches";
import { formatDeadline } from "../../programs/offer-policy.mjs";
import { civilToday, displayDate } from "../../programs/schedule.mjs";
import { invalid } from "../param-check";
import type { ChangeRule, PlanContext } from "../write-rules";
import { applicationId, applicationIds, applicationsFor, names, oneOf, peopleOf, plural, prose, refuse, str, tally, testMode, text, who } from "./helpers";
import { emailsRightAway, everyone, nameById, problems, skippedRows } from "./offers-shared";

/**
 * Changes to onboarding. Handlers read end to end: onboarding.approve, .approveMany, .reviewDocument,
 * .remind and .remindAll (modules/lifecycle/lifecycle.service.ts).
 */
const PAGE = "Offers";
/** The most one onboarding.remindAll request takes (MAX_ONBOARDING_REMINDERS). */
const MOST_REMINDERS = 500;
const DRAFT = "still a draft: they haven't submitted it";

async function onboardingOf(ctx: PlanContext, id: string) {
  const [form, offer, intern, config] = await Promise.all([
    ctx.collection("onboarding").findOne({ applicationId: id }), ctx.collection("offers").findOne({ applicationId: id, status: "Accepted" }),
    ctx.collection("interns").findOne({ applicationId: id }), ctx.collection("settings").findOne({ _id: "program" }),
  ]);
  const checklist = (Array.isArray(config?.onboardingDocuments) ? config.onboardingDocuments : []) as ChecklistItem[];
  return { form, offer, intern, config, checklist, documents: (form?.documents ?? {}) as Record<string, any> };
}
/** To the minute, so a file uploaded again after the card was made shows as a change. */
const moment = (iso: unknown) => str(iso) ? formatDeadline(str(iso)) : "date not recorded";
const day = (iso: unknown) => str(iso) ? displayDate(civilToday(new Date(str(iso)))) : "";

export const ONBOARDING_CHANGES: Record<string, ChangeRule> = {
  approve_onboarding: {
    page: PAGE, title: "Approve one person's onboarding", level: "approve", test: "people", repeat: "key",
    description: "Approves one person's submitted onboarding and emails them. They become an active intern. For someone who already joined directly or by an instant offer it signs off their documents, even if their form is still a draft. Required documents must be approved first, with review_onboarding_document.",
    words: "accept complete finish joining documents sign off intern",
    methods: ["onboarding.approve"], params: { application_id: applicationId }, required: ["application_id"],
    async plan(input, ctx) {
      const [row] = await applicationsFor(ctx, [input.application_id]), { form, offer, intern, config, checklist, documents } = await onboardingOf(ctx, row!.id);
      const joined = row!.status === "Joined" && Boolean(intern);
      if (form?.status === "Approved") refuse(`${row!.name}'s onboarding is already approved.`);
      if (!joined && (row!.status !== "Selected" || !offer)) refuse(`${row!.name} hasn't accepted an offer yet, so there is no onboarding to approve.`);
      if (needsPolicyConfirmation(offer)) refuse(`${row!.name} must first confirm the offer policies in their portal.`);
      if (!joined && form?.status !== "Submitted") refuse(`${row!.name} hasn't submitted their onboarding form yet. You can remind them with remind_about_onboarding.`);
      if (!joined && offer.startOn && offer.startOn < civilToday(ctx.now)) refuse(`The start date, ${displayDate(offer.startOn)}, has passed. Revise the offer with a new start date first.`);
      const waiting = checklist.filter(item => item.required && documents[item.id]?.status !== "Approved");
      if (waiting.length) refuse(`These documents must be approved first: ${waiting.map(item => `${item.label} (${str(documents[item.id]?.status) || "not uploaded"})`).join(", ")}.`);
      const people = peopleOf([row!]), start = intern?.startOn ?? offer?.startOn, end = intern?.endOn ?? offer?.endOn;
      const draft = form?.status !== "Submitted";
      return {
        params: { applicationId: row!.id }, people, detail: { joined }, title: `Approve ${row!.name}'s onboarding`,
        fields: [
          who(people), { label: "Role", value: row!.program }, { label: "Onboarding form", value: draft ? `Not submitted, ${DRAFT}` : `Submitted${form.submittedOn ? ` on ${day(form.submittedOn)}` : ""}` },
          { label: "Documents", value: checklist.map(item => `${item.label}: ${str(documents[item.id]?.status) || "not uploaded (optional)"}`).join("\n") || "None asked for" },
          { label: "Internship", value: start ? `${displayDate(start)} to ${displayDate(end)}` : "No dates on record" },
          { label: "Becomes", value: joined ? "Onboarding complete. They are already an intern" : `An active intern in ${joiningBatchFor(config, row!.row) || "no batch"}` },
          { label: "Emails", value: emailsRightAway(1, "Onboarding approved") }, { label: "Also", value: "A notification in their portal. If automatic Slack invitations are on and they have none yet, Slack may email one." },
        ],
        note: `${draft ? `Their onboarding form is ${DRAFT}. They joined without it, and approving closes the form as it is. ` : ""}An approval can't be undone here.`,
      };
    },
    outcome: (_result, plan) => plan.detail?.joined ? "The onboarding is complete." : "The onboarding is approved. They are now an active intern.",
  },

  approve_onboarding_for_many: {
    page: PAGE, title: "Approve onboarding for several people", level: "typed", test: "people", repeat: "key",
    description: "Approves onboarding for 2 to 100 people at once, together with their uploaded documents nobody has approved yet, and emails each of them. They become active interns. People who aren't ready are left out, with the reason. Ask the person whether they have looked at the documents.",
    words: "bulk accept complete all submitted joining documents interns",
    methods: ["onboarding.approveMany", "onboarding.reviewQueue"], params: { application_ids: { type: "list", of: { type: "id" }, min: 2, max: 100, about: "application_id of each person (they start with OL-)." } }, required: ["application_ids"],
    async plan(input, ctx) {
      const rows = await applicationsFor(ctx, input.application_ids), queue = await ctx.read("onboarding.reviewQueue");
      const items = new Map<string, any>(queue.items.map((item: any) => [item.applicationId, item])), labels = new Map<string, string>(queue.checklist.map((item: ChecklistItem) => [item.id, item.label]));
      const ready = rows.filter(row => items.get(row.id)?.ready), left = rows.filter(row => !ready.includes(row));
      const why = left.map(row => `${row.name}: ${items.get(row.id)?.blocked ?? "Onboarding isn't waiting for approval."}`).join(" ");
      if (!ready.length) refuse(`Nobody here is ready to be approved. ${why}`);
      const people = peopleOf(ready), waiting = ready.flatMap(row => (items.get(row.id).pendingDocs as string[]).map(id => labels.get(id) ?? id));
      const forms = await ctx.collection("onboarding").find({ applicationId: { $in: ready.map(row => row.id) } }, { projection: { applicationId: 1, status: 1, documents: 1 } }).toArray();
      const uploads = ready.flatMap(row => (items.get(row.id).pendingDocs as string[]).map(id => `${row.name}: ${labels.get(id) ?? id}, uploaded ${moment(forms.find((form: any) => form.applicationId === row.id)?.documents?.[id]?.uploadedOn)}`));
      const drafts = ready.filter(row => forms.find((form: any) => form.applicationId === row.id)?.status !== "Submitted"), joined = ready.filter(row => items.get(row.id).joined);
      return {
        params: { applicationIds: ready.map(row => row.id), ...testMode(ctx) }, people, detail: { names: nameById(ready) }, title: `Approve onboarding for ${plural(ready.length, "person", "people")}`,
        fields: [
          everyone(people), { label: "Onboarding forms", value: `Submitted ${ready.length - drafts.length}${drafts.length ? `, still a draft ${drafts.length}` : ""}` },
          { label: "Documents approved with it", value: waiting.length ? `${plural(waiting.length, "document")} nobody has approved yet: ${tally(waiting)}\n${uploads.join("\n")}` : "None are waiting" },
          { label: "Becomes", value: [joined.length < ready.length ? `${ready.length - joined.length} become active interns` : "", joined.length ? `${joined.length} already joined, and their onboarding is completed` : ""].filter(Boolean).join(". ") },
          { label: "Emails", value: emailsRightAway(ready.length, "Onboarding approved") }, { label: "Also", value: "Notifications in their portal, for the approval and for each document. If automatic Slack invitations are on, anyone without one may get it from Slack." },
        ],
        note: [drafts.length ? `The onboarding form of ${names(drafts)} is ${DRAFT}. They joined without it.` : "", left.length ? `Left out: ${why}` : "", "An approval can't be undone here."].filter(Boolean).join(" "),
        phrase: `APPROVE ${ready.length}`,
      };
    },
    run: async (plan, ctx) => ({ ...await ctx.execute("onboarding.approveMany", plan.params, ctx.key), again: ctx.again === true }),
    // The handler looks at who is still waiting, so whoever the first try approved is "skipped" by the second.
    outcome: (result, plan) => result.again ? `Tried again: ${plural(result.approved, "person", "people")} approved now. ${result.skipped.length ? `${result.skipped.length} weren't waiting any more, most likely because the first try had approved them. ` : ""}The Offers page shows where each one stands.`
      : `Onboarding approved for ${plural(result.approved, "person", "people")}.${problems(skippedRows(result.skipped), plan.detail?.names)}`,
  },

  review_onboarding_document: {
    page: PAGE, title: "Approve or return an onboarding document", level: "approve", test: "people", repeat: "key",
    description: "Approves one uploaded onboarding document of one person, or asks for a new upload with a note they can read. They get a notification in their portal, no email. You can't see the document, so the decision is always the person's.",
    words: "id proof college letter upload request changes reject accept",
    methods: ["onboarding.reviewDocument"],
    params: { application_id: applicationId, document: text(60, "The document's name on the checklist. An unknown one is answered with the list."), decision: oneOf(["Approved", "Changes requested"], "What the person decided. Never choose it yourself."), note: prose(500, "What needs to change. Needed for Changes requested only.") },
    required: ["application_id", "document", "decision"],
    async plan(input, ctx) {
      const [row] = await applicationsFor(ctx, [input.application_id]), { form, checklist, documents } = await onboardingOf(ctx, row!.id), changes = input.decision === "Changes requested";
      if (changes && !input.note) throw invalid("Say what needs to change, in \"note\".");
      if (!changes && input.note) throw invalid("A note goes with \"Changes requested\" only.");
      const wanted = input.document.toLowerCase(), item = checklist.find(entry => entry.id === input.document || entry.label.toLowerCase() === wanted);
      if (!item) return refuse(checklist.length ? `There is no document called "${input.document}". The checklist has: ${checklist.map(entry => entry.label).join(", ")}.` : "The onboarding checklist has no documents.");
      if (form?.status === "Approved") refuse(`${row!.name}'s onboarding is already approved, so its documents can't be reviewed any more.`);
      const entry = documents[item.id];
      if (!entry) refuse(`${row!.name} hasn't uploaded "${item.label}" yet.`);
      if (entry.status === "Approved" && !changes) refuse(`"${item.label}" is already approved.`);
      const people = peopleOf([row!]);
      return {
        params: { applicationId: row!.id, docId: item.id, decision: input.decision, ...(changes ? { note: input.note } : {}) }, people, detail: { label: item.label }, title: `${changes ? "Ask for a new" : "Approve"} ${item.label} from ${row!.name}`,
        fields: [who(people), { label: "Document", value: item.label }, { label: "Uploaded", value: moment(entry.uploadedOn) }, { label: "Now", value: str(entry.status) || "Submitted" }, { label: "Becomes", value: input.decision }, ...(changes ? [{ label: "Note they can read", value: input.note }] : []), { label: "Emails", value: "None. They get a notification in their portal." }],
      };
    },
    outcome: (_result, plan) => `${plan.detail?.label}: ${plan.params.decision}.`,
  },

  remind_about_onboarding: {
    page: PAGE, title: "Remind one person about onboarding", level: "approve", test: "people", repeat: "key",
    description: "Emails one person who accepted an offer but hasn't submitted onboarding. The portal allows one such reminder in 24 hours. For everybody, or several people, use remind_everyone_about_onboarding.",
    words: "nudge chase pending form documents incomplete",
    methods: ["onboarding.remind", "onboarding.pending"], params: { application_id: applicationId }, required: ["application_id"],
    async plan(input, ctx) {
      const [row] = await applicationsFor(ctx, [input.application_id]), item = (await ctx.read("onboarding.pending")).items.find((entry: any) => entry.applicationId === row!.id);
      if (!item) return refuse(`${row!.name} has no onboarding left to submit.`);
      if (item.remindedRecently) refuse(`${row!.name} was already reminded in the last 24 hours.`);
      const people = peopleOf([row!]);
      return {
        params: { applicationId: row!.id }, people, title: `Remind ${row!.name} about onboarding`,
        fields: [who(people), { label: "Onboarding form", value: item.onboardingStatus }, { label: "Last reminder", value: item.lastReminderAt ? formatDeadline(item.lastReminderAt) : "None" }, { label: "Emails", value: emailsRightAway(1, "Onboarding reminder") }],
      };
    },
    outcome: result => result.queued ? "The reminder is on its way." : `No reminder was sent. ${result.reason ?? ""}`.trim(),
  },

  remind_everyone_about_onboarding: {
    page: PAGE, title: "Remind everybody about onboarding", level: "typed", test: "people", repeat: "key", group: true,
    description: "Emails everybody who accepted an offer but hasn't submitted onboarding, or only one batch, one schedule or the people named. Anyone reminded in the last 24 hours is left out.",
    words: "remind all bulk pending incomplete onboarding nudge",
    methods: ["onboarding.remindAll", "onboarding.pending"],
    params: { batch: text(120, "Only this batch."), schedule: oneOf(["full_time", "part_time"]), application_ids: applicationIds },
    async plan(input, ctx) {
      const where = { ...(input.batch ? { batch: input.batch } : {}), ...(input.schedule ? { schedule: input.schedule } : {}) };
      if (input.application_ids) await applicationsFor(ctx, input.application_ids);
      const pending = (await ctx.read("onboarding.pending", where)).items.filter((item: any) => !input.application_ids || input.application_ids.includes(item.applicationId)), due = pending.filter((item: any) => !item.remindedRecently).slice(0, MOST_REMINDERS);
      if (!due.length) refuse(pending.length ? `All ${pending.length} were already reminded in the last 24 hours.` : "Nobody there has onboarding left to submit.");
      const people = due.map((item: any) => ({ id: item.applicationId, name: item.name || "Unnamed applicant", email: item.email }));
      return {
        // Named one by one, so nobody who starts waiting after this card is emailed.
        params: { ...where, applicationIds: people.map((person: any) => person.id), ...testMode(ctx) }, people, title: `Remind ${plural(people.length, "person", "people")} about onboarding`,
        fields: [everyone(people), { label: "Only", value: [input.batch, input.schedule?.replace("_", "-"), input.application_ids ? "the people named" : ""].filter(Boolean).join(", ") || "No limit: every batch and schedule" }, { label: "Onboarding forms", value: tally(due.map((item: any) => item.onboardingStatus)) }, { label: "Emails", value: emailsRightAway(people.length, "Onboarding reminder") }],
        ...(pending.length > due.length ? { note: `${pending.length - due.length} more ${pending.length - due.length === 1 ? "is" : "are"} left out: reminded in the last 24 hours, or past the ${MOST_REMINDERS} one request can email.` } : {}),
        phrase: `REMIND ${people.length}`,
      };
    },
    outcome: result => `${plural(result.queued, "reminder")} on the way.${result.skipped ? ` ${result.skipped} left out: already reminded in the last 24 hours.` : ""}`,
  },
};
