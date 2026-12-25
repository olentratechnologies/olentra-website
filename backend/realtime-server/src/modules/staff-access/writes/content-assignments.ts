import { DELIVERABLE_TYPES } from "../../public-assignments/assignment-config.mjs";
import { extendedDueAt } from "../../public-assignments/assignment-defaults";
import { EXTEND_HOURS, PUBLIC_ASSIGNMENT_DECISIONS, PUBLIC_ASSIGNMENT_LIMITS, PublicAssignmentConfigError, applicantPhase, hoursLabel, normalizePublicAssignmentSetup, publicAssignmentStatus } from "../../public-assignments/public-assignment-config.mjs";
import { invalid } from "../param-check";
import type { CardField, ChangeRule, FieldSpec, PlanContext } from "../write-rules";
import { anyOf, audienceName, batchFor, beforeAfter, editText, emailText, int, rolesFor, same, schedule, skippedNote, textChanges, when, yes } from "./content-shared";
import { applicationIds, applicationsFor, bool, id, listOf, missing, names, oneOf, plural, prose, refuse, tally, testMode, text, who } from "./helpers";

/**
 * Public assignments. Handlers read end to end: modules/public-assignments/public-assignments.ts and
 * modules/ai-review/assignment-ai.service.ts. Several of them don't look at Test mode (extend, resend,
 * remind, review), so every plan names the people, whom the wall then checks.
 */
const PAGE = "Public assignments", HOUR = 3_600_000, MOST = 500;
const assignmentId = id("assignment_id from the assignment tools (it starts with PA-)."), copyId = id("assignment_copy_id of the person's assignment (it starts with PAS-)."), copyIds = listOf({ type: "id" }, 100, "assignment_copy_id of each one (they start with PAS-).");
const quoted = (title: unknown) => `"${String(title)}"`;

type Copy = { id: string; applicationId: string; name: string; email: string; title: string; phase: string; status: string; row: Record<string, any> };
/** People's own assignments, in the order asked. Each person must be on the chat's side, real or Test mode. */
async function copiesFor(ctx: PlanContext, ids: readonly string[]): Promise<Copy[]> {
  const rows: Record<string, any>[] = await ctx.collection("applicant_assignments").find({ _id: { $in: [...ids] } }).toArray();
  const found = ids.map(one => rows.find(row => row._id === one) ?? missing(`There is no assignment copy ${one}. Look it up and use the assignment_copy_id, not the assignment_id.`));
  const apps = await applicationsFor(ctx, [...new Set(found.map(row => String(row.applicationId)))]);
  return found.map(row => {
    const app = apps.find(item => item.id === row.applicationId)!;
    return { id: row._id, applicationId: app.id, name: app.name, email: app.email, title: String(row.title), phase: applicantPhase(row, app.status, ctx.now.getTime()), status: publicAssignmentStatus(row, ctx.now.getTime()), row };
  });
}
const people = (copies: readonly Copy[]) => [...new Map(copies.map(copy => [copy.applicationId, { id: copy.applicationId, name: copy.name, email: copy.email }])).values()];
const records = (copies: readonly Copy[]) => copies.map(copy => ({ kind: "handIn" as const, id: copy.id }));
const titles = (copies: readonly Copy[]) => [...new Set(copies.map(copy => copy.title))].join(", ");
const deadline = (row: Record<string, any>) => row.dueAt ? `Due ${when(row.dueAt)}` : `Start by ${when(row.startBy)}`;
const definition = async (ctx: PlanContext, assignment: string) => (await ctx.read("publicAssignment.get", { id: assignment })).assignment;
const timerText = (timer: { mode: string; hours: number; startWithinDays: number }) => timer.mode === "start" ? `${hoursLabel(timer.hours)} from when they press Start, within ${plural(timer.startWithinDays, "day")}` : `${hoursLabel(timer.hours)} from when it's sent`;

// ---- What an assignment asks ----

