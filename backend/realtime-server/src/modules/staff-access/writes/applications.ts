import { invalid } from "../param-check";
import type { ChangeRule } from "../write-rules";
import { applicationId, applicationIds, applicationsFor, bool, everyone, id, listOf, missing, names, oneOf, peopleOf, plural, prose, refuse, str, tally, testMode, text, who } from "./helpers";

/**
 * Changes to applications. File notes are relative to src/.
 *
 * Handlers read end to end: application.bulkUpdate and application.update (app/command-dispatcher.ts),
 * application.rejectMany (modules/applications/rejections.ts), application.assign, .bookmark,
 * .correctEmail (app/command-dispatcher.ts), .aiReviewRerun, .aiReviewBackfill
 * (modules/ai-review/ai-review.service.ts), .moveBatch and program.undoBatchMove
 * (modules/communications/communications.service.ts), review.save (modules/reviews), view.* (modules/views).
 */
const PAGE = "Applications";
const EARLY = ["Applied", "Under Review"], IN_REVIEW = [...EARLY, "Shortlisted"];
const schedule = oneOf(["full_time", "part_time"]);
const FAILED_SHOWN = 5;
type RowResult = { id: string; ok: boolean; error?: string };

/** What a bulk change did, with the first few refusals by name. */
function bulkOutcome(results: RowResult[], people: Record<string, string>, done: string) {
  const ok = results.filter(row => row.ok).length, failed = results.filter(row => !row.ok);
  const problems = failed.slice(0, FAILED_SHOWN).map(row => `${people[row.id] ?? row.id}: ${row.error}`).join(" ");
  return `${plural(ok, "application")} ${done}.${failed.length ? ` ${failed.length} not changed. ${problems}${failed.length > FAILED_SHOWN ? " …" : ""}` : ""}`;
}
const byId = (rows: { id: string; name: string }[]) => Object.fromEntries(rows.map(row => [row.id, row.name]));

