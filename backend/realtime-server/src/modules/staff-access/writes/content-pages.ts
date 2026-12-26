import { batchOf } from "../../programs/batches";
import { HANDBOOK_SCHEDULES, MAX_HANDBOOKS, inAudience } from "../../handbooks/handbooks";
import { CareersContentError, WHY_ART, normalizeCareersContent } from "../../programs/careers-content.mjs";
import { changedCareersSections } from "../../programs/careers-page";
import { PREREQUISITE_ICONS } from "../../programs/role-content.mjs";
import { invalid } from "../param-check";
import type { CardField, ChangeRule, FieldSpec, PlanContext } from "../write-rules";
import { anyOf, audienceName, batchFor, beforeAfter, defined, differences, editFaq, editText, emailText, int, removeQuestions, rolesFor, same, schedule, scheduleName, setQuestions, skippedNote, textChanges, yes } from "./content-shared";
import { applicationIds, applicationsFor, bool, id, missing, oneOf, plural, prose, refuse, str, testMode, text, who } from "./helpers";

/**
 * Handbooks, learning links, the careers page and its images. Handlers read end to end:
 * modules/handbooks/handbooks.ts, modules/resources/resources.service.ts, modules/programs/careers-page.ts,
 * modules/media/media.service.ts.
 */
const HANDBOOK = "Handbook", handbookId = id("handbook_id from get_roles_and_setup (it starts with HBK-).");
type Book = { id: string; title: string; summary: string; body: string; status: string; version: number; requiredVersion: number; hasDraftChanges: boolean; splitFrom: string | null; requireAck: boolean; lockWork: boolean; audience: { batches: string[]; schedules: string[]; programIds: string[] } };
const CLOSED = ["Withdrawn", "Declined", "Rejected"];

const bookFor = async (ctx: PlanContext, handbook: string): Promise<Book> => (await ctx.read("handbook.get", { id: handbook })).handbook;
const saveParams = (book: Partial<Book>) => ({ ...(book.id ? { id: book.id } : {}), title: book.title, summary: book.summary ?? "", body: book.body ?? "", audience: book.audience, requireAck: book.requireAck, lockWork: book.lockWork });
async function audienceText(ctx: PlanContext, audience: Book["audience"]) {
  const roles = await rolesFor(ctx, audience.programIds, ["published", "draft", "archived"]);
  return [audience.batches.join(", ") || "Every batch", audience.schedules.map(scheduleName).join(", ") || "full-time and part-time", roles.join(", ") || "every role"].join(" · ");
}
const rulesText = (book: Pick<Book, "requireAck" | "lockWork">) => !book.requireAck ? "No acknowledgement needed" : book.lockWork ? "Must be acknowledged, and work is locked until it is" : "Must be acknowledged, but work isn't locked";

/**
 * Who a published handbook emails when it is saved, published or restored: the portal's own sweep
 * (handbooks.ts, sweepInvites) invites everyone in the audience who wasn't invited to `required` yet.
 * Test accounts are in that audience too, as they are for the dashboard's button.
 */
async function invitedBy(ctx: PlanContext, book: Pick<Book, "id" | "audience" | "requireAck">, required: number): Promise<{ count: number; tests: number }> {
  if (!book.requireAck || required < 1) return { count: 0, tests: 0 };
  const accepted = (await ctx.collection("offers").find({ status: "Accepted" }, { projection: { applicationId: 1 } }).toArray()).map((row: any) => String(row.applicationId));
  const apps = await ctx.collection("applications").find({ $or: [{ _id: { $in: accepted } }, { status: "Joined" }], status: { $nin: CLOSED } }, { projection: { email: 1, schedule: 1, batch: 1, programId: 1, test: 1 } }).toArray();
  const ids = apps.map((row: any) => row._id), [interns, progress, acks] = await Promise.all([
    ctx.collection("interns").find({ applicationId: { $in: ids } }, { projection: { applicationId: 1, status: 1, batch: 1 } }).toArray(),
    ctx.collection("handbook_progress").find({ handbookId: book.id, invitedVersion: { $gte: required } }, { projection: { applicationId: 1 } }).toArray(),
    ctx.collection("handbook_acknowledgements").find({ handbookId: book.id, version: { $gte: required } }, { projection: { applicationId: 1 } }).toArray(),
  ]);
  const internBy = new Map<string, any>(interns.map((row: any) => [row.applicationId, row])), done = new Set([...progress, ...acks].map((row: any) => row.applicationId));
  const due = apps.filter((app: any) => app.email && !done.has(app._id) && !["Dropped", "Completed"].includes(internBy.get(app._id)?.status) && inAudience(book, { batch: batchOf(app, internBy.get(app._id)), scheduleId: str(app.schedule), programId: str(app.programId) }));
  return { count: due.length, tests: due.filter((app: any) => app.test === true).length };
}
const invitedField = ({ count, tests }: { count: number; tests: number }): CardField => ({ label: "Emails", value: count ? `${plural(count, "handbook email")} and ${plural(count, "portal notification")}, right away${tests ? `, ${tests} of them to test accounts` : ""}` : "None" });