const setupParams: Record<string, FieldSpec> = {
  title: text(160), brief: prose(20_000, "The whole instructions, in Markdown."), role_ids: anyOf({ type: "id" }, PUBLIC_ASSIGNMENT_LIMITS.roles, "The roles it is for (role_id)."), send_automatically: bool("Email it to everyone who applies to these roles from now on."),
  time_limit_hours: int(1, 336), clock_starts: oneOf(["when_sent", "when_started"]), days_to_start: int(1, 30, "With when_started: how long they have to press Start."), accept_late: bool(), allow_changes: bool("Whether a hand-in can be changed before the deadline."),
  reminder: bool("Remind them before the deadline."), reminder_hours_before: int(1, 72), extra_reminders: bool("Also when unopened, halfway and in the last hour."), second_chance: bool("One automatic extension when the deadline is missed."), second_chance_hours: int(1, 168),
  sample_video: { type: "object", fields: { url: { type: "text", max: 500, about: "https link. Empty for none." }, caption: text(200) }, required: [] },
  hand_in: listOf({ type: "object", fields: { label: text(80), kind: oneOf(DELIVERABLE_TYPES.map(type => type.id)), required: bool(), hint: text(160) }, required: ["label", "kind"] }, 6, "What they hand in: the whole new list."),
  scored_on: listOf(text(80), 10, "The criteria, each scored 1 to 5: the whole new list."), checklist: anyOf(text(160), 12, "What they check themselves: the whole new list."),
};
/** The setup the portal would save: `old` with the parts that were sent. Items that keep their name keep their id. */
function setupOf(old: any, input: Record<string, any>, brief: string): any {
  const pick = (value: unknown, before: unknown) => value === undefined ? before : value, byLabel = (list: any[] | undefined, label: string) => list?.find(item => item.label === label)?.id;
  try {
    return normalizePublicAssignmentSetup({
      title: input.title || old?.title, brief, programIds: pick(input.role_ids, old?.programIds), autoSend: pick(input.send_automatically, old?.autoSend ?? false), acceptLate: pick(input.accept_late, old?.acceptLate), allowChanges: pick(input.allow_changes, old?.allowChanges),
      timer: { ...old?.timer, ...(input.clock_starts ? { mode: input.clock_starts === "when_started" ? "start" : "sent" } : {}), ...(input.time_limit_hours ? { hours: input.time_limit_hours } : {}), ...(input.days_to_start ? { startWithinDays: input.days_to_start } : {}) },
      reminder: { ...old?.reminder, ...(input.reminder === undefined ? {} : { enabled: input.reminder }), ...(input.reminder_hours_before ? { hoursBefore: input.reminder_hours_before } : {}), ...(input.extra_reminders === undefined ? {} : { ladder: input.extra_reminders }) },
      secondChance: { ...old?.secondChance, ...(input.second_chance === undefined ? {} : { enabled: input.second_chance }), ...(input.second_chance_hours ? { hours: input.second_chance_hours } : {}) },
      sampleVideo: input.sample_video ? { url: input.sample_video.url ?? old?.sampleVideo?.url ?? "", caption: input.sample_video.caption ?? old?.sampleVideo?.caption ?? "" } : old?.sampleVideo,
      deliverables: input.hand_in?.map((item: any) => ({ id: byLabel(old?.deliverables, item.label), label: item.label, type: item.kind, required: item.required !== false, hint: item.hint ?? "" })) ?? old?.deliverables,
      criteria: input.scored_on?.map((label: string) => ({ id: byLabel(old?.criteria, label), label })) ?? old?.criteria, checklist: pick(input.checklist, old?.checklist),
    });
  } catch (error) { if (error instanceof PublicAssignmentConfigError) throw invalid(error.message); throw error; }
}
/** Each part of a setup in words, in the order the card shows them. */
async function setupLines(ctx: PlanContext, setup: any): Promise<[string, unknown][]> {
  return [
    ["Title", setup.title], ["Roles", (await rolesFor(ctx, setup.programIds, ["published", "draft", "archived"])).join(", ") || "None"], ["Sent automatically to new applicants", setup.autoSend], ["Time limit", timerText(setup.timer)],
    ["Late hand-ins", setup.acceptLate ? "Accepted, marked late" : "Not accepted"], ["Hand-ins can be changed", setup.allowChanges], ["Reminders", [setup.reminder.enabled && `${plural(setup.reminder.hoursBefore, "hour")} before the deadline`, setup.reminder.ladder && "extra ones along the way"].filter(Boolean).join(", and ") || "None"],
    ["Second chance", setup.secondChance.enabled ? `${plural(setup.secondChance.hours, "more hour")} once, after a missed deadline` : "No"], ["Sample video", setup.sampleVideo ? [setup.sampleVideo.url, setup.sampleVideo.caption].filter(Boolean).join("\n") : "None"],
    ["Hand in", setup.deliverables.map((item: any) => `${item.label} (${DELIVERABLE_TYPES.find(type => type.id === item.type)?.label.toLowerCase()}, ${item.required ? "required" : "optional"})${item.hint ? `: ${item.hint}` : ""}`)], ["Scored on", setup.criteria.map((item: any) => item.label)], ["Checklist", setup.checklist],
  ];
}
async function checkSetup(ctx: PlanContext, setup: any, own?: string) {
  await rolesFor(ctx, setup.programIds);
  const clash = setup.autoSend && await ctx.collection("public_assignments").findOne({ _id: { $ne: own ?? "" }, archived: { $ne: true }, autoSend: true, programIds: { $in: setup.programIds } }, { projection: { title: 1 } });
  if (clash) refuse(`${quoted(clash.title)} already goes automatically to one of these roles. Turn that off first, or choose other roles.`);
}
const autoNote = (setup: any) => setup.autoSend ? "Everyone who applies to these roles from now on is emailed it. Nobody is emailed by this change." : "Nobody is emailed by this change.";

