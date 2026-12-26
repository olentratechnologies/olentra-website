import { formatDeadline } from "../../programs/offer-policy.mjs";
import { civilToday, displayDate } from "../../programs/schedule.mjs";
import { invalid } from "../param-check";
import type { ChangeRule } from "../write-rules";
import { applicationId, applicationIds, applicationsFor, bool, id, missing, names, oneOf, peopleOf, plural, prose, refuse, str, tally, testMode, text, who } from "./helpers";
import { ONBOARDING_CHANGES } from "./offers-onboarding";
import { QUIDLO_CHANGES } from "./offers-quidlo";
import { OFFER_SEND_CHANGES } from "./offers-send";
import { emailsRightAway } from "./offers-shared";

/**
 * Changes to interviews, offers, onboarding, certificates, Quidlo and success stories. Offers, onboarding
 * and Quidlo have files of their own. Handlers read end to end for the rest: interview.schedule, .cancel
 * and certificate.generate (modules/lifecycle/lifecycle.service.ts), story.review and .setPhoto (modules/stories/stories.service.ts).
 */
const STORY_STATE: Record<string, string> = { Pending: "Waiting for review", Approved: "On the careers page", Rejected: "Not approved" };

const OTHER_CHANGES: Record<string, ChangeRule> = {
  schedule_interview: {
    page: "Applications", title: "Schedule or move an interview", level: "approve", test: "people", repeat: "key",
    description: "Sets the interview of one Shortlisted applicant, or moves it, and emails them the time, the meeting link and a calendar invite. It doesn't create the meeting: ask the person for the link. When only the time changes, the link can be left out and stays the same.",
    words: "book call meeting reschedule time slot",
    methods: ["interview.schedule"],
    params: { application_id: applicationId, starts_at: { type: "instant", about: "Date and time of the interview. Times staff say are India time (+05:30)." }, meeting_url: { type: "url", about: "The meeting link the person gave you. Never make one up." } },
    required: ["application_id", "starts_at"],
    async plan(input, ctx) {
      const [row] = await applicationsFor(ctx, [input.application_id]), when = new Date(input.starts_at), people = peopleOf([row!]);
      if (row!.status !== "Shortlisted") refuse(`Only shortlisted applicants can have an interview, and ${row!.name} is at ${row!.status}.`);
      if (when <= ctx.now) refuse("The interview must be in the future.");
      const before = await ctx.collection("interviews").findOne({ applicationId: row!.id }), planned = before && before.status !== "Cancelled", link = input.meeting_url ?? (planned ? str(before.meetingUrl) : "");
      if (!link) throw invalid("Ask the person for the meeting link, and give it as \"meeting_url\".");
      if (planned && before.scheduledAt === when.toISOString() && before.meetingUrl === link) refuse("The interview is already set to that time and link.");
      return {
        params: { applicationId: row!.id, scheduledAt: when.toISOString(), meetingUrl: link }, people, detail: { when: formatDeadline(when.toISOString()), moved: Boolean(planned) },
        title: `${planned ? "Change" : "Schedule"} ${row!.name}'s interview`,
        fields: [
          who(people), { label: "Role", value: row!.program }, ...(before ? [{ label: "Now", value: `${formatDeadline(before.scheduledAt)}${planned ? "" : " (cancelled)"}` }] : []), { label: planned ? "Becomes" : "When", value: formatDeadline(when.toISOString()) },
          { label: "Meeting link", value: input.meeting_url ?? "The same link as now. It is on the person's page." },
          { label: "Emails", value: "1 interview email with the link and a calendar invite, right away, and a reminder about 24 hours before" }, { label: "Also", value: "A notification in their portal" },
        ],
        note: "The meeting itself isn't created or moved by this. Check it in your calendar or video app.",
      };
    },
    outcome: (_result, plan) => `The interview is ${plan.detail?.moved ? "now" : "set for"} ${plan.detail?.when}. The applicant is being emailed.`,
  },

  cancel_interview: {
    page: "Applications", title: "Cancel an interview", level: "approve", test: "people", repeat: "key",
    description: "Cancels one applicant's scheduled interview and emails them, with the reason if one is given. The application stays as it is, and a new time can be set later.",
    words: "call off meeting drop",
    methods: ["interview.cancel"], params: { application_id: applicationId, reason: prose(500, "In the person's words. The applicant reads it.") }, required: ["application_id"],
    async plan(input, ctx) {
      const [row] = await applicationsFor(ctx, [input.application_id]), people = peopleOf([row!]), interview = await ctx.collection("interviews").findOne({ applicationId: row!.id });
      if (!interview || interview.status === "Cancelled") refuse(`${row!.name} has no scheduled interview to cancel.`);
      return {
        params: { applicationId: row!.id, ...(input.reason ? { reason: input.reason } : {}) }, people, title: `Cancel ${row!.name}'s interview`,
        fields: [who(people), { label: "Interview", value: formatDeadline(interview.scheduledAt) }, { label: "Reason, sent to them", value: input.reason || "None given" }, { label: "Emails", value: "1 cancellation email, right away" }, { label: "Also", value: "A notification in their portal" }],
        note: "The meeting itself isn't cancelled by this. Check it in your calendar or video app.",
      };
    },
    outcome: () => "The interview was cancelled. The applicant is being emailed.",
  },

  issue_certificates: {
    page: "Certificates", title: "Issue internship certificates", level: "approve", test: "people", repeat: "key",
    description: "Issues the certificate of people whose internship is Completed and whose required work is all approved, and emails each of them. Anyone who already has one is left out. The portal has no way to take a certificate back.",
    words: "generate create completion certificate award",
    methods: ["certificate.generate"], params: { application_ids: applicationIds }, required: ["application_ids"],
    async plan(input, ctx) {
      const rows = await applicationsFor(ctx, input.application_ids), ids = rows.map(row => row.id);
      const interns = await ctx.collection("interns").find({ applicationId: { $in: ids } }, { projection: { applicationId: 1, status: 1, startOn: 1, endOn: 1 } }).toArray(), internOf = new Map<string, any>(interns.map((row: any) => [String(row.applicationId), row]));
      const early = rows.filter(row => internOf.get(row.id)?.status !== "Completed");
      if (early.length) refuse(`Only completed internships get a certificate. Not completed: ${early.map(row => `${row.name} (${internOf.get(row.id)?.status ?? "not an intern"})`).join(", ")}.`);
      const have = new Set((await ctx.collection("certificates").find({ applicationId: { $in: ids } }, { projection: { applicationId: 1 } }).toArray()).map((row: any) => row.applicationId)), due = rows.filter(row => !have.has(row.id)), held = rows.filter(row => have.has(row.id));
      if (!due.length) refuse(`${names(held)} already ${held.length === 1 ? "has a certificate" : "have certificates"}.`);
      const open = await ctx.collection("tasks").distinct("applicationId", { applicationId: { $in: due.map(row => row.id) }, required: true, status: { $ne: "Approved" } }), waiting = due.filter(row => open.includes(row.id));
      if (waiting.length) refuse(`Required work must be approved first. Still open for ${names(waiting)}.`);
      const people = peopleOf(due), period = (row: typeof due[number]) => { const intern = internOf.get(row.id); return `${displayDate(intern.startOn)} to ${displayDate(intern.endOn)}`; };
      return {
        params: { internIds: due.map(row => String(internOf.get(row.id)._id)), ...testMode(ctx) }, people, title: due.length === 1 ? `Issue ${due[0]!.name}'s certificate` : `Issue ${due.length} certificates`,
        fields: [
          who(people), { label: "Printed on them", value: due.map(row => `${row.name}, ${row.program}`).join("\n") }, ...(due.length === 1 ? [{ label: "Internship", value: period(due[0]!) }] : [{ label: "Roles", value: tally(due.map(row => row.program)) }]),
          { label: "Issue date", value: displayDate(civilToday(ctx.now)) }, { label: "Emails", value: emailsRightAway(due.length, "Certificate issued") }, { label: "Also", value: "A notification in their portal" },
        ],
        note: `Check the names: a certificate can't be taken back here.${ctx.scope === "test" ? " It is marked as a test and never verifies as real." : ""}${held.length ? ` ${names(held)} already ${held.length === 1 ? "has" : "have"} one and ${held.length === 1 ? "is" : "are"} left out.` : ""}`,
      };
    },
    outcome: (result: unknown[]) => `${plural(result.length, "certificate")} issued.`,
  },

  // Stories are on the public website, so taking one down asks too.
  review_success_story: {
    page: "Certificates", title: "Publish or turn down a success story", level: "approve", test: "people", repeat: "key",
    description: "Approves an intern's success story, which shows it on the public careers page, or turns it down, which also takes down one that is live. Nobody is emailed. The story ids are in the lookup \"success_stories\".",
    words: "testimonial quote careers page approve reject unpublish",
    methods: ["story.review", "story.list"], params: { story_id: id("From the lookup \"success_stories\"."), decision: oneOf(["Approved", "Rejected"], "What the person decided. Never choose it yourself.") }, required: ["story_id", "decision"],
    async plan(input, ctx) {
      const story = await ctx.collection("stories").findOne({ _id: input.story_id });
      if (!story) return missing("That story was not found. The intern may have withdrawn it.");
      const people = peopleOf(await applicationsFor(ctx, [String(story.applicationId)])), publish = input.decision === "Approved";
      if (publish && ctx.scope === "test") refuse("The careers page is public, so a test account's story isn't published from here.");
      if (story.status === input.decision) refuse(publish ? "That story is already approved." : "That story is already turned down.");
      return {
        params: { id: input.story_id, decision: input.decision }, people, title: `${publish ? "Publish" : "Turn down"} ${str(story.displayName)}'s story`,
        fields: [who(people), { label: "Shown as", value: `${str(story.displayName)}, ${str(story.program)}` }, { label: "Story", value: str(story.quote) }, { label: "Photo", value: story.photoId ? (publish ? "Yes, and it becomes public with the story" : "Yes") : "None" }, { label: "Now", value: STORY_STATE[story.status] ?? str(story.status) }, { label: "Becomes", value: STORY_STATE[input.decision]! }, { label: "Emails", value: "None" }],
        ...(publish ? { note: "The careers page is public. It shows the 12 stories approved most recently." } : {}),
      };
    },
    outcome: result => result.status === "Approved" ? "The story is on the careers page." : "The story isn't on the careers page.",
  },
  set_story_photo: {
    page: "Certificates", title: "Set the photo of a success story", level: "approve", test: "people", repeat: "key",
    description: "Puts a photo from the media library on an intern's success story, or takes it off. Only a photo of a person whose consent is recorded there can be used. A new photo is uploaded to the media library first, in Settings.",
    words: "picture image portrait testimonial careers", methods: ["story.setPhoto"], params: { story_id: id("From the lookup \"success_stories\"."), photo: text(200, "Whose photo it is, or words from its description in the media library."), remove: bool() }, required: ["story_id"],
    async plan(input, ctx) {
      const story = await ctx.collection("stories").findOne({ _id: input.story_id });
      if (!story) return missing("That story was not found. The intern may have withdrawn it.");
      if (Boolean(input.photo) === (input.remove === true)) throw invalid("Give either \"photo\" or \"remove\": true.");
      const people = peopleOf(await applicationsFor(ctx, [String(story.applicationId)])), live = story.status === "Approved", nameOf = (row: Record<string, any>) => `${str(row.consent?.subjectName)}: ${str(row.alt)}${str(row.caption) ? ` (${str(row.caption)})` : ""}`;
      const library: Record<string, any>[] = await ctx.collection("media").find({ kind: "person", deletedAt: { $exists: false } }).toArray(), usable = library.filter(row => str(row.consent?.subjectName)), before = library.find(row => row._id === story.photoId);
      let photo: Record<string, any> | null = null;
      if (input.remove) { if (!story.photoId) refuse("That story has no photo."); }
      else {
        const wanted = input.photo.toLowerCase(), exact = usable.filter(row => str(row.consent.subjectName).toLowerCase() === wanted || nameOf(row).toLowerCase() === wanted), found = exact.length ? exact : usable.filter(row => nameOf(row).toLowerCase().includes(wanted));
        if (!found.length) missing(`The media library has no photo of a person, with their consent recorded, that matches "${input.photo}".`);
        if (found.length > 1) refuse(`Say which photo: ${found.slice(0, 10).map(nameOf).join("; ")}.`);
        photo = found[0]!;
        if (photo._id === story.photoId) refuse("That photo is on the story already.");
      }
      return {
        params: { id: story._id, photoId: photo?._id ?? null }, people, title: `${photo ? "Set" : "Take off"} the photo of ${str(story.displayName)}'s story`,
        fields: [who(people), { label: "Story", value: `${str(story.displayName)}, ${STORY_STATE[story.status] ?? str(story.status)}` }, { label: "Now", value: before ? nameOf(before) : story.photoId ? "A photo" : "No photo" }, { label: "Becomes", value: photo ? nameOf(photo) : "No photo" }, ...(photo ? [{ label: "Consent", value: `From ${str(photo.consent.subjectName)}${str(photo.consent.method) ? `, ${str(photo.consent.method)}` : ""}` }] : []), { label: "Emails", value: "None" }],
        ...(live ? { note: photo ? "The story is on the careers page, so the photo becomes public right away." : "The story is on the careers page, so the change shows right away." } : {}),
      };
    },
    outcome: result => result.photoId ? "The photo is on the story." : "The story has no photo now.",
  },
};

export const OFFER_CHANGES: Record<string, ChangeRule> = { ...OTHER_CHANGES, ...OFFER_SEND_CHANGES, ...ONBOARDING_CHANGES, ...QUIDLO_CHANGES };