const audienceParams = { batches: anyOf(text(120), 50, "Batch names. An empty list means every batch."), schedules: { type: "enumList", values: HANDBOOK_SCHEDULES, max: 2, about: "An empty list means both." } as FieldSpec, role_ids: anyOf({ type: "id" }, 50, "role_id from get_roles_and_setup. An empty list means every role."), require_acknowledgement: bool("Interns must sign that they read it."), lock_work: bool("Their work is locked until they do.") };
async function audienceOf(ctx: PlanContext, input: Record<string, any>, old: Book["audience"]) {
  const batches = input.batches ? (await Promise.all(input.batches.map((name: string) => batchFor(ctx, name)))).sort() : old.batches;
  await rolesFor(ctx, input.role_ids ?? []);
  const schedules = [...new Set<string>(input.schedules ?? old.schedules)];
  return { batches, schedules: schedules.length === HANDBOOK_SCHEDULES.length ? [] : schedules, programIds: input.role_ids ? [...input.role_ids].sort() : old.programIds };
}
async function reminder(ctx: PlanContext, input: Record<string, any>, ids: string[] | null) {
  const { handbook, items } = await ctx.read("handbook.tracking", { id: input.handbook_id, ...(input.batch ? { batch: input.batch } : {}), ...(input.schedule ? { schedule: input.schedule } : {}) });
  type Row = { applicationId: string; name: string; email: string; status: string; blocked: string | null };
  const all: Row[] = items, wanted = ids ? ids.map(one => all.find(row => row.applicationId === one) ?? refuse(`${one} isn't in the audience of "${handbook.title}".`) as never) : all;
  const go = wanted.filter(row => !row.blocked), blocked = wanted.filter(row => row.blocked);
  if (!go.length) refuse(`Nobody to remind. ${[...new Set(blocked.map(row => row.blocked))].join(" ")}`.trim());
  if (go.length > 500) refuse(`That is ${go.length} people, and one reminder goes to at most 500. Narrow it by batch or schedule.`);
  const people = go.map(row => ({ id: row.applicationId, name: row.name, email: row.email }));
  return {
    title: handbook.title as string, people, params: { id: handbook.id, applicationIds: people.map(person => person.id), ...(input.batch ? { batch: input.batch } : {}), ...testMode(ctx) },
    fields: [{ label: "Handbook", value: handbook.title }, who(people), ...await emailText(ctx, "handbook-reminder", { handbookTitle: handbook.title, handbookVersion: String(handbook.version) }), { label: "Emails", value: `${plural(go.length, "reminder")}, right away, and the same number of portal notifications` }] as CardField[],
    ...(blocked.length ? { note: `Left out: ${plural(blocked.length, "person", "people")} (${[...new Set(blocked.map(row => row.blocked!.replace(/\.$/, "").toLowerCase()))].join("; ")}).` } : {}),
  };
}
const reminded = (result: { reminded: number; skipped: { reason: string }[] }) => `${plural(result.reminded, "reminder")} queued.${skippedNote(result.skipped)}`;

/** Changes to a list of texts or an object, one part at a time. */
const parts = (rows: [string, unknown, unknown][]) => rows.flatMap(([label, before, after]) => after === undefined || same(before, after) ? [] : beforeAfter(label, before, after));
const careersPage = (ctx: PlanContext) => ctx.read("program.careers.get");
function careers(value: unknown) { try { return normalizeCareersContent(value); } catch (error) { if (error instanceof CareersContentError) throw invalid(error.message); throw error; } }
const SECTIONS: Record<string, string> = { hero: "the top of the page", roles: "the heading above the roles", why: "Why choose Olentra", prerequisites: "prerequisites", faq: "FAQ", contactEmail: "contact email" };
const sectionNames = (before: unknown, after: unknown) => (changedCareersSections(before, after) as string[]).map(name => SECTIONS[name] ?? name);
type Image = { id: string; alt: string; caption: string; kind: string; visibility: string; usedBy: { name: string }[]; consent: { subjectName: string; method: string; notes: string } | null };
const imageFor = async (ctx: PlanContext, image: string): Promise<Image> => (await ctx.read("media.list")).items.find((row: Image) => row.id === image) ?? missing("There is no such image. Use an id from the lookup image_library.");
/** As in modules/media/media.service.ts, which keeps its list to itself. */
const CONSENT_METHODS = ["Signed consent form", "Written consent by email", "Consent in the intern portal", "Verbal consent, recorded by staff"];
const imageId = id("The image's id, from the lookup image_library (it starts with MED-).");