// ---- Sending and reminding ----

async function sending(ctx: PlanContext, input: Record<string, any>, ids: string[] | null, batch?: string) {
  const narrowed = { ...(batch ? { batch } : {}), ...(input.schedule ? { schedule: input.schedule } : {}) }, setup = await definition(ctx, input.assignment_id);
  if (setup.archived) refuse("This assignment is archived. Restore it before sending it.");
  const { items } = await ctx.read("publicAssignment.eligible", { assignmentId: setup.id, ...narrowed }) as { items: { applicationId: string; name: string; email: string; status: string }[] };
  const chosen = ids ? items.filter(row => ids.includes(row.applicationId)) : items, left = ids ? ids.length - chosen.length : 0;
  if (!chosen.length) refuse("Nobody there can be sent it: they have it already, applied to another role, or their application is closed.");
  if (chosen.length > MOST) refuse(`That is ${chosen.length} people, and at most ${MOST} can be sent it at once. Narrow it by batch or schedule.`);
  const to = chosen.map(row => ({ id: row.applicationId, name: row.name, email: row.email }));
  return {
    setup, people: to, params: { assignmentId: setup.id, applicationIds: to.map(person => person.id), ...narrowed, ...testMode(ctx) },
    fields: [who(to), { label: "Now at", value: tally(chosen.map(row => row.status)) }, { label: "Assignment", value: setup.title }, { label: "Time limit", value: timerText(setup.timer) }, ...await emailText(ctx, "public-assignment-sent", { assignmentTitle: setup.title }), { label: "Emails", value: `${plural(to.length, "email")}, right away, each with a personal link` }] as CardField[],
    ...(left ? { note: `${plural(left, "person", "people")} left out: they have it already, applied to another role, or their application is closed.` } : {}),
  };
}
const sent = (result: { sent: number; skipped: { reason: string }[] }) => `The assignment was sent to ${plural(result.sent, "person", "people")}.${skippedNote(result.skipped)}`;

const notNow = (ctx: PlanContext, copy: Copy) => copy.row.submission?.submittedAt ? "already handed in" : copy.phase === "not-started" ? "not started yet (resend the link instead)" : copy.phase !== "open" ? "deadline passed or application closed"
  : Date.parse(copy.row.lastManualReminderAt ?? "") > ctx.now.getTime() - HOUR ? "reminded in the last hour" : "";
async function reminding(ctx: PlanContext, copies: Copy[], narrowed: Record<string, string> = {}) {
  const go = copies.filter(copy => !notNow(ctx, copy)), left = copies.filter(copy => notNow(ctx, copy)), why = tally(left.map(copy => notNow(ctx, copy)));
  if (!go.length) refuse(`Nobody to remind${why ? `: ${why}` : ""}.`);
  if (go.length > MOST) refuse(`That is ${go.length} people, and at most ${MOST} can be reminded at once. Narrow it by batch or schedule.`);
  return {
    params: { ids: go.map(copy => copy.id), ...narrowed }, people: people(go), records: records(go),
    fields: [who(people(go)), { label: "Assignment", value: titles(go) }, ...await emailText(ctx, "public-assignment-reminder", new Set(go.map(copy => copy.title)).size === 1 ? { assignmentTitle: go[0]!.title } : {}), { label: "Emails", value: `${plural(go.length, "reminder")}, right away` }] as CardField[],
    ...(left.length ? { note: `Left out: ${why}.` } : {}),
  };
}
const reminded = (result: { reminded: number; skipped: { reason: string }[] }) => `${plural(result.reminded, "reminder")} queued.${skippedNote(result.skipped)}`;
/** Which hand-in was looked at. A newer one, before the approval, changes this line and so asks again. */
const handedIn = (copy: Copy) => copy.row.submission?.submittedAt ? `${when(copy.row.submission.submittedAt)}, version ${Number(copy.row.submission.version) || 1}${copy.row.submission.late ? ", late" : ""}` : "Nothing";
const reviewText = (review: any) => !review ? "Not reviewed" : [`${review.decision}, by ${review.reviewerName}`, review.max ? `${review.total} of ${review.max}` : "", review.notes].filter(Boolean).join("\n");