export const APPLICATION_CHANGES: Record<string, ChangeRule> = {
  change_application_status: {
    page: PAGE, title: "Change application status", level: "approve", test: "people", repeat: "key",
    description: "Moves applications to Applied, Under Review, Shortlisted or Selected. Shortlisted and Selected email the applicant; every move shows in their portal. To reject people use reject_applications.",
    words: "shortlist select accept move review back status stage",
    methods: ["application.bulkUpdate", "application.update"],
    params: { application_ids: applicationIds, status: oneOf(["Applied", "Under Review", "Shortlisted", "Selected"]) },
    required: ["application_ids", "status"],
    async plan(input, ctx) {
      const all = await applicationsFor(ctx, input.application_ids), status = input.status as string;
      const joined = all.filter(row => row.status === "Joined");
      if (joined.length) refuse(`${names(joined)} already joined the internship, so the application status can't be changed.`);
      const rows = all.filter(row => row.status !== status);
      if (!rows.length) refuse(all.length === 1 ? `${all[0]!.name} is already at ${status}.` : `They are all at ${status} already.`);
      const people = peopleOf(rows), email = status === "Shortlisted" || status === "Selected";
      // Selecting walks through review and shortlisting, as the dashboard's button does (apps/web/src/lib/intern/bulk.mjs).
      const path = status === "Selected" && rows.every(row => IN_REVIEW.includes(row.status)) ? { path: ["Under Review", "Shortlisted", "Selected"] } : {};
      return {
        params: { status, ...path, items: rows.map(row => ({ id: row.id, expectedVersion: row.version })), ...testMode(ctx) },
        people, detail: { names: byId(rows) },
        title: rows.length === 1 ? `Move ${rows[0]!.name} to ${status}` : `Move ${rows.length} applications to ${status}`,
        fields: [
          everyone(people),
          { label: "Now", value: rows.length === 1 ? `${rows[0]!.status} · ${rows[0]!.program}` : tally(rows.map(row => row.status)) },
          { label: "Becomes", value: status },
          { label: "Emails", value: email ? `${plural(rows.length, `"${status}" email`)} to ${rows.length === 1 ? "the applicant" : "the applicants"}, right away` : "None. They see the new status in their portal." },
        ],
        ...(all.length > rows.length ? { note: `${all.length - rows.length} of the ${all.length} are already at ${status} and are left as they are.` } : {}),
      };
    },
    outcome: (results: RowResult[], plan) => bulkOutcome(results, plan.detail?.names ?? {}, `moved to ${plan.params.status}`),
  },

  reject_applications: {
    page: PAGE, title: "Reject applications", level: "approve", test: "people", repeat: "key",
    description: "Rejects applications (admins only) and, unless send_email is false, emails each person the rejection. Someone already rejected who never got the email is sent it. A rejected person can be moved back with change_application_status, but an email can't be taken back.",
    words: "decline turn down unsuccessful not selected",
    methods: ["application.rejectMany", "application.bulkUpdate"],
    params: { application_ids: applicationIds, send_email: bool("Email them. Default true.") },
    required: ["application_ids"],
    async plan(input, ctx) {
      const rows = await applicationsFor(ctx, input.application_ids), people = peopleOf(rows), wanted = input.send_email !== false;
      const closed = rows.filter(row => ["Joined", "Declined", "Withdrawn"].includes(row.status));
      if (closed.length) refuse(`${names(closed)} can't be rejected: ${tally(closed.map(row => row.status))}.`);
      // rejectMany takes Applied, Under Review and already rejected people. Later stages go through the normal
      // status change, whose rejection email follows the Settings switch.
      const early = rows.filter(row => [...EARLY, "Rejected"].includes(row.status)), late = rows.filter(row => !early.includes(row));
      const again = early.filter(row => row.status === "Rejected");
      if (again.length && !wanted) refuse(`${names(again)} ${again.length === 1 ? "is" : "are"} already rejected.`);
      const switchedOn = late.length > 0 && (await ctx.collection("settings").findOne({ _id: "program" }, { projection: { rejectionEmails: 1 } }))?.rejectionEmails === true;
      if (late.length && wanted !== switchedOn) {
        refuse(switchedOn
          ? `${names(late)} ${late.length === 1 ? "is" : "are"} past review, and Settings → Rejection emails is on, so they would be emailed. Leave them out, or reject them with the email.`
          : `${names(late)} ${late.length === 1 ? "is" : "are"} past review, and Settings → Rejection emails is off, so they would get no email. Leave them out, or set send_email to false for them.`);
      }
      return {
        params: { applicationIds: early.map(row => row.id), sendEmail: wanted, ...testMode(ctx) }, people,
        detail: { names: byId(rows), late: late.map(row => ({ id: row.id, expectedVersion: row.version })), ...testMode(ctx) },
        title: rows.length === 1 ? `Reject ${rows[0]!.name}` : `Reject ${rows.length} applications`,
        fields: [
          everyone(people),
          { label: "Now", value: rows.length === 1 ? `${rows[0]!.status} · ${rows[0]!.program}` : tally(rows.map(row => row.status)) },
          { label: "Becomes", value: "Rejected" },
          { label: "Emails", value: wanted ? `${plural(rows.length, "rejection email")}, right away` : "None. They see the new status in their portal." },
        ],
        ...(again.length ? { note: `${names(again)} ${again.length === 1 ? "is" : "are"} already rejected and only get${again.length === 1 ? "s" : ""} the email, if it never reached them.` } : {}),
      };
    },
    async run(plan, ctx) {
      const { late = [], names: _names, ...mode } = plan.detail ?? {};
      const early = plan.params.applicationIds.length ? await ctx.execute("application.rejectMany", plan.params, ctx.key) : null;
      const later = late.length ? await ctx.execute("application.bulkUpdate", { status: "Rejected", items: late, ...mode }, `${ctx.key}-late`) : [];
      return { early, later, again: ctx.again === true };
    },
    outcome({ early, later, again }, plan) {
      const people = plan.detail?.names ?? {}, skipped = [...(early?.skipped ?? []).map((row: any) => ({ id: row.applicationId, error: row.reason })), ...later.filter((row: RowResult) => !row.ok)];
      const lateOk = later.filter((row: RowResult) => row.ok).length, rejected = (early?.rejected ?? 0) + lateOk, emailed = (early?.emailed ?? 0) + (plan.params.sendEmail ? lateOk : 0);
      if (again) return `Tried again: ${plural(rejected, "application")} rejected and ${plural(emailed, "email")} queued now. ${skipped.length ? `${skipped.length} had nothing left to do, most likely because the first try had done them. ` : ""}Each application shows its status and emails.`;
      return `${plural(rejected, "application")} rejected, ${plural(emailed, "email")} queued.${skipped.length ? ` ${skipped.length} skipped. ${skipped.slice(0, FAILED_SHOWN).map(row => `${people[row.id] ?? row.id}: ${row.error}`).join(" ")}` : ""}`;
    },
  },

  // Notes can only be added, never edited or removed, so this can't be undone.
  add_application_note: {
    page: PAGE, title: "Add a note to an application", level: "approve", test: "people", repeat: "key",
    description: "Adds an internal note to one application. Only staff see it. Notes can't be edited or removed afterwards.",
    words: "comment remark internal write down",
    methods: ["application.update"], params: { application_id: applicationId, note: prose(3000) }, required: ["application_id", "note"],
    async plan(input, ctx) {
      const [row] = await applicationsFor(ctx, [input.application_id]), notes = Array.isArray(row!.row.notes) ? row!.row.notes : [];
      if (notes.length >= 200) refuse("This application already has 200 notes, which is the most it can hold.");
      return {
        params: { id: row!.id, patch: { notes: [...notes, { text: input.note }] }, expectedVersion: row!.version }, people: peopleOf([row!]),
        title: `Add a note on ${row!.name}`, fields: [who(peopleOf([row!])), { label: "Note", value: input.note }, { label: "Who sees it", value: "Staff only" }],
        note: "A note can't be edited or removed afterwards.",
      };
    },
    outcome: () => "The note was added.",
  },

  // Staff accounts have no ids in lookups, so the reviewer is named and matched here. The new reviewer is told on their screen, so it asks first.
  assign_reviewer: {
    page: PAGE, title: "Assign a reviewer", level: "approve", test: "people", repeat: "key",
    description: "Assigns applications to a staff member to review, or clears it with unassign. It replaces any reviewer already assigned. The new reviewer is alerted in their dashboard. Applicants are not told.",
    words: "give hand over owner reviewer unassign",
    methods: ["application.assign", "staff.reviewers"],
    params: { application_ids: applicationIds, reviewer: text(120, "The staff member's name, or \"me\"."), unassign: bool("Clear the reviewer instead.") }, required: ["application_ids"],
    async plan(input, ctx) {
      if (Boolean(input.reviewer) === (input.unassign === true)) throw invalid("Give either a \"reviewer\" or \"unassign\": true.");
      const rows = await applicationsFor(ctx, input.application_ids), people = peopleOf(rows);
      let assignee: { id: string; name: string } | null = null;
      if (input.reviewer) {
        const reviewers: { id: string; name: string }[] = await ctx.read("staff.reviewers"), wanted = input.reviewer.toLowerCase();
        const mine = wanted === "me" ? reviewers.filter(row => row.id === ctx.actor.id) : reviewers.filter(row => row.name.toLowerCase() === wanted);
        const matches = mine.length ? mine : reviewers.filter(row => row.name.toLowerCase().includes(wanted));
        if (!matches.length) missing(`No reviewer is called "${input.reviewer}". Reviewers: ${reviewers.slice(0, 20).map(row => row.name).join(", ")}.`);
        if (matches.length > 1) refuse(`More than one reviewer matches "${input.reviewer}": ${matches.slice(0, 10).map(row => row.name).join(", ")}. Use the full name, or assign it in the dashboard if two share a name.`);
        assignee = matches[0]!;
      }
      const before = tally(rows.map(row => str(row.row.assignedToName) || "nobody"));
      return {
        params: { applicationIds: rows.map(row => row.id), assigneeId: assignee?.id ?? null }, people, detail: { reviewer: assignee?.name ?? null, count: rows.length, before },
        title: assignee ? `Assign ${plural(rows.length, "application")} to ${assignee.name}` : `Clear the reviewer on ${plural(rows.length, "application")}`,
        fields: [everyone(people), { label: "Reviewer before", value: before }, { label: "Reviewer now", value: assignee?.name ?? "Nobody" }, { label: "Told", value: assignee && assignee.id !== ctx.actor.id ? `${assignee.name}, by an alert in their dashboard. Review reminders, if they are on, go to them too.` : "Nobody" }],
      };
    },
    outcome: (_result, plan) => plan.detail?.reviewer ? `${plural(plan.detail.count, "application")} assigned to ${plan.detail.reviewer}. Before: ${plan.detail.before}.` : `Reviewer cleared on ${plural(plan.detail?.count, "application")}. Before: ${plan.detail?.before}.`,
  },

  bookmark_applications: {
    page: PAGE, title: "Bookmark applications", level: "now", test: "people", repeat: "key",
    description: "Bookmarks applications for the whole team, or removes the bookmark. Applicants don't see it.",
    words: "star save favourite unbookmark",
    methods: ["application.bookmark"], params: { application_ids: applicationIds, bookmarked: bool("false removes the bookmark. Default true.") }, required: ["application_ids"],
    async plan(input, ctx) {
      const bookmarked = input.bookmarked !== false, all = await applicationsFor(ctx, input.application_ids);
      const rows = all.filter(row => Boolean(row.row.bookmarked) !== bookmarked), people = peopleOf(rows);
      if (!rows.length) refuse(bookmarked ? "Already bookmarked." : "None of them is bookmarked.");
      return {
        params: { applicationIds: rows.map(row => row.id), bookmarked }, people, detail: { names: names(people, 100) },
        title: `${bookmarked ? "Bookmark" : "Remove the bookmark on"} ${rows.length === 1 ? rows[0]!.name : plural(rows.length, "application")}`,
        fields: [who(people), { label: "Bookmark", value: bookmarked ? "On" : "Off" }],
      };
    },
    outcome: (result, plan) => `${plural(result.updated, "bookmark")} ${plan.params.bookmarked ? "added" : "removed"}: ${plan.detail?.names}.`,
  },

  // It changes the average score the team decides by, and replaces the reviewer's earlier sheet, so it asks first.
  score_application: {
    page: PAGE, title: "Score an application", level: "approve", test: "people", repeat: "key",
    description: "Saves your own review scores (0 to 5 for each criterion) and comment on one application. It replaces your earlier scores; criteria you leave out keep your earlier score. Never choose scores yourself: use exactly what the person says.",
    words: "review rate grade rubric marks",
    methods: ["review.save", "review.list"],
    params: { application_id: applicationId, scores: { type: "map", of: { type: "int", min: 0, max: 5 }, max: 8, about: "Score by criterion, by its id or its name in lower case with dashes. An unknown one is answered with the list." }, comment: prose(2000) }, required: ["application_id", "scores"],
    async plan(input, ctx) {
      const [row] = await applicationsFor(ctx, [input.application_id]);
      const { rubric, mine } = await ctx.read("review.list", { applicationId: row!.id }) as { rubric: { id: string; label: string }[]; mine: { scores: Record<string, number>; comment: string } | null };
      const slug = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      const given = new Map<string, number>();
      for (const [name, score] of Object.entries(input.scores as Record<string, number>)) {
        const criterion = rubric.find(item => item.id === name) ?? rubric.find(item => slug(item.label) === slug(name));
        if (!criterion) throw invalid(`There is no criterion "${name}". Use: ${rubric.map(item => `${item.id} (${item.label})`).join(", ")}.`);
        given.set(criterion.id, score);
      }
      const scores = Object.fromEntries(rubric.flatMap(item => { const value = given.get(item.id) ?? mine?.scores?.[item.id]; return value === undefined ? [] : [[item.id, value]]; }));
      const comment = input.comment ?? mine?.comment ?? "";
      return {
        params: { applicationId: row!.id, scores, comment }, people: peopleOf([row!]), title: `Score ${row!.name}`,
        fields: [who(peopleOf([row!])), ...rubric.map(item => {
          const old = mine?.scores?.[item.id], next = scores[item.id];
          return { label: item.label, value: next === undefined ? "Not scored" : `${next} of 5${old !== undefined && old !== next ? ` (was ${old})` : ""}` };
        }), { label: "Comment", value: comment || "None" }],
        note: "Saved as your review. The team's average score changes with it.",
      };
    },
    outcome: result => `Your scores were saved: ${result.total} of 5. The average of ${plural(result.scoreCount, "review")} is ${result.average}.`,
  },

  move_people_to_batch: {
    page: "Settings", title: "Move people to another batch", level: "approve", test: "scoped", repeat: "key", group: true,
    description: "Moves everyone with the given statuses from one batch, or from a public assignment's recipients, to another batch (admins only). Interns move with their application. The move can be undone, but handbooks, Slack channels and meetings that go by batch follow the new batch. It works on groups, not on one named person.",
    words: "transfer cohort intake shift batch",
    methods: ["application.moveBatch"],
    params: {
      to_batch: text(120, "Name of an existing batch."), from_batch: text(120), from_assignment_id: id("Instead of from_batch: a public assignment, whose recipients are moved."),
      statuses: listOf(text(40), 10, "Application statuses to move, such as Shortlisted."), role_ids: listOf({ type: "id" }, 50, "Only these internship roles."), schedule,
    }, required: ["to_batch", "statuses"],
    async plan(input, ctx) {
      if (Boolean(input.from_batch) === Boolean(input.from_assignment_id)) throw invalid("Give either \"from_batch\" or \"from_assignment_id\".");
      const source = input.from_batch ? { type: "batch", batch: input.from_batch } : { type: "assignment", assignmentId: input.from_assignment_id };
      const params = { to: input.to_batch, source, statuses: input.statuses, ...(input.role_ids ? { programIds: input.role_ids } : {}), ...(input.schedule ? { schedule: input.schedule } : {}), ...testMode(ctx) };
      const found = await ctx.read("application.moveBatch", { ...params, dryRun: true, withIds: true });
      if (!found.count) refuse(`Nobody to move: no one with ${input.statuses.join(", ")} is outside ${input.to_batch}. The group has ${found.total}: ${Object.entries(found.byStatus).map(([status, count]) => `${status} ${count}`).join(", ") || "nobody"}.`);
      if (found.count > 500) refuse(`${found.count} people match. Move at most 500 at a time here: narrow it by status, role or schedule, or do it in Settings → Batches.`);
      const people = peopleOf(await applicationsFor(ctx, found.ids));
      const [roles, assignment] = await Promise.all([
        input.role_ids ? ctx.collection("programs").find({ _id: { $in: input.role_ids } }, { projection: { name: 1 } }).toArray() : [],
        input.from_assignment_id ? ctx.collection("public_assignments").findOne({ _id: input.from_assignment_id }, { projection: { title: 1 } }) : null,
      ]);
      return {
        params, people, detail: { count: found.count }, title: `Move ${plural(found.count, "person", "people")} to ${input.to_batch}`,
        fields: [
          { label: "From", value: input.from_batch ?? `Recipients of the public assignment "${str(assignment?.title) || "Untitled"}"` }, { label: "To", value: input.to_batch },
          everyone(people), { label: "Status", value: Object.entries(found.chosenByStatus).map(([status, count]) => `${status} ${count}`).join(", ") },
          ...(input.role_ids || input.schedule ? [{ label: "Only", value: [input.schedule?.replace("_", "-"), roles.map((role: any) => str(role.name)).join(", ")].filter(Boolean).join(", ") }] : []),
          { label: "Interns among them", value: String(found.interns) }, { label: "Emails", value: "None for the move itself. Interns are emailed any handbook the new batch must read, within about an hour." },
          { label: "Also follows the batch", value: "Slack channels and meetings set up for a batch" },
        ],
        note: "It can be undone from Settings → Batches, or by asking me. An email already sent can't.",
      };
    },
    outcome: result => `${plural(result.moved, "person", "people")} moved to ${result.to}, ${result.interns} of them interns. Move id: ${result.moveId}.`,
  },

  undo_batch_move: {
    page: "Settings", title: "Undo a batch move", level: "approve", test: "people", repeat: "key",
    description: "Puts the people of one batch move back where they were (admins only). Anyone moved again since is left alone. The move id is in the batch history (look up \"batches\").",
    words: "revert put back batch", methods: ["program.undoBatchMove"], params: { move_id: id() }, required: ["move_id"],
    async plan(input, ctx) {
      const move = await ctx.collection("batch_moves").findOne({ _id: input.move_id });
      if (!move) return missing("That batch move was not found.");
      if (move.undoneAt) refuse("That move has already been undone.");
      const ids: string[] = (move.items ?? []).map((item: any) => String(item.applicationId));
      const rows = await ctx.collection("applications").find({ _id: { $in: ids } }, { projection: { name: 1 } }).toArray();
      const people = rows.map((row: any) => ({ id: String(row._id), name: str(row.name) || "Unnamed applicant" }));
      if (!people.length) refuse("Nobody from that move is in the portal any more.");
      return {
        params: { moveId: input.move_id }, people, title: `Undo the move to ${move.to}`,
        fields: [who(people), { label: "Moved to", value: String(move.to) }, { label: "Moved by", value: str(move.actorName) || "An admin" }, { label: "Go back to", value: tally((move.items ?? []).map((item: any) => str(item.fromApp) || "no batch")) }],
      };
    },
    outcome: result => `${plural(result.restored, "person", "people")} put back.${result.skipped ? ` ${result.skipped} were moved again since and were left as they are.` : ""}`,
  },

  correct_applicant_email: {
    page: PAGE, title: "Correct an applicant's email address", level: "approve", test: "people", repeat: "key",
    description: "Replaces a mistyped email address on all of one person's applications, offers and account (admins only), signs them out, and can send again the emails that went to the wrong address. Not for someone who already joined.",
    words: "fix change wrong address typo bounced", methods: ["application.correctEmail"],
    params: { application_id: applicationId, new_email: { type: "email" }, resend: { type: "enumList", values: ["confirmation", "status", "assignment"], max: 3, about: "Emails to send again to the new address." } }, required: ["application_id", "new_email"],
    async plan(input, ctx) {
      const [row] = await applicationsFor(ctx, [input.application_id]), resend: string[] = input.resend ?? [];
      const others = (await ctx.collection("applications").find({ email: row!.email }, { projection: { _id: 1, test: 1 } }).toArray()).filter((other: any) => other._id !== row!.id);
      if (others.some((other: any) => (other.test === true) !== (ctx.scope === "test"))) refuse("This address is on both a real application and a test account, so correct it in the dashboard.");
      const holder = await ctx.collection("applications").findOne({ email: input.new_email, test: ctx.scope === "test" ? { $ne: true } : true }, { projection: { _id: 1 } });
      if (holder) refuse(ctx.scope === "test" ? "That address belongs to a real applicant. Use another one for a test account." : "That address belongs to a test account. Correct it in the dashboard.");
      if (resend.includes("status") && !["Shortlisted", "Selected"].includes(row!.status)) refuse(`There is no status email to send again at ${row!.status}. Leave "status" out.`);
      if (row!.status === "Joined") refuse("This person has joined, and their Slack, GitHub and Zoom invitations used the old address. The portal can't correct it any more.");
      return {
        params: { applicationId: row!.id, email: input.new_email, expectedVersion: row!.version, resend: Object.fromEntries(resend.map(kind => [kind, true])) },
        people: [...peopleOf([row!]), ...others.map((other: any) => ({ id: String(other._id), name: row!.name }))], title: `Correct ${row!.name}'s email address`,
        fields: [
          { label: "Person", value: row!.name }, { label: "Now", value: row!.email }, { label: "Becomes", value: input.new_email },
          { label: "Applications changed", value: String(others.length + 1) },
          { label: "Emails", value: resend.length ? `Sent again to the new address: ${resend.join(", ")}` : "None sent again" }, { label: "Also", value: "Emails still waiting to go to the old address go to the new one" },
        ],
        note: "If they have an account, they are signed out and sign in with the new address.",
      };
    },
    outcome: result => [`The address was corrected on ${plural(result.corrected, "application")}.`, result.resent?.length ? `Sent again: ${result.resent.join(", ")}.` : "", result.assignment ? `Assignment email: ${result.assignment}` : "", result.offerNote ?? ""].filter(Boolean).join(" "),
  },

  rerun_ai_review: {
    page: PAGE, title: "Run the AI resume review again", level: "approve", test: "people", repeat: "key",
    description: "Queues a new AI review of the resume on each application. It replaces the earlier AI score, and sends the resume to the AI service.",
    words: "rescore resume ai score", methods: ["application.aiReviewRerun"], params: { application_ids: applicationIds }, required: ["application_ids"],
    async plan(input, ctx) {
      const all = await applicationsFor(ctx, input.application_ids), rows = all.filter(row => str(row.row.resumeAttachmentId));
      if (!rows.length) refuse(all.length === 1 ? `${all[0]!.name} has no resume to review.` : "None of them has a resume to review.");
      const people = peopleOf(rows);
      return {
        params: { applicationIds: rows.map(row => row.id) }, people, title: `Run the AI review again for ${rows.length === 1 ? rows[0]!.name : plural(rows.length, "application")}`,
        fields: [who(people), { label: "Replaces", value: "Their current AI score, if they have one" }, { label: "Emails", value: "None" }],
        ...(all.length > rows.length ? { note: `${all.length - rows.length} without a resume ${all.length - rows.length === 1 ? "is" : "are"} left out.` } : {}),
      };
    },
    outcome: result => `${plural(result.queued, "review")} queued. The scores appear in a few minutes.`,
  },

  score_all_with_ai: {
    page: PAGE, title: "AI-review every application that has none", level: "approve", test: "refuse", repeat: "never",
    description: "Queues an AI resume review for every application that has a resume and no AI review yet (admins only).",
    words: "backfill all ai score", methods: ["application.aiReviewBackfill"], params: {},
    async plan() {
      return { params: {}, title: "AI-review every application that has none", fields: [{ label: "Who", value: "Every application with a resume and no AI review yet" }, { label: "Emails", value: "None" }], note: "Each resume is sent to the AI service, which has a daily limit, so a long queue can take a while." };
    },
    outcome: result => `${plural(result.queued, "review")} queued.`,
  },

  save_view: {
    page: PAGE, title: "Save an Applications view", level: "now", test: "own", repeat: "key",
    description: "Saves a set of Applications filters under a name, for you only. A view with the same name is replaced.",
    words: "filter saved search", methods: ["view.save", "view.list"],
    params: {
      name: text(40),
      filters: { type: "object", fields: {
        search: text(120), status: oneOf(["Applied", "Under Review", "Shortlisted", "Selected", "Joined", "Rejected", "Declined", "Withdrawn"]), programId: id("Internship role id."), batch: text(120), schedule,
        bookmarked: bool(), aiRecommendation: text(60), dateFrom: { type: "day" }, dateTo: { type: "day" }, skill: text(120), assignment: oneOf(["all", "handed_in", "to_review", "Qualified", "Not qualified", "On hold"]),
      } },
    }, required: ["name", "filters"],
    async plan(input, ctx) {
      if (!Object.keys(input.filters).length) throw invalid("Give at least one filter.");
      const existing = (await ctx.read("view.list") as { name: string; filters: Record<string, string> }[]).find(view => view.name === input.name);
      const show = (filters: Record<string, unknown>) => Object.entries(filters).map(([key, value]) => `${key}: ${value}`).join(", ");
      return { params: { name: input.name, filters: input.filters }, detail: { replaced: existing ? show(existing.filters) : null }, title: `Save the view "${input.name}"`, fields: [{ label: "Filters", value: show(input.filters) }, ...(existing ? [{ label: "Replaces", value: show(existing.filters) || "No filters" }] : [])] };
    },
    outcome: (_result, plan) => `The view "${plan.params.name}" was saved.${plan.detail?.replaced ? ` It replaced: ${plan.detail.replaced}.` : ""}`,
  },

  delete_view: {
    page: PAGE, title: "Delete a saved view", level: "now", test: "own", repeat: "key",
    description: "Deletes one of your own saved Applications views, by its name.",
    words: "remove filter", methods: ["view.delete", "view.list"], params: { name: text(40) }, required: ["name"],
    async plan(input, ctx) {
      const views: { id: string; name: string; filters: Record<string, string> }[] = await ctx.read("view.list");
      const view = views.find(row => row.name.toLowerCase() === input.name.toLowerCase());
      if (!view) return missing(`You have no saved view called "${input.name}".${views.length ? ` Yours: ${views.map(row => row.name).join(", ")}.` : ""}`);
      const filters = Object.entries(view.filters).map(([key, value]) => `${key}: ${value}`).join(", ");
      return { params: { id: view.id }, detail: { name: view.name, filters }, title: `Delete the view "${view.name}"`, fields: [{ label: "Filters", value: filters || "None" }] };
    },
    outcome: (_result, plan) => `The view "${plan.detail?.name}" was deleted. Its filters were ${plan.detail?.filters || "empty"}.`,
  },
};