export const PAGE_CHANGES: Record<string, ChangeRule> = {
  create_handbook: {
    page: HANDBOOK, title: "Create a handbook", level: "approve", test: "refuse", repeat: "key",
    description: "Creates a handbook as a draft. Interns see nothing until publish_handbook.", words: "new policy guide document write", methods: ["handbook.save", "handbook.list"],
    params: { title: text(160), summary: text(300), text: prose(100_000, "The whole handbook, in Markdown."), ...audienceParams }, required: ["title", "text"],
    async plan(input, ctx) {
      if ((await ctx.read("handbook.list")).count >= MAX_HANDBOOKS) refuse(`There are already ${MAX_HANDBOOKS} handbooks, which is the most. Delete one first.`);
      const requireAck = input.require_acknowledgement !== false, book = { title: input.title, summary: input.summary ?? "", body: input.text, audience: await audienceOf(ctx, input, { batches: [], schedules: [], programIds: [] }), requireAck, lockWork: requireAck && input.lock_work !== false };
      return {
        params: saveParams(book), title: `Create the handbook "${book.title}"`,
        fields: [{ label: "For", value: await audienceText(ctx, book.audience) }, { label: "Rules", value: rulesText(book) }, ...(book.summary ? [{ label: "Summary", value: book.summary }] : []), { label: "Text", value: book.body }, { label: "Emails", value: "None. It is a draft until it's published." }],
      };
    },
    outcome: (row: { title: string; id: string }) => `The handbook "${row.title}" was created as a draft (${row.id}).`,
  },

  edit_handbook: {
    page: HANDBOOK, title: "Change a handbook's text", level: "approve", test: "refuse", repeat: "key",
    description: "Changes a handbook's title, summary or text; only the parts you send change. New text stays a draft until publish_handbook; a new title or summary shows at once. For who it is for, use change_handbook_audience.",
    words: "update policy guide wording", methods: ["handbook.save", "handbook.get"],
    params: { handbook_id: handbookId, title: text(160), summary: text(300), text: prose(100_000, "The whole new text, in Markdown. Prefer text_changes."), text_changes: textChanges, add_at_end: prose(20_000, "Text to add at the end.") }, required: ["handbook_id"],
    async plan(input, ctx) {
      const book = await bookFor(ctx, input.handbook_id), edited = editText("Text", book.body, { whole: input.text || undefined, changes: input.text_changes });
      const next = { ...book, title: input.title || book.title, summary: input.summary ?? book.summary, body: input.add_at_end ? `${edited.text.trimEnd()}\n\n${input.add_at_end}` : edited.text };
      const fields = [...parts([["Title", book.title, next.title], ["Summary", book.summary, next.summary]]), ...edited.fields, ...(input.add_at_end ? [{ label: "Added at the end", value: input.add_at_end }] : [])];
      if (!fields.length) refuse("That is what the handbook says already.");
      if (next.body.length > 100_000) refuse("The handbook would be longer than 100,000 characters.");
      const live = book.status === "Published", invited = live ? await invitedBy(ctx, next, book.requiredVersion) : { count: 0, tests: 0 };
      return {
        params: saveParams(next), title: `Change the handbook "${book.title}"`, fields: [...fields, ...(invited.count ? [invitedField(invited)] : [])],
        note: `${live && next.body !== book.body ? "Interns keep seeing the published text until this is published." : live ? "Interns see this at once." : "It isn't published, so interns don't see it."}${invited.count ? " The emails go to people who joined its audience and weren't invited yet; the portal would send them within the hour anyway." : ""}`,
      };
    },
    outcome: (row: { title: string; status: string; hasDraftChanges: boolean }) => `"${row.title}" was saved.${row.status === "Published" && row.hasDraftChanges ? " The new text is a draft until it's published." : ""}`,
  },

  change_handbook_audience: {
    page: HANDBOOK, title: "Change who a handbook is for", level: "typed", test: "refuse", repeat: "key",
    description: "Changes which batches, schedules and roles a handbook is for, whether it must be acknowledged, and whether work is locked until then. For a published handbook this applies at once and emails everyone newly included.",
    words: "aim batch schedule role acknowledgement lock", methods: ["handbook.save", "handbook.get"],
    params: { handbook_id: handbookId, ...audienceParams }, required: ["handbook_id"],
    async plan(input, ctx) {
      const book = await bookFor(ctx, input.handbook_id), requireAck = input.require_acknowledgement ?? book.requireAck;
      const next = { ...book, audience: await audienceOf(ctx, input, book.audience), requireAck, lockWork: requireAck && (input.lock_work ?? book.lockWork) };
      const fields = parts([["For", await audienceText(ctx, book.audience), await audienceText(ctx, next.audience)], ["Rules", rulesText(book), rulesText(next)]]);
      if (!fields.length) refuse("The handbook is set up like that already.");
      const live = book.status === "Published", invited = live ? await invitedBy(ctx, next, book.requiredVersion) : { count: 0, tests: 0 };
      return {
        params: saveParams(next), phrase: book.title, title: `Change who "${book.title}" is for`,
        fields: [...fields, ...(invited.count ? await emailText(ctx, "handbook-published", { handbookTitle: book.title, handbookVersion: String(book.version) }) : []), invitedField(invited)],
        note: live ? "This applies at once. Anyone no longer included stops seeing it." : "It isn't published, so nobody sees it yet.",
      };
    },
    outcome: (row: { title: string }) => `"${row.title}" was updated.`,
  },

  publish_handbook: {
    page: HANDBOOK, title: "Publish a handbook", level: "typed", test: "refuse", repeat: "key",
    description: "Publishes a handbook's draft as its next version. The first version, and any marked important, emails its whole audience and asks them to acknowledge it again. A minor change emails nobody.",
    words: "release version send live", methods: ["handbook.publish", "handbook.get"],
    params: { handbook_id: handbookId, important: bool("true when everyone must read and acknowledge it again. The person decides."), what_changed: prose(1000, "Shown to interns.") }, required: ["handbook_id"],
    async plan(input, ctx) {
      const book = await bookFor(ctx, input.handbook_id), first = !book.version, important = first || input.important === true;
      if (book.status === "Archived") refuse("Restore this handbook before publishing it.");
      if (!book.body.trim()) refuse("The handbook has no text yet.");
      if (!first && !book.hasDraftChanges && !important) refuse(`Nothing has changed since version ${book.version}.`);
      const version = book.version + 1, invited = important ? await invitedBy(ctx, book, version) : { count: 0, tests: 0 };
      const original = first && book.splitFrom && book.audience.schedules.length === 1 ? await ctx.collection("handbooks").findOne({ _id: book.splitFrom }, { projection: { title: 1, audience: 1 } }) : null, narrows = original && !(original.audience?.schedules || []).length;
      return {
        params: { id: book.id, changeNote: input.what_changed ?? "", important }, phrase: book.title, title: `Publish "${book.title}", version ${version}`,
        fields: [
          { label: "For", value: await audienceText(ctx, book.audience) }, { label: "Now", value: first ? "Never published" : `Version ${book.version}` }, { label: "Becomes", value: `Version ${version}, ${!important ? "a minor change; earlier acknowledgements still count" : !book.requireAck ? "sent to everyone it is for" : "which everyone acknowledges"}` },
          ...(input.what_changed ? [{ label: "What changed", value: input.what_changed }] : []), { label: "Rules", value: rulesText(book) }, { label: "Text", value: book.body },
          ...(invited.count ? await emailText(ctx, "handbook-published", { handbookTitle: book.title, handbookVersion: String(version) }) : []), invitedField(invited),
        ],
        ...(narrows ? { note: `"${original.title}" covers both schedules now. It will keep only ${scheduleName(book.audience.schedules[0] === "full_time" ? "part_time" : "full_time")}.` } : {}),
      };
    },
    run: async (plan, ctx) => ({ ...await ctx.execute("handbook.publish", plan.params, ctx.key), again: ctx.again === true }),
    // `invited` counts this run only, and a first try may have emailed people before its answer was lost.
    outcome: (row: { title: string; version: number; invited: number; again?: boolean }) => row.again ? `"${row.title}" version ${row.version} is published. Its page shows who has been emailed.` : `"${row.title}" version ${row.version} is published. ${row.invited ? `${plural(row.invited, "intern")} emailed.` : "Nobody was emailed."}`,
  },

  archive_handbook: {
    page: HANDBOOK, title: "Archive a handbook", level: "approve", test: "refuse", repeat: "key",
    description: "Takes a handbook away from interns and stops it locking their work. Acknowledgements are kept, and restore_handbook brings it back. Nobody is told.", words: "retire hide remove", methods: ["handbook.archive", "handbook.get"], params: { handbook_id: handbookId }, required: ["handbook_id"],
    async plan(input, ctx) {
      const book = await bookFor(ctx, input.handbook_id);
      if (book.status === "Archived") refuse("This handbook is archived already.");
      return { params: { id: book.id }, title: `Archive "${book.title}"`, fields: [{ label: "For", value: await audienceText(ctx, book.audience) }, { label: "Now", value: book.status }, { label: "Becomes", value: "Archived: interns don't see it, and it locks nobody's work" }, { label: "Emails", value: "None" }] };
    },
    outcome: (row: { title: string }) => `"${row.title}" is archived.`,
  },

  restore_handbook: {
    page: HANDBOOK, title: "Restore an archived handbook", level: "typed", test: "refuse", repeat: "key",
    description: "Brings an archived handbook back. If it was published, interns see it again and anyone in its audience who was never invited is emailed.", words: "unarchive bring back", methods: ["handbook.restore", "handbook.get"], params: { handbook_id: handbookId }, required: ["handbook_id"],
    async plan(input, ctx) {
      const book = await bookFor(ctx, input.handbook_id);
      if (book.status !== "Archived") refuse("This handbook isn't archived.");
      const invited = book.version ? await invitedBy(ctx, book, book.requiredVersion) : { count: 0, tests: 0 };
      return {
        params: { id: book.id }, phrase: book.title, title: `Restore "${book.title}"`,
        fields: [{ label: "For", value: await audienceText(ctx, book.audience) }, { label: "Becomes", value: book.version ? `Published, version ${book.version}. ${rulesText(book)}.` : "Draft" }, ...(invited.count ? await emailText(ctx, "handbook-published", { handbookTitle: book.title, handbookVersion: String(book.version) }) : []), invitedField(invited)],
      };
    },
    outcome: (row: { title: string; status: string }) => `"${row.title}" is back as ${row.status.toLowerCase()}.`,
  },

  copy_handbook_for_schedule: {
    page: HANDBOOK, title: "Make a schedule's own handbook version", level: "approve", test: "refuse", repeat: "key",
    description: "Makes a draft copy of a handbook for full-time or part-time interns only. A shared handbook that isn't published becomes the other schedule's version at once; a published one changes only when the copy is published.",
    words: "duplicate split separate", methods: ["handbook.duplicate", "handbook.get"], params: { handbook_id: handbookId, schedule: schedule("The schedule the copy is for.") }, required: ["handbook_id", "schedule"],
    async plan(input, ctx) {
      const book = await bookFor(ctx, input.handbook_id), mine = book.audience.schedules, wanted = scheduleName(input.schedule);
      if (same(mine, [input.schedule])) refuse(`This handbook is already the ${wanted} version.`);
      if (await ctx.collection("handbooks").findOne({ splitFrom: book.id, "audience.schedules": input.schedule }, { projection: { _id: 1 } })) refuse(`There is already a ${wanted} version of this handbook.`);
      if (await ctx.collection("handbooks").countDocuments({}) >= MAX_HANDBOOKS) refuse(`There are already ${MAX_HANDBOOKS} handbooks, which is the most.`);
      const other = scheduleName(input.schedule === "full_time" ? "part_time" : "full_time");
      return {
        params: { id: book.id, schedule: input.schedule }, title: `Copy "${book.title}" for ${wanted}`,
        fields: [{ label: "New draft", value: `${book.title}, for ${wanted} interns, with the same text and rules` }, { label: "The original", value: mine.length ? "Stays as it is" : book.status === "Published" ? `Stays for both schedules until the copy is published, then only for ${other}` : `Becomes the ${other} version now` }, { label: "Emails", value: "None" }],
      };
    },
    outcome: (row: { title: string; id: string; existed: boolean }) => row.existed ? `There was already a version for that schedule (${row.id}).` : `The copy of "${row.title}" was made as a draft (${row.id}).`,
  },

  delete_handbook: {
    page: HANDBOOK, title: "Delete a handbook draft", level: "typed", test: "refuse", repeat: "key",
    description: "Deletes a handbook that was never published. It can't be undone. A published one can only be archived.", words: "remove", methods: ["handbook.delete", "handbook.get"], params: { handbook_id: handbookId }, required: ["handbook_id"],
    async plan(input, ctx) {
      const book = await bookFor(ctx, input.handbook_id);
      if (book.version) refuse("A published handbook can't be deleted, because interns' acknowledgements refer to it. Archive it instead.");
      return { params: { id: book.id }, detail: { title: book.title }, phrase: book.title, title: `Delete the handbook "${book.title}"`, fields: [{ label: "For", value: await audienceText(ctx, book.audience) }, { label: "Text", value: book.body || "(empty)" }], note: "This can't be undone." };
    },
    outcome: (_result, plan) => `The handbook "${plan.detail!.title}" was deleted.`,
  },

  remind_people_about_handbook: {
    page: HANDBOOK, title: "Remind named people about a handbook", level: "approve", test: "people", repeat: "key",
    description: "Emails the interns you name, with a portal notification, to read and acknowledge a handbook. Anyone who did, or was reminded in the last hour, is left out. For everyone use remind_everyone_about_handbook.",
    words: "nudge chase acknowledge sign", methods: ["handbook.remind", "handbook.tracking"], params: { handbook_id: handbookId, application_ids: applicationIds }, required: ["handbook_id", "application_ids"],
    async plan(input, ctx) {
      await applicationsFor(ctx, input.application_ids);
      const { title, ...plan } = await reminder(ctx, input, input.application_ids);
      return { ...plan, title: plan.people.length === 1 ? `Remind ${plan.people[0]!.name} about "${title}"` : `Remind ${plan.people.length} people about "${title}"` };
    },
    outcome: reminded,
  },

  remind_everyone_about_handbook: {
    page: HANDBOOK, title: "Remind everyone who hasn't signed a handbook", level: "typed", test: "people", repeat: "key", group: true,
    description: "Emails everyone who still has to acknowledge a handbook, in all batches or one batch or schedule, with a portal notification. Anyone reminded in the last hour is left out.",
    words: "nudge chase acknowledge sign all batch", methods: ["handbook.remind", "handbook.tracking"], params: { handbook_id: handbookId, batch: text(120), schedule: schedule() }, required: ["handbook_id"],
    async plan(input, ctx) {
      const batch = input.batch ? await batchFor(ctx, input.batch) : undefined, { title, ...plan } = await reminder(ctx, { ...input, batch }, null);
      return { ...plan, phrase: batch ?? title, title: `Remind ${plural(plan.people.length, "person", "people")} about "${title}"`, fields: [{ label: "Group", value: audienceName({ batch, schedule: input.schedule }, "Everyone it is for") }, ...plan.fields] };
    },
    outcome: reminded,
  },

  save_learning_link: {
    page: "Settings", title: "Add or change a learning link", level: "approve", test: "refuse", repeat: "key",
    description: "Adds a learning link to the interns' portal, or changes one: with resource_id, only the parts you send change. Interns see it at once. Nobody is notified.",
    words: "resource course article video doc", methods: ["resource.save", "resource.list"],
    params: { resource_id: id("To change one: the resource's id from get_roles_and_setup (it starts with RES-)."), title: text(120), url: { type: "url", about: "The full web address." }, kind: oneOf(["article", "video", "course", "doc"]), minutes: int(0, 6000, "How long it takes."), role_ids: anyOf({ type: "id" }, 50, "Only for these roles. An empty list means every role.") },
    async plan(input, ctx) {
      const list: { id: string; title: string; url: string; type: string; minutes: number; programIds: string[] }[] = await ctx.read("resource.list");
      const old = input.resource_id ? list.find(row => row.id === input.resource_id) ?? missing("There is no such learning link.") : null;
      if (!old && (!input.title || !input.url)) throw invalid("A new learning link needs a title and a url.");
      if (!old && list.length >= 200) refuse("There are already 200 learning links, which is the most.");
      const next = { title: input.title || old!.title, url: input.url ?? old!.url, type: input.kind ?? old?.type ?? "article", minutes: input.minutes ?? old?.minutes ?? 0, programIds: input.role_ids ?? old?.programIds ?? [] };
      const roles = async (ids: string[]) => (await rolesFor(ctx, ids, ["published", "archived"])).join(", ") || "Every role", now = await roles(next.programIds);
      const fields = old ? parts([["Title", old.title, next.title], ["Link", old.url, next.url], ["Kind", old.type, next.type], ["Minutes", old.minutes, next.minutes], ["For", await roles(old.programIds), now]]) : [{ label: "Link", value: next.url }, { label: "Kind", value: next.type }, { label: "Minutes", value: String(next.minutes) }, { label: "For", value: now }];
      if (!fields.length) refuse("The learning link says that already.");
      return { params: { ...(old ? { id: old.id } : {}), ...next }, title: old ? `Change the learning link "${old.title}"` : `Add the learning link "${next.title}"`, fields: [...fields, { label: "Who sees it", value: "Interns, in their portal, at once. Nobody is notified." }] };
    },
    outcome: (row: { title: string }) => `The learning link "${row.title}" was saved.`,
  },

  delete_learning_link: {
    page: "Settings", title: "Delete a learning link", level: "approve", test: "refuse", repeat: "key",
    description: "Removes a learning link from the interns' portal, with the record of who finished it. It can't be undone.", words: "remove resource", methods: ["resource.delete", "resource.list"], params: { resource_id: id("The resource's id from get_roles_and_setup (it starts with RES-).") }, required: ["resource_id"],
    async plan(input, ctx) {
      const row = (await ctx.read("resource.list")).find((item: { id: string }) => item.id === input.resource_id) ?? missing("There is no such learning link."), finished = await ctx.collection("resource_progress").countDocuments({ resourceId: row.id });
      return { params: { id: row.id }, detail: { title: row.title }, title: `Delete the learning link "${row.title}"`, fields: [{ label: "Link", value: row.url }, { label: "Also removed", value: finished ? `The record that ${plural(finished, "intern")} finished it` : "Nothing. Nobody has finished it." }], note: "This can't be undone." };
    },
    outcome: (_result, plan) => `The learning link "${plan.detail!.title}" was deleted.`,
  },

  edit_careers_page: {
    page: "Internship roles", title: "Change the careers page draft", level: "approve", test: "refuse", repeat: "key",
    description: "Changes the draft of the careers page's own text: top of the page, headings, Why choose Olentra, prerequisites, FAQ, contact email. Only the parts you send change. Visitors see it after publish_careers_page. For one role use edit_role_page.",
    words: "website public hero faq wording", methods: ["program.careers.saveDraft", "program.careers.get"],
    params: {
      top: { type: "object", fields: { eyebrow: text(60, "Label above the title."), title: text(60), title_accent: text(40, "The highlighted word."), tagline: text(80), description: text(400), work_mode: text(60), schedule: text(60), image_alt: text(200) } },
      roles_heading: { type: "object", fields: { eyebrow: text(60), title: text(100), intro: text(300) } },
      why: { type: "object", fields: { title: text(80), intro: text(200), items: anyOf({ type: "object", fields: { line_1: text(30), line_2: text(30), picture: oneOf(WHY_ART) }, required: ["line_1"] }, 6, "The whole new list.") } },
      prerequisites: { type: "object", fields: { eyebrow: text(60), title: text(100), intro: text(300), items: anyOf({ type: "object", fields: { title: text(80), text: text(240), icon: oneOf(PREREQUISITE_ICONS) }, required: ["title"] }, 12, "The whole new list.") } },
      set_questions: setQuestions, remove_questions: removeQuestions, contact_email: { type: "email" },
    },
    async plan(input, ctx) {
      const page = await careersPage(ctx), old = page.draft, top = input.top ?? {}, faq = editFaq(old.faq.items, input.set_questions, input.remove_questions);
      const art = (line: string) => old.why.items.find((row: any) => row.line1 === line)?.art, icon = (title: string) => old.prerequisites.items.find((row: any) => row.title === title)?.icon;
      const next = careers({
        hero: { ...old.hero, ...defined({ eyebrow: top.eyebrow, title: top.title, titleAccent: top.title_accent, tagline: top.tagline, description: top.description, workMode: top.work_mode, schedule: top.schedule, imageAlt: top.image_alt }) }, roles: { ...old.roles, ...input.roles_heading },
        why: { ...old.why, ...input.why, items: input.why?.items?.map((row: any) => ({ line1: row.line_1, line2: row.line_2 ?? "", art: row.picture ?? art(row.line_1) })) ?? old.why.items },
        prerequisites: { ...old.prerequisites, ...input.prerequisites, items: input.prerequisites?.items?.map((row: any) => ({ title: row.title, text: row.text ?? "", icon: row.icon ?? icon(row.title) })) ?? old.prerequisites.items }, faq: { items: faq.faq }, contactEmail: input.contact_email ?? old.contactEmail,
      });
      const fields = [...differences({ ...old, faq: null }, { ...next, faq: null }, { hero: "top", roles: "roles heading", why: "why Olentra" }), ...faq.fields];
      if (same(old, next)) refuse("That is what the draft says already.");
      return { params: { expectedVersion: page.version, draft: next }, title: "Change the careers page draft", fields: fields.length ? fields : [{ label: "Changed", value: sectionNames(old, next).join(", ") }], note: "This saves the draft. Visitors see it only after it's published." };
    },
    outcome: () => "The careers page draft was saved. Visitors don't see it until it's published.",
  },

  publish_careers_page: {
    page: "Internship roles", title: "Publish the careers page", level: "approve", test: "refuse", repeat: "key",
    description: "Makes the careers page's draft public on the website, at once.", words: "live website release", methods: ["program.careers.publish", "program.careers.get"], params: { what_changed: text(500, "A note for staff.") },
    async plan(input, ctx) {
      const page = await careersPage(ctx), next = careers(page.draft), fields = differences(page.published, next, { hero: "top", roles: "roles heading", why: "why Olentra" });
      if (!changedCareersSections(page.published, next).length) refuse("Nothing has changed since the careers page was last published.");
      return { params: { expectedVersion: page.version, note: input.what_changed ?? "" }, title: "Publish the careers page", fields: [...fields, ...(input.what_changed ? [{ label: "Note", value: input.what_changed }] : []), { label: "Who sees it", value: "Everyone who visits the website, at once" }], note: `Changes: ${sectionNames(page.published, next).join(", ")}. An earlier version can be brought back with restore_careers_page.` };
    },
    outcome: (row: { publishedRevision: number }) => `The careers page is live as revision ${row.publishedRevision}.`,
  },

  discard_careers_changes: {
    page: "Internship roles", title: "Discard the careers page draft", level: "approve", test: "refuse", repeat: "key",
    description: "Throws away the careers page's unpublished changes, so the draft matches the website again. It can't be undone.", words: "revert undo reset", methods: ["program.careers.discardDraft", "program.careers.get"], params: {},
    async plan(_input, ctx) {
      const page = await careersPage(ctx);
      if (!page.hasUnpublishedChanges) refuse("The careers page has no unpublished changes.");
      return { params: { expectedVersion: page.version }, title: "Discard the careers page's unpublished changes", fields: differences(page.draft, page.published, { hero: "top", roles: "roles heading", why: "why Olentra" }), note: "The website stays as it is. The discarded text can't be brought back." };
    },
    outcome: () => "The unpublished changes were discarded.",
  },

  restore_careers_page: {
    page: "Internship roles", title: "Bring back an earlier careers page", level: "approve", test: "refuse", repeat: "key",
    description: "Puts an earlier published revision of the careers page into the draft, replacing what the draft says now. Visitors see it after publish_careers_page.", words: "revert rollback history version", methods: ["program.careers.restore", "program.careers.get"],
    params: { revision: int(1, 100_000, "The revision number, from the lookup careers_page.") }, required: ["revision"],
    async plan(input, ctx) {
      const page = await careersPage(ctx), saved = await ctx.collection("site_content_revisions").findOne({ _id: `careers:${input.revision}` }) ?? missing(`The careers page has no revision ${input.revision}.`), fields = differences(page.draft, saved.content, { hero: "top", roles: "roles heading", why: "why Olentra" });
      if (!fields.length) refuse(`The draft is the same as revision ${input.revision} already.`);
      return { params: { expectedVersion: page.version, revision: input.revision }, title: `Bring back careers page revision ${input.revision}`, fields, note: `${page.hasUnpublishedChanges ? "The draft has unpublished changes, and they will be lost. " : ""}Visitors see it only after it's published.` };
    },
    outcome: (_row, plan) => `Revision ${plan.params.revision} is in the draft. Publish it to put it on the website.`,
  },

  add_image: {
    page: "Internship roles", title: "Add an image to the library", level: "approve", test: "refuse", repeat: "never",
    description: "Adds a picture to the website's image library. The person picks it on the card; you never see it, so ask what it shows. It stays private until something published uses it: afterwards put it on a role with edit_role_page (cover_image_id), or on a story with set_story_photo.",
    words: "upload media photo picture new file logo", methods: ["media.update", "media.list"], file: { label: "The picture (JPEG, PNG or WebP, at least 320 pixels wide)", accept: "image/jpeg,image/png,image/webp", kind: "image" }, approveLabel: "Upload",
    params: { description: text(200, "What the image shows, for people using screen readers."), caption: text(200), shows_a_person: bool("Whether a person can be recognised in it. Ask."), person_name: text(120, "Who is in the photo."), consent_given_by: oneOf(CONSENT_METHODS, "How that person agreed. Only what the staff member says."), consent_notes: text(300) }, required: ["description", "shows_a_person"],
    async plan(input, ctx) {
      const library = await ctx.read("media.list"), person = input.shows_a_person as boolean;
      if (!library.storage) refuse("Image storage isn't available right now.");
      if (library.items.length >= library.max) refuse(`The library is full (${library.max} images). Delete one that isn't used first.`);
      if (person && (!input.person_name || !input.consent_given_by)) throw invalid("For a photo of a person, ask who it shows (person_name) and how they agreed (consent_given_by).");
      if (!person && (input.person_name || input.consent_given_by || input.consent_notes)) throw invalid("Consent is only recorded for a photo of a person. Set shows_a_person to true.");
      const consent = person ? { subjectName: input.person_name, method: input.consent_given_by, notes: input.consent_notes ?? "" } : null;
      return {
        params: { alt: input.description, caption: input.caption ?? "", kind: person ? "person" : "image", ...(consent ? { consent } : {}) }, title: `Add the image "${input.description}"`,
        fields: [{ label: "Description", value: input.description }, ...(input.caption ? [{ label: "Caption", value: input.caption }] : []), { label: "Shows a person", value: consent ? `${consent.subjectName}. Consent: ${consent.method}${consent.notes ? ` (${consent.notes})` : ""}` : "No" }, { label: "Who sees it", value: "Staff only, until a role, story or page that uses it is published" }],
        note: "Your browser makes smaller copies and removes hidden details such as the location before it is sent.",
      };
    },
    // The browser has put the picture in the library, private and with a stand-in description. This says what it is.
    run: (plan, ctx) => ctx.execute("media.update", { ...plan.params, id: ctx.file!.id }, ctx.key),
    outcome: (row: { id: string; alt: string }) => `The image "${row.alt}" is in the library. Its id is ${row.id}.`,
  },

  edit_image_details: {
    page: "Internship roles", title: "Change an image's description", level: "approve", test: "refuse", repeat: "key",
    description: "Changes an image's description, caption or consent record in the image library. Only the parts you send change. If the image is on the website, visitors get the new words at once.",
    words: "media photo alt text caption consent", methods: ["media.update", "media.list"],
    params: { image_id: imageId, description: text(200, "What the image shows, for people using screen readers."), caption: text(200), shows_a_person: bool(), person_name: text(120, "Who is in the photo."), consent_given_by: oneOf(CONSENT_METHODS, "How that person agreed. Only what the staff member says."), consent_notes: text(300) }, required: ["image_id"],
    async plan(input, ctx) {
      const row = await imageFor(ctx, input.image_id), person = input.shows_a_person ?? row.kind === "person", old = row.consent;
      const consent = { subjectName: input.person_name ?? old?.subjectName ?? "", method: input.consent_given_by ?? old?.method ?? "", notes: input.consent_notes ?? old?.notes ?? "" };
      if (person && (!consent.subjectName || !consent.method)) throw invalid("For a photo of a person, ask who it shows (person_name) and how they agreed (consent_given_by).");
      if (!person && (input.person_name || input.consent_given_by || input.consent_notes)) throw invalid("Consent is only recorded for a photo of a person. Set shows_a_person to true.");
      if (!person && row.kind === "person" && row.visibility === "public") refuse("This photo is on the website, so its consent record can't be removed. Take it off the pages that use it first.");
      const next = { alt: input.description || row.alt, caption: input.caption ?? row.caption, kind: person ? "person" : "image", ...(person ? { consent } : {}) };
      const fields = parts([["Description", row.alt, next.alt], ["Caption", row.caption, next.caption], ["Shows a person", row.kind === "person", person], ["Person", old?.subjectName ?? "", person ? consent.subjectName : ""], ["Consent", old?.method ?? "", person ? consent.method : ""], ["Consent notes", old?.notes ?? "", person ? consent.notes : ""]]);
      if (!fields.length) refuse("The image says that already.");
      return { params: { id: row.id, ...next }, title: `Change the details of "${row.alt}"`, fields: [...fields, { label: "On the website", value: yes(row.visibility === "public") }] };
    },
    outcome: (row: { alt: string }) => `The details of "${row.alt}" were saved.`,
  },

  delete_image: {
    page: "Internship roles", title: "Delete an image", level: "typed", test: "refuse", repeat: "key",
    description: "Deletes an image from the library for good. An image a role, the careers page or a story uses can't be deleted until it's taken off there.", words: "media photo remove", methods: ["media.delete", "media.list"], params: { image_id: imageId }, required: ["image_id"],
    async plan(input, ctx) {
      const row = await imageFor(ctx, input.image_id);
      if (row.usedBy.length) refuse(`This image is used by ${row.usedBy.map(use => use.name).join(", ")}. Take it off there, and publish, first.`);
      return { params: { id: row.id }, detail: { alt: row.alt }, phrase: row.alt.slice(0, 60).trim(), title: `Delete the image "${row.alt}"`, fields: [{ label: "Image", value: row.alt }, ...(row.caption ? [{ label: "Caption", value: row.caption }] : []), ...(row.consent ? [{ label: "Shows", value: row.consent.subjectName }] : []), { label: "Used by", value: "Nothing" }], note: "The picture is removed for good." };
    },
    outcome: (_result, plan) => `The image "${plan.detail!.alt}" was deleted.`,
  },
};