export const ASSIGNMENT_CHANGES: Record<string, ChangeRule> = {
  create_assignment: {
    page: PAGE, title: "Create a public assignment", level: "approve", test: "refuse", repeat: "key",
    description: "Creates a take-home assignment for applicants: instructions, roles, time limit, what to hand in and how it is scored. What you leave out takes the portal's defaults. Nobody is emailed now.",
    words: "test task challenge new homework", methods: ["publicAssignment.save", "publicAssignment.get", "publicAssignment.list"], params: setupParams, required: ["title", "brief"],
    async plan(input, ctx) {
      const setup = setupOf(null, input, input.brief);
      if ((await ctx.read("publicAssignment.list")).items.length >= PUBLIC_ASSIGNMENT_LIMITS.assignments) refuse(`There are already ${PUBLIC_ASSIGNMENT_LIMITS.assignments} assignments, which is the most.`);
      await checkSetup(ctx, setup);
      const lines = await setupLines(ctx, setup);
      return { params: setup, title: `Create the assignment ${quoted(setup.title)}`, fields: [...lines.slice(1).map(([label, value]) => ({ label, value: Array.isArray(value) ? value.map(item => `• ${item}`).join("\n") || "None" : typeof value === "boolean" ? yes(value) : String(value) })), { label: "Instructions", value: setup.brief }], note: autoNote(setup) };
    },
    outcome: (row: { title: string; id: string }) => `The assignment ${quoted(row.title)} was created (${row.id}).`,
  },

  edit_assignment: {
    page: PAGE, title: "Change a public assignment", level: "approve", test: "refuse", repeat: "key",
    description: "Changes an assignment's instructions, roles, time limit, reminders, hand-ins, scoring or automatic sending. Only the parts you send change. People who already have it keep the version they were sent.",
    words: "test task challenge update brief deadline autosend", methods: ["publicAssignment.save", "publicAssignment.get"], params: { assignment_id: assignmentId, ...setupParams, brief_changes: { ...textChanges, about: "Small edits to the instructions, like text changes elsewhere: find must appear exactly once." } }, required: ["assignment_id"],
    async plan(input, ctx) {
      const old = await definition(ctx, input.assignment_id), brief = editText("Instructions", old.brief, { whole: input.brief || undefined, changes: input.brief_changes }), next = setupOf(old, input, brief.text);
      if (old.archived) refuse("This assignment is archived. Restore it first.");
      await checkSetup(ctx, next, old.id);
      const before = await setupLines(ctx, old), after = await setupLines(ctx, next), fields = [...after.flatMap(([label, value], index) => same(before[index]![1], value) ? [] : beforeAfter(label, before[index]![1], value)), ...brief.fields];
      if (!fields.length) refuse("The assignment is set up like that already.");
      return { params: { id: old.id, expectedVersion: old.version, ...next }, title: `Change the assignment ${quoted(old.title)}`, fields, note: `People who already have it keep the version they were sent. ${autoNote(next)}` };
    },
    outcome: (row: { title: string }) => `The assignment ${quoted(row.title)} was changed.`,
  },

  archive_assignment: {
    page: PAGE, title: "Archive a public assignment", level: "approve", test: "refuse", repeat: "key",
    description: "Archives an assignment, which stops it being sent, automatically too. Links already emailed keep working and hand-ins stay.", words: "retire remove stop", methods: ["publicAssignment.archive", "publicAssignment.get"], params: { assignment_id: assignmentId }, required: ["assignment_id"],
    async plan(input, ctx) {
      const row = await definition(ctx, input.assignment_id);
      if (row.archived) refuse("This assignment is archived already.");
      return { params: { id: row.id, archived: true }, title: `Archive the assignment ${quoted(row.title)}`, fields: [{ label: "Now", value: row.autoSend ? "Goes automatically to new applicants" : "Sent by hand" }, { label: "Becomes", value: "Archived: it can't be sent. Links already emailed keep working." }, { label: "Emails", value: "None" }] };
    },
    outcome: (row: { title: string }) => `The assignment ${quoted(row.title)} is archived.`,
  },

  restore_assignment: {
    page: PAGE, title: "Restore an archived assignment", level: "approve", test: "refuse", repeat: "key",
    description: "Brings an archived assignment back, so it can be sent again. Automatic sending stays off until edit_assignment turns it on.", words: "unarchive bring back", methods: ["publicAssignment.archive", "publicAssignment.get"], params: { assignment_id: assignmentId }, required: ["assignment_id"],
    async plan(input, ctx) {
      const row = await definition(ctx, input.assignment_id);
      if (!row.archived) refuse("This assignment isn't archived.");
      return { params: { id: row.id, archived: false }, title: `Restore the assignment ${quoted(row.title)}`, fields: [{ label: "Now", value: "Archived" }, { label: "Becomes", value: "Ready to send by hand. Automatic sending is off." }, { label: "Emails", value: "None" }] };
    },
    outcome: (row: { title: string }) => `The assignment ${quoted(row.title)} is back. It isn't sent automatically.`,
  },

  send_assignment_to_people: {
    page: PAGE, title: "Send an assignment to named people", level: "approve", test: "people", repeat: "key",
    description: "Emails an assignment to the applicants you name, each with a personal link, and starts its time limit. Anyone who has it already is left out. For a whole batch or role use send_assignment_to_group.", words: "email test task challenge applicants", methods: ["publicAssignment.send", "publicAssignment.eligible", "publicAssignment.get"],
    params: { assignment_id: assignmentId, application_ids: applicationIds }, required: ["assignment_id", "application_ids"],
    async plan(input, ctx) {
      await applicationsFor(ctx, input.application_ids);
      const { setup, ...plan } = await sending(ctx, input, input.application_ids);
      return { ...plan, title: `Send ${quoted(setup.title)} to ${plan.people.length === 1 ? plan.people[0]!.name : `${plan.people.length} people`}` };
    },
    outcome: sent,
  },

  send_assignment_to_group: {
    page: PAGE, title: "Send an assignment to everyone waiting for it", level: "typed", test: "people", repeat: "key", group: true,
    description: "Emails an assignment to every open applicant of its roles who doesn't have it yet, in all batches or one batch or schedule, up to 500 people. Each gets a personal link and the time limit starts.", words: "email test task all batch everyone bulk", methods: ["publicAssignment.send", "publicAssignment.eligible", "publicAssignment.get"],
    params: { assignment_id: assignmentId, batch: text(120), schedule: schedule() }, required: ["assignment_id"],
    async plan(input, ctx) {
      const batch = input.batch ? await batchFor(ctx, input.batch) : undefined, { setup, ...plan } = await sending(ctx, input, null, batch);
      return { ...plan, phrase: batch ?? setup.title, title: `Send ${quoted(setup.title)} to ${plural(plan.people.length, "person", "people")}`, fields: [{ label: "Group", value: audienceName({ batch, schedule: input.schedule }, "Every open applicant of its roles") }, ...plan.fields] };
    },
    outcome: sent,
  },

  remind_people_about_assignment: {
    page: PAGE, title: "Remind named people about their assignment", level: "approve", test: "people", repeat: "key",
    description: "Emails a reminder to people whose assignment is open and not handed in. Anyone reminded in the last hour is left out. For a whole batch use remind_everyone_about_assignment.", words: "nudge chase hand in deadline", methods: ["publicAssignment.remind"], params: { assignment_copy_ids: copyIds }, required: ["assignment_copy_ids"],
    async plan(input, ctx) {
      const plan = await reminding(ctx, await copiesFor(ctx, input.assignment_copy_ids));
      return { ...plan, title: plan.people.length === 1 ? `Remind ${plan.people[0]!.name} about their assignment` : `Remind ${plan.people.length} people about their assignment` };
    },
    outcome: reminded,
  },

  remind_everyone_about_assignment: {
    page: PAGE, title: "Remind everyone who hasn't handed in", level: "typed", test: "people", repeat: "key", group: true,
    description: "Emails a reminder to everyone whose copy of an assignment is open and not handed in, in all batches or one batch or schedule. Anyone reminded in the last hour is left out.", words: "nudge chase all batch hand in deadline", methods: ["publicAssignment.remind", "publicAssignment.get", "publicAssignment.submissions"],
    params: { assignment_id: assignmentId, batch: text(120), schedule: schedule() }, required: ["assignment_id"],
    async plan(input, ctx) {
      const batch = input.batch ? await batchFor(ctx, input.batch) : undefined, narrowed = { ...(batch ? { batch } : {}), ...(input.schedule ? { schedule: input.schedule } : {}) }, setup = await definition(ctx, input.assignment_id);
      // Only the ones still to hand in: naming everyone who has would only fill the note.
      const rows = (await ctx.read("publicAssignment.submissions", { assignmentId: setup.id, ...narrowed })).items.filter((row: any) => ["Not opened", "Opened", "Started"].includes(row.status));
      const plan = await reminding(ctx, rows.length ? await copiesFor(ctx, rows.map((row: any) => row.id)) : [], narrowed);
      return { ...plan, phrase: batch ?? setup.title, title: `Remind ${plural(plan.people.length, "person", "people")} about ${quoted(setup.title)}`, fields: [{ label: "Group", value: audienceName({ batch, schedule: input.schedule }, "Everyone who has it") }, ...plan.fields] };
    },
    outcome: reminded,
  },

  extend_assignment: {
    page: PAGE, title: "Give someone more time on an assignment", level: "approve", test: "people", repeat: "key",
    description: "Moves one person's assignment deadline by 12, 24 or 48 hours. If it has passed, the time counts from the approval. They are emailed only when send_email is true, so ask.", words: "extension deadline later longer", methods: ["publicAssignment.extend"],
    params: { assignment_copy_id: copyId, hours: int(12, 48, "12, 24 or 48."), send_email: bool("Email them the new deadline.") }, required: ["assignment_copy_id", "hours", "send_email"],
    async plan(input, ctx) {
      if (!EXTEND_HOURS.includes(input.hours)) throw invalid("\"hours\" must be 12, 24 or 48.");
      const [copy] = await copiesFor(ctx, [input.assignment_copy_id]), { row, name, title } = copy!, before = String(row.dueAt || row.startBy), past = Date.parse(before) <= ctx.now.getTime();
      if (row.review?.decision) refuse("This assignment has been reviewed. Reopen it with reopen_assignment_review first.");
      if (copy!.phase === "closed") refuse(`${name}'s application is closed, so more time would change nothing.`);
      const next = past ? `${input.hours} hours from the moment you approve` : when(extendedDueAt(before, input.hours, ctx.now.getTime()));
      return {
        params: { id: copy!.id, hours: input.hours, notify: input.send_email }, people: people([copy!]), records: records([copy!]), title: `Give ${name} ${input.hours} more hours`,
        fields: [who(people([copy!])), { label: "Assignment", value: title }, { label: "Now", value: `${deadline(row)}${past ? " (passed)" : ""}` }, { label: "Becomes", value: `${row.dueAt ? "Due" : "Start by"} ${next}` }, ...(input.send_email ? await emailText(ctx, "public-assignment-extended", { assignmentTitle: title }) : []), { label: "Emails", value: input.send_email ? "1 email with the new deadline" : "None now. They only see it if they open their link." }],
        ...(row.reminderSentAt || row.submission?.late ? { note: [row.reminderSentAt ? "If reminders are on, they can get the automatic reminder again before the new deadline." : "", row.submission?.late ? "Their hand-in is no longer marked late if it was in before the new deadline." : ""].filter(Boolean).join(" ") } : {}),
      };
    },
    outcome: (row: { dueAt: string | null; startBy: string | null }) => `Done. ${deadline(row)}.`,
  },

  resend_assignment: {
    page: PAGE, title: "Send someone their assignment link again", level: "approve", test: "people", repeat: "key",
    description: "Emails one person their assignment again with a fresh link. The deadline doesn't change and earlier links keep working.", words: "lost email link again", methods: ["publicAssignment.resend"], params: { assignment_copy_id: copyId }, required: ["assignment_copy_id"],
    async plan(input, ctx) {
      const [copy] = await copiesFor(ctx, [input.assignment_copy_id]), { name, title, phase, row } = copy!;
      if (phase === "closed") refuse(`${name}'s application is closed.`);
      if (phase === "reviewed") refuse("This assignment has been reviewed.");
      if (phase === "ended" || phase === "start-expired") refuse("The deadline has passed. Give more time with extend_assignment first.");
      return { params: { id: copy!.id }, people: people([copy!]), records: records([copy!]), title: `Send ${name} their assignment again`, fields: [who(people([copy!])), { label: "Assignment", value: title }, { label: "Deadline", value: `${deadline(row)}. It doesn't change.` }, ...await emailText(ctx, "public-assignment-sent", { assignmentTitle: title }), { label: "Emails", value: "1 email, right away, with a new personal link" }] };
    },
    outcome: (row: { name: string }) => `The assignment was queued to go to ${row.name} again.`,
  },

  review_assignment: {
    page: PAGE, title: "Record a review of a hand-in", level: "approve", test: "people", repeat: "key",
    description: "Records the person's own review of one hand-in: a score from 1 to 5 for every criterion, notes, and Qualified, Not qualified or On hold. Never choose the scores or the decision; ask. The applicant isn't told. It replaces an earlier review.",
    words: "score grade decide qualify evaluate", methods: ["publicAssignment.review"],
    params: { assignment_copy_id: copyId, scores: { type: "map", of: int(1, 5), max: 10, about: "Criterion id to score, as the person gave them. Every criterion is needed." }, decision: oneOf(PUBLIC_ASSIGNMENT_DECISIONS), notes: prose(5000) }, required: ["assignment_copy_id", "scores", "decision"],
    async plan(input, ctx) {
      const [copy] = await copiesFor(ctx, [input.assignment_copy_id]), { row, name, title, status } = copy!, criteria: { id: string; label: string }[] = row.criteria ?? [];
      if (!row.submission?.submittedAt && input.decision !== "Not qualified") refuse("Nothing was handed in, so only \"Not qualified\" can be recorded.");
      if (criteria.length !== Object.keys(input.scores).length || criteria.some(item => !Object.hasOwn(input.scores, item.id))) throw invalid(`Every criterion needs the person's score, and nothing else: ${criteria.map(item => `${item.id} (${item.label})`).join(", ")}.`);
      return {
        params: { id: copy!.id, scores: input.scores, decision: input.decision, notes: input.notes ?? "" }, people: people([copy!]), records: records([copy!]), title: `${input.decision}: ${name}'s assignment`,
        fields: [who(people([copy!])), { label: "Assignment", value: `${title} (${status.toLowerCase()})` }, { label: "Handed in", value: handedIn(copy!) }, ...(row.review ? [{ label: "Review now", value: reviewText(row.review) }] : []), { label: "Decision", value: input.decision }, { label: "Scores", value: criteria.map(item => `${item.label}: ${input.scores[item.id]} of 5`).join("\n") }, ...(input.notes ? [{ label: "Notes", value: input.notes }] : []), { label: "Emails", value: "None. The applicant isn't told." }],
        note: `${row.review ? "The earlier review is replaced. " : ""}Their application stays where it is, and their link becomes read-only.`,
      };
    },
    outcome: (row: { name: string; review: { decision: string; total: number; max: number } }) => `${row.name}'s assignment is recorded as ${row.review.decision}, ${row.review.total} of ${row.review.max}.`,
  },

  reopen_assignment_review: {
    page: PAGE, title: "Remove a hand-in's review", level: "approve", test: "people", repeat: "key",
    description: "Removes the review of a hand-in, so it can be reviewed again or given more time. The scores, notes and decision are deleted. The applicant isn't told.", words: "undo reopen decision", methods: ["publicAssignment.reopen"], params: { assignment_copy_id: copyId }, required: ["assignment_copy_id"],
    async plan(input, ctx) {
      const [copy] = await copiesFor(ctx, [input.assignment_copy_id]);
      if (!copy!.row.review) refuse("This assignment hasn't been reviewed.");
      return { params: { id: copy!.id }, people: people([copy!]), records: records([copy!]), title: `Reopen ${copy!.name}'s assignment`, fields: [who(people([copy!])), { label: "Assignment", value: copy!.title }, { label: "Review now", value: reviewText(copy!.row.review) }, { label: "Becomes", value: "Not reviewed" }, { label: "Emails", value: "None" }], note: "The review is deleted and can't be brought back." };
    },
    outcome: (row: { name: string }) => `${row.name}'s assignment is open for review again.`,
  },

  qualify_assignments: {
    page: PAGE, title: "Mark hand-ins as Qualified", level: "approve", test: "people", repeat: "key",
    description: "Marks the hand-ins the person chose as Qualified, without scores. Ones already reviewed or not handed in are left out. Nobody is told and no application status changes.", words: "bulk qualify pass approve many", methods: ["publicAssignment.qualifyMany"], params: { assignment_copy_ids: copyIds }, required: ["assignment_copy_ids"],
    async plan(input, ctx) {
      const all = await copiesFor(ctx, input.assignment_copy_ids), go = all.filter(copy => copy.row.submission?.submittedAt && !copy.row.review);
      if (!go.length) refuse("None of them can be marked: they are reviewed already, or nothing was handed in.");
      return { params: { ids: go.map(copy => copy.id), ...testMode(ctx) }, people: people(go), records: records(go), title: go.length === 1 ? `Mark ${go[0]!.name}'s hand-in as Qualified` : `Mark ${go.length} hand-ins as Qualified`, fields: [who(people(go)), { label: "Assignment", value: titles(go) }, { label: "Handed in", value: go.map(copy => `${copy.name}: ${handedIn(copy)}`).join("\n") }, { label: "Now", value: tally(go.map(copy => copy.status)) }, { label: "Becomes", value: "Reviewed: Qualified, without scores" }, { label: "Emails", value: "None" }], ...(all.length > go.length ? { note: `Left out, because they are reviewed or not handed in: ${names(all.filter(copy => !go.includes(copy)))}.` } : {}) };
    },
    outcome: (result: { qualified: string[]; skipped: { reason: string }[] }) => `${plural(result.qualified.length, "hand-in")} marked as Qualified.${skippedNote(result.skipped)}`,
  },

  rescore_assignments_with_ai: {
    page: PAGE, title: "Have the AI score hand-ins again", level: "approve", test: "people", repeat: "key",
    description: "Sends the hand-ins you name to the AI for a new score. Their current AI score is cleared until it is done. A person's review stays, and applicants aren't told.", words: "ai review rerun retry failed score", methods: ["publicAssignment.aiRerun"], params: { assignment_copy_ids: copyIds }, required: ["assignment_copy_ids"],
    async plan(input, ctx) {
      const all = await copiesFor(ctx, input.assignment_copy_ids), go = all.filter(copy => copy.row.submission?.submittedAt);
      if (!go.length) refuse("Nothing was handed in, so there is nothing to score.");
      return { params: { ids: go.map(copy => copy.id) }, people: people(go), records: records(go), title: `Score ${plural(go.length, "hand-in")} again with AI`, fields: [who(people(go)), { label: "Assignment", value: titles(go) }, { label: "AI score now", value: go.map(copy => `${copy.name}: ${typeof copy.row.aiScore === "number" ? copy.row.aiScore : "none"}`).join("\n") }, { label: "Becomes", value: "Waiting for a new AI score" }, { label: "Goes outside", value: "The hand-ins are read by the portal's AI service" }], ...(all.length > go.length ? { note: `Left out, because nothing was handed in: ${names(all.filter(copy => !go.includes(copy)))}.` } : {}) };
    },
    outcome: (result: { queued: number }) => `${plural(result.queued, "hand-in")} waiting for a new AI score.`,
  },

  // The handler's queue isn't keyed to a request: a second run only takes what the first one left.
  score_all_assignments_with_ai: {
    page: PAGE, title: "Have the AI score every unscored hand-in", level: "approve", test: "scoped", repeat: "never",
    description: "Sends every hand-in that was never scored by the AI for scoring. Admins only. Applicants aren't told.", words: "ai review backfill all", methods: ["publicAssignment.aiBackfill"], params: {},
    async plan(_input, ctx) {
      const count = await ctx.collection("applicant_assignments").countDocuments({ "submission.submittedAt": { $exists: true }, aiReviewStatus: { $exists: false }, test: ctx.scope === "test" ? true : { $ne: true } });
      if (!count) refuse("Every hand-in has been sent to the AI already.");
      return { params: testMode(ctx), title: `Score ${plural(Math.min(count, 5000), "hand-in")} with AI`, fields: [{ label: "Hand-ins", value: `${count} never scored${count > 5000 ? "; 5,000 go at a time" : ""}` }, { label: "Goes outside", value: "The hand-ins are read by the portal's AI service" }, { label: "Emails", value: "None" }] };
    },
    outcome: (result: { queued: number }) => `${plural(result.queued, "hand-in")} waiting for an AI score.`,
  },
};
