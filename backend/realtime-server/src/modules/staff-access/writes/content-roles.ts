import { planDeadlineExtension } from "../../programs/deadline";

import { MAX_ROLES, roleMediaRefs, PREREQUISITE_ICONS, ROLE_ART, ROLE_FORM_MODES, RoleContentError, changedRoleFields, normalizeRoleContent, rolePublishProblem, roleSlugProblem, slugifyRole } from "../../programs/role-content.mjs";
import { parseDuration, durationLabel } from "../../programs/schedule.mjs";
import { parseWindowPatch, resolveRoleWindow, storedWindow } from "../../programs/window";
import { invalid } from "../param-check";
import type { CardField, ChangeRule, FieldSpec, PlanContext } from "../write-rules";
import { anyOf, batchFor, beforeAfter, defined, differences, editFaq, editText, instant, int, removeQuestions, rolesFor, same, scheduleName, setQuestions, textChanges, when } from "./content-shared";
import { bool, id, listOf, missing, oneOf, plural, prose, refuse, str, text } from "./helpers";

/**
 * Internship roles, application windows and where batches go. Handlers read end to end:
 * modules/programs/programs.service.ts, program.configure (app/command-dispatcher.ts), and
 * program.extendDeadline, .setResultsShared, .createBatch and .setBatchRouting
 * (modules/communications/communications.service.ts).
 */
const PAGE = "Internship roles", roleId = id("role_id from get_roles_and_setup, such as software-engineer.");
const unit = oneOf(["hours", "days"]), amount = int(1, 720, "Up to 720 hours or 60 days.");
const nobody: CardField = { label: "Emails", value: "None" };
const roleFor = (ctx: PlanContext, role: string) => ctx.read("program.get", { id: role });
const notArchived = (role: any) => { if (role.status === "archived") refuse(`${role.name} is archived. Restore it with restore_role first.`); };
const content = (value: unknown): any => { try { return normalizeRoleContent(value); } catch (error) { if (error instanceof RoleContentError) throw invalid(error.message); throw error; } };
const NAMES = { ctaLabel: "button label", coverAlt: "cover image description", workAreas: "what interns work on", paidBenefits: "paid benefits", seo: "search", videoUrl: "video", githubLabel: "link field name" };
const statusName = (status: string) => status === "published" ? "Published" : status === "draft" ? "Draft" : "Archived";
const money = (role: { fee: number | null; stipend: number | null; payType: string }) => `Fee ${role.fee === null ? "not set" : `₹${role.fee}`}, ${role.payType === "commission" ? "commission only" : `stipend ${role.stipend === null ? "not set" : `₹${role.stipend} a month`}`}`;
const program = (ctx: PlanContext) => ctx.collection("settings").findOne({ _id: "program" }).then((row: any) => row ?? {});
const windowText = (enabled: boolean, window: { mode: string; opensAt: string | null; closesAt: string | null }, deadline: unknown) => !enabled ? "Not taking applications"
  : window.mode === "inherit" ? `Taking applications until the program's deadline (${deadline ? when(deadline) : "none set"})` : `${window.opensAt ? `Opens ${when(window.opensAt)}` : "Open"}, ${window.closesAt ? `closes ${when(window.closesAt)}` : "no deadline"}`;
/** Counted from the approval when the window is closed, so the card says so instead of a time that would keep moving. */
const extendedText = (plan: { reopened: boolean; deadline: string; amount: number; unit: string }) => plan.reopened ? `Open again for ${span(plan)}, counted from the moment you approve` : `Closes ${when(plan.deadline)}`;
const span = (plan: { amount: number; unit: string }) => plural(plan.amount, plan.unit.replace(/s$/, ""));
const MOVING = "The website shows this at once.";
/** Roles that start or are scheduled to take applications because the program itself is switched on or its deadline moves. `chosen` are on the card already. */
function alsoOpen(items: any[], config: any, deadline: unknown, at: number, chosen: readonly string[] = []) {
  const phase = (row: any, settings: any) => resolveRoleWindow({ ...row, window: row.windowConfig }, settings, at).phase;
  return items.filter(row => row.status === "published" && !chosen.includes(row.id) && !["open", "upcoming"].includes(phase(row, config)) && ["open", "upcoming"].includes(phase(row, { ...config, programEnabled: true, applicationDeadline: deadline })));
}
const opensField = (rows: any[]): CardField[] => rows.length ? [{ label: "Also takes applications then", value: rows.map(row => `${row.name}${row.windowConfig.mode === "custom" && row.windowConfig.closesAt ? `, until ${when(row.windowConfig.closesAt)}` : ""}`).join("\n") }] : [];
const strings = (about?: string): FieldSpec => anyOf(text(160), 20, about);

export const ROLE_CHANGES: Record<string, ChangeRule> = {
  create_role: {
    page: PAGE, title: "Create an internship role", level: "approve", test: "refuse", repeat: "key",
    description: "Creates an internship role as a closed draft, empty or copied from another role. Visitors see nothing until publish_role. Fill it in with edit_role_page and set_role_pay.",
    words: "new track program position", methods: ["program.create", "program.list"], params: { name: text(80), web_address: text(60, "The last part of its web address, such as sales-intern. Made from the name when left out."), copy_from_role_id: id("Start from this role's text (role_id).") }, required: ["name"],
    async plan(input, ctx) {
      const slug = input.web_address || slugifyRole(input.name), problem = roleSlugProblem(slug), { items } = await ctx.read("program.list");
      if (problem) throw invalid(problem);
      if (items.some((row: any) => row.id === slug)) refuse(`A role already uses the web address "${slug}". Choose another.`);
      if (items.length >= MAX_ROLES) refuse(`There are already ${MAX_ROLES} roles, which is the most.`);
      const [source] = input.copy_from_role_id ? await rolesFor(ctx, [input.copy_from_role_id], ["published", "draft", "archived"]) : [];
      return { params: { name: input.name, slug, ...(source ? { copyFrom: input.copy_from_role_id } : {}) }, title: `Create the role "${input.name}"`, fields: [{ label: "Web address", value: `/careers/intern/${slug}` }, { label: "Text", value: source ? `Copied from ${source}` : "Empty" }, { label: "Status", value: "Draft, closed for applications. Visitors don't see it." }] };
    },
    outcome: (row: { name: string; id: string }) => `The role "${row.name}" was created as a draft (${row.id}).`,
  },

  edit_role_page: {
    page: PAGE, title: "Change a role's page draft", level: "approve", test: "refuse", repeat: "key",
    description: "Changes the draft of a role's page: name, texts, lists, FAQ, search texts, form fields, pictures, AI screening notes. Only the parts you send change; a list replaces the old one. Visitors see it after publish_role.",
    words: "track program description benefits skills faq seo edit", methods: ["program.saveDraft", "program.get"],
    params: {
      role_id: roleId, name: text(80), subtitle: text(80), summary: text(280), description: prose(20_000, "The whole new description. Prefer description_changes."), description_changes: textChanges,
      benefits: strings(), paid_benefits: strings(), work_areas: strings(), skills: strings(),
      prerequisites: anyOf({ type: "object", fields: { title: text(80), text: text(240), icon: oneOf(PREREQUISITE_ICONS) }, required: ["title"] }, 12), set_questions: setQuestions, remove_questions: removeQuestions,
      labels: { type: "object", fields: { work_mode: text(60), schedule: text(60), certificate: text(60) } }, button_label: text(40), accent_color: text(7, "Such as #2583ff."), picture: oneOf(ROLE_ART), cover_image_id: { type: "text", max: 80, about: "From the lookup image_library. Empty for none." }, cover_description: text(200),
      search: { type: "object", fields: { title: text(70), description: text(160), keywords: anyOf(text(40), 15), applicant_countries: anyOf(text(56), 10) } },
      form: { type: "object", fields: { linkedin: oneOf(ROLE_FORM_MODES), github: oneOf(ROLE_FORM_MODES), video: oneOf(ROLE_FORM_MODES), link_field_name: text(60) } },
      screening_notes: prose(1000, "What the AI looks for in resumes. Staff only."),
    }, required: ["role_id"],
    async plan(input, ctx) {
      const role = await roleFor(ctx, input.role_id), old = role.draft, labels = input.labels ?? {}, search = input.search ?? {}, form = input.form ?? {};
      notArchived(role);
      const faq = editFaq(old.faq, input.set_questions, input.remove_questions), description = editText("Description", old.description, { whole: input.description, changes: input.description_changes });
      if (input.cover_image_id && !await ctx.collection("media").findOne({ _id: input.cover_image_id, deletedAt: { $exists: false } }, { projection: { _id: 1 } })) missing("There is no such image. Use an id from the lookup image_library.");
      const next = content({
        ...old, ...defined({ name: input.name || undefined, subtitle: input.subtitle, summary: input.summary, benefits: input.benefits, paidBenefits: input.paid_benefits, workAreas: input.work_areas, skills: input.skills, ctaLabel: input.button_label, accent: input.accent_color, art: input.picture, coverImageId: input.cover_image_id, coverAlt: input.cover_description }),
        description: description.text, faq: faq.faq, labels: { ...old.labels, ...defined({ workMode: labels.work_mode, schedule: labels.schedule, certificate: labels.certificate }) },
        prerequisites: input.prerequisites?.map((row: any) => ({ title: row.title, text: row.text ?? "", icon: row.icon ?? old.prerequisites.find((item: any) => item.title === row.title)?.icon })) ?? old.prerequisites,
        seo: { ...old.seo, ...defined({ title: search.title, description: search.description, keywords: search.keywords, applicantCountries: search.applicant_countries }) }, form: { ...old.form, ...defined({ linkedin: form.linkedin, github: form.github, videoUrl: form.video, githubLabel: form.link_field_name }) },
        screening: { focus: input.screening_notes ?? old.screening?.focus ?? "" },
      });
      // Older drafts can lack parts the portal fills in on every save; only what was asked for is a change.
      if (!changedRoleFields(content(old), next).length) refuse("That is what the draft says already.");
      const rest = (page: any) => ({ ...page, faq: null, description: null });
      return {
        params: { id: role.id, expectedVersion: role.version, draft: next }, detail: { name: role.name }, title: `Change the draft of ${role.name}`, fields: [...differences(rest(content(old)), rest(next), NAMES), ...description.fields, ...faq.fields],
        note: role.status === "published" ? "This saves the draft. Visitors see it only after it's published." : "This role isn't published, so visitors don't see it.",
      };
    },
    outcome: (_row, plan) => `The draft of ${plan.detail!.name} was saved. Visitors don't see it until it's published.`,
  },

  publish_role: {
    page: PAGE, title: "Publish a role's page", level: "approve", test: "refuse", repeat: "key",
    description: "Makes a role's draft public on the website, at once. It doesn't open applications; that is set_role_applications or open_roles.", words: "live website release track", methods: ["program.publish", "program.get"],
    params: { role_id: roleId, what_changed: text(500, "A note for staff.") }, required: ["role_id"],
    async plan(input, ctx) {
      const role = await roleFor(ctx, input.role_id), next = content(role.draft), problem = rolePublishProblem(next), first = !role.publishedRevision, pictures = [...new Set(roleMediaRefs(next))].length;
      notArchived(role);
      if (problem) refuse(problem.message);
      if (!first && !changedRoleFields(role.published, next).length) refuse(`Nothing has changed since revision ${role.publishedRevision}.`);
      return {
        params: { id: role.id, expectedVersion: role.version, note: input.what_changed ?? "" }, title: `Publish ${next.name}`,
        fields: [{ label: "Now", value: first ? "Never published" : `Revision ${role.publishedRevision}` }, { label: "Becomes", value: `Revision ${role.publishedRevision + 1}, public at /careers/intern/${role.id}` }, ...(first ? differences({}, next, NAMES).map(field => ({ ...field, value: field.value.replace(/^\(empty\) → |^None → /, "") })) : differences(role.published, next, NAMES)), ...(pictures ? [{ label: "Pictures", value: `${plural(pictures, "picture")} on the page, public with it` }] : []), ...(input.what_changed ? [{ label: "Note", value: input.what_changed }] : []), nobody],
        ...(first ? { note: "It stays closed for applications until someone opens it." } : {}),
      };
    },
    outcome: (row: { name: string; publishedRevision: number }) => `${row.name} is live as revision ${row.publishedRevision}.`,
  },

  discard_role_changes: {
    page: PAGE, title: "Discard a role's draft changes", level: "approve", test: "refuse", repeat: "key",
    description: "Throws away a role's unpublished changes, so the draft matches the website again. It can't be undone.", words: "revert undo reset track", methods: ["program.discardDraft", "program.get"], params: { role_id: roleId }, required: ["role_id"],
    async plan(input, ctx) {
      const role = await roleFor(ctx, input.role_id);
      notArchived(role);
      if (!role.published) refuse("This role has never been published, so there is nothing to go back to.");
      if (!role.hasUnpublishedChanges) refuse(`${role.name} has no unpublished changes.`);
      return { params: { id: role.id, expectedVersion: role.version }, detail: { name: role.name }, title: `Discard the unpublished changes to ${role.name}`, fields: differences(role.draft, role.published, NAMES), note: "The website stays as it is. The discarded text can't be brought back." };
    },
    outcome: (_row, plan) => `The unpublished changes to ${plan.detail!.name} were discarded.`,
  },

  restore_role_revision: {
    page: PAGE, title: "Bring back an earlier version of a role", level: "approve", test: "refuse", repeat: "key",
    description: "Puts an earlier published revision of a role's page into its draft, replacing what the draft says now. Visitors see it after publish_role.", words: "revert rollback history track", methods: ["program.restore", "program.get"],
    params: { role_id: roleId, revision: int(1, 100_000, "The revision number, from the lookup role_history.") }, required: ["role_id", "revision"],
    async plan(input, ctx) {
      const role = await roleFor(ctx, input.role_id);
      notArchived(role);
      const saved = await ctx.collection("program_revisions").findOne({ _id: `${role.id}:${input.revision}` }) ?? missing(`${role.name} has no revision ${input.revision}.`), fields = differences(role.draft, saved.content, NAMES);
      if (!fields.length) refuse(`The draft is the same as revision ${input.revision} already.`);
      return { params: { id: role.id, expectedVersion: role.version, revision: input.revision }, detail: { name: role.name }, title: `Bring back revision ${input.revision} of ${role.name}`, fields, note: `${role.hasUnpublishedChanges ? "The draft has unpublished changes, and they will be lost. " : ""}Visitors see it only after it's published.` };
    },
    outcome: (_row, plan) => `Revision ${plan.params.revision} of ${plan.detail!.name} is in the draft. Publish it to put it on the website.`,
  },

  archive_role: {
    page: PAGE, title: "Archive a role", level: "approve", test: "refuse", repeat: "key",
    description: "Takes a role off the website and closes its applications. Its applicants and interns stay. restore_role brings it back, closed.", words: "retire remove hide track", methods: ["program.archive", "program.get"], params: { role_id: roleId }, required: ["role_id"],
    async plan(input, ctx) {
      const role = await roleFor(ctx, input.role_id);
      if (role.status === "archived") refuse("This role is archived already.");
      return { params: { id: role.id, expectedVersion: role.version }, title: `Archive ${role.name}`, fields: [{ label: "Now", value: `${statusName(role.status)}, ${role.enabled ? "taking applications" : "closed for applications"}` }, { label: "Becomes", value: "Archived: off the website and closed for applications" }, { label: "Stay as they are", value: `${plural(role.applications, "application")} and ${plural(role.interns, "active intern")}` }, nobody] };
    },
    outcome: (row: { name: string }) => `${row.name} is archived.`,
  },

  restore_role: {
    page: PAGE, title: "Restore an archived role", level: "approve", test: "refuse", repeat: "key",
    description: "Brings an archived role back. If it was published, it is on the website again at once. Applications stay closed until someone opens them.", words: "unarchive bring back track", methods: ["program.unarchive", "program.get"], params: { role_id: roleId }, required: ["role_id"],
    async plan(input, ctx) {
      const role = await roleFor(ctx, input.role_id);
      if (role.status !== "archived") refuse("This role isn't archived.");
      return { params: { id: role.id, expectedVersion: role.version }, title: `Restore ${role.name}`, fields: [{ label: "Now", value: "Archived" }, { label: "Becomes", value: role.publishedRevision ? "On the website again, closed for applications" : "Draft, closed for applications" }, nobody] };
    },
    outcome: (row: { name: string; status: string }) => `${row.name} is back as ${row.status === "published" ? "a published role" : "a draft"}, closed for applications.`,
  },

  delete_role: {
    page: PAGE, title: "Delete a role that was never published", level: "typed", test: "refuse", repeat: "key",
    description: "Deletes a draft role for good. A role that was published, or has any application, can only be archived. Admins only.", words: "remove track", methods: ["program.delete", "program.get"], params: { role_id: roleId }, required: ["role_id"],
    async plan(input, ctx) {
      const role = await roleFor(ctx, input.role_id);
      if (role.publishedRevision || role.id === "software-engineer") refuse("A role that has been published can't be deleted. Archive it instead.");
      if (await ctx.collection("applications").countDocuments({ programId: role.id })) refuse("This role has applications (test ones count too), so it can't be deleted. Archive it instead.");
      return { params: { id: role.id }, detail: { name: role.name }, phrase: role.name, title: `Delete the role "${role.name}"`, fields: [{ label: "Status", value: `${statusName(role.status)}, never published` }, { label: "Summary", value: role.draft.summary || "(empty)" }], note: "Its page text is removed for good." };
    },
    outcome: (_result, plan) => `The role "${plan.detail!.name}" was deleted.`,
  },

  reorder_roles: {
    page: PAGE, title: "Change the order of the roles", level: "approve", test: "refuse", repeat: "key",
    description: "Changes the order in which roles appear on the careers page and in the dashboard. Give the roles that should come first; the others follow in the order they have now.", words: "sort move first position track", methods: ["program.reorder", "program.list"],
    params: { role_ids: listOf({ type: "id" }, MAX_ROLES, "role_id of each role, first to last.") }, required: ["role_ids"],
    async plan(input, ctx) {
      const items: { id: string; name: string }[] = (await ctx.read("program.list")).items, first = input.role_ids.map((role: string) => items.find(row => row.id === role) ?? missing(`There is no role ${role}.`)), next = [...first, ...items.filter(row => !first.includes(row))];
      if (same(items.map(row => row.id), next.map(row => row.id))) refuse("The roles are in that order already.");
      const list = (rows: typeof items) => rows.map((row, index) => `${index + 1}. ${row.name}`).join("\n");
      return { params: { ids: next.map(row => row.id) }, title: "Change the order of the roles", fields: [{ label: "Now", value: list(items) }, { label: "Becomes", value: list(next) }], note: MOVING };
    },
    outcome: () => "The roles are in the new order.",
  },

  set_role_pay: {
    page: PAGE, title: "Set a role's fee and stipend", level: "approve", test: "refuse", repeat: "key",
    description: "Sets a role's program fee and monthly stipend in rupees, or makes it commission only. Only what you send changes, and it applies at once. Use the amounts the person gave; never suggest them.",
    words: "price money salary paid free commission track", methods: ["program.configure", "program.get"],
    params: { role_id: roleId, fee_inr: int(0, 10_000_000), stipend_inr: int(0, 10_000_000, "A month."), pay_type: oneOf(["stipend", "commission"], "commission means no fixed stipend.") }, required: ["role_id"],
    async plan(input, ctx) {
      const role = await roleFor(ctx, input.role_id), payType = input.pay_type ?? (input.stipend_inr ? "stipend" : role.payType);
      notArchived(role);
      if (payType === "commission" && input.stipend_inr) throw invalid("A commission-based role has no fixed stipend.");
      const next = { fee: input.fee_inr ?? role.fee, stipend: payType === "commission" ? 0 : input.stipend_inr ?? role.stipend, payType };
      if (next.fee === null || next.stipend === null) throw invalid(`${role.name} has no ${next.fee === null ? "fee" : "stipend"} yet. Ask the person for it, and send both.`);
      if (money(role) === money(next)) refuse(`${role.name} is set up like that already.`);
      return { params: { programId: role.id, ...next, enabled: role.enabled }, title: `Set the fee and stipend of ${role.name}`, fields: [{ label: "Now", value: money(role) }, { label: "Becomes", value: money(next) }, nobody], note: role.status === "published" ? MOVING : "This role isn't published, so visitors don't see it yet." };
    },
    outcome: (row: { name: string; fee: number; stipend: number; payType: string }) => `${row.name}: ${money(row)}.`,
  },

  set_role_terms: {
    page: PAGE, title: "Set a role's length and schedules", level: "approve", test: "refuse", repeat: "key",
    description: "Sets how long a role's internship runs and whether it offers full-time, part-time or both. It applies at once to new applications and offers; offers already sent stay.", words: "duration months weeks track", methods: ["program.setTerms", "program.get"],
    params: { role_id: roleId, duration: text(40, "Such as 3 months, 6 weeks or 45 days."), use_program_duration: bool("true to use the program's default length."), schedules: { type: "enumList", values: ["full_time", "part_time"], max: 2, about: "The ones it offers." } }, required: ["role_id"],
    async plan(input, ctx) {
      const role = await roleFor(ctx, input.role_id), spec = input.duration ? parseDuration(input.duration) : null;
      notArchived(role);
      if (input.duration && (!spec || input.use_program_duration)) throw invalid("Give a duration such as \"3 months\", or set use_program_duration to true, not both.");
      const duration = spec ? durationLabel(spec) : input.use_program_duration ? "" : role.terms.duration ?? "", wanted = [...new Set<string>(input.schedules ?? role.terms.schedules)], schedules = wanted.length === 2 ? [] : wanted;
      const line = (length: string | null, offered: string[]) => [length || "The program's default length", offered.map(scheduleName).join(", ") || "full-time and part-time"].join(", ");
      const now = line(role.terms.duration, role.terms.schedules), next = line(duration, schedules);
      if (now === next) refuse(`${role.name} is set up like that already.`);
      return { params: { id: role.id, duration, schedules }, title: `Set the length and schedules of ${role.name}`, fields: [{ label: "Now", value: now }, { label: "Becomes", value: next }, nobody], note: "It applies to new applications and offers. Offers already sent stay as they are." };
    },
    outcome: (row: { name: string; terms: { duration: string | null } }) => `${row.name} was updated.`,
  },

  set_role_applications: {
    page: PAGE, title: "Open or close one role's applications", level: "approve", test: "refuse", repeat: "key",
    description: "Opens or closes applications for one role, and sets its own opening time and deadline or makes it follow the program's deadline. It applies on the website at once. To open several roles together use open_roles.",
    words: "window deadline enable disable start stop track", methods: ["program.setWindow", "program.get"],
    params: { role_id: roleId, take_applications: bool(), follow_program_deadline: bool("true to use the program's deadline instead of its own."), opens_at: instant("Leave out to open at once."), closes_at: instant("The deadline."), no_deadline: bool("true for its own window with no deadline.") }, required: ["role_id", "take_applications"],
    async plan(input, ctx) {
      const role = await roleFor(ctx, input.role_id), config = await program(ctx), old = storedWindow({ window: role.windowConfig }), own = input.opens_at !== undefined || input.closes_at !== undefined || input.no_deadline === true;
      notArchived(role);
      if (input.take_applications && role.status === "draft") refuse(`Publish ${role.name} before opening it.`);
      if (input.take_applications && role.fee === null) refuse(`Set the fee and stipend of ${role.name} before opening it.`);
      if (own && input.follow_program_deadline) throw invalid("Either follow the program's deadline or give the role its own times, not both.");
      if (input.closes_at && input.no_deadline) throw invalid("Give a deadline or no_deadline, not both.");
      const patch = input.follow_program_deadline ? { mode: "inherit" } : own ? { mode: "custom", opensAt: input.opens_at ?? null, closesAt: input.no_deadline ? null : input.closes_at ?? old.closesAt } : { mode: old.mode, opensAt: old.opensAt, closesAt: old.closesAt };
      const next = parseWindowPatch(patch, old, ctx.now.getTime());
      if (input.take_applications && next.closesAt && Date.parse(next.closesAt) <= ctx.now.getTime()) refuse(`The deadline of ${role.name} has passed (${when(next.closesAt)}). Give a new closes_at, or use extend_role_applications.`);
      const deadline = config.applicationDeadline, now = windowText(role.enabled, old, deadline), becomes = windowText(input.take_applications, next, deadline);
      if (role.enabled === input.take_applications && same([old.mode, old.opensAt, old.closesAt], [next.mode, next.opensAt, next.closesAt])) refuse(`${role.name} is set up like that already.`);
      const shut = resolveRoleWindow({ status: "published", enabled: true, window: next }, config, ctx.now.getTime()).phase;
      return {
        params: { id: role.id, expectedVersion: role.version, enabled: input.take_applications, ...patch }, title: `${input.take_applications ? role.enabled ? "Change the applications of" : "Open applications for" : "Close applications for"} ${role.name}`, detail: { becomes },
        fields: [{ label: "Now", value: now }, { label: "Becomes", value: becomes }, nobody],
        note: input.take_applications && config.programEnabled !== true ? "The program's own switch is off, so nobody can apply until that is on too. open_roles turns both on." : input.take_applications && shut === "closed" ? "The program's deadline has passed, so nobody can apply until it is extended." : MOVING,
      };
    },
    outcome: (row: { name: string }, plan) => `${row.name}: ${plan.detail!.becomes}.`,
  },

  extend_role_applications: {
    page: PAGE, title: "Extend one role's deadline", level: "approve", test: "refuse", repeat: "key",
    description: "Gives one role's applications more hours or days. A closed role opens again, counted from the approval. The role then has its own deadline, and the website says it was extended. For the whole program use extend_program_applications.",
    words: "reopen longer window track", methods: ["program.extendWindow", "program.get"], params: { role_id: roleId, amount, unit }, required: ["role_id", "amount", "unit"],
    async plan(input, ctx) {
      const role = await roleFor(ctx, input.role_id), config = await program(ctx), old = storedWindow({ window: role.windowConfig });
      notArchived(role);
      if (role.status === "draft") refuse(`Publish ${role.name} before opening it.`);
      if (role.fee === null) refuse(`Set the fee and stipend of ${role.name} before opening it.`);
      const deadline = old.mode === "custom" ? old.closesAt : config.applicationDeadline ?? null;
      if (role.enabled && !deadline) refuse(`${role.name} is open with no deadline, so there is nothing to extend.`);
      const next = planDeadlineExtension(deadline, input.amount, input.unit, ctx.now.getTime(), role.enabled);
      return {
        params: { id: role.id, expectedVersion: role.version, amount: input.amount, unit: input.unit }, title: `${next.reopened ? "Reopen" : "Extend"} ${role.name} ${next.reopened ? "for" : "by"} ${span(next)}`,
        fields: [{ label: "Now", value: next.reopened && role.enabled ? `Closed since ${when(deadline)}` : windowText(role.enabled, old, config.applicationDeadline) }, { label: "Becomes", value: extendedText(next) }, nobody],
        note: config.programEnabled === true ? MOVING : "The program's own switch is off, so nobody can apply until that is on too.",
      };
    },
    outcome: (row: { name: string; windowConfig: { closesAt: string } }) => `${row.name} takes applications until ${when(row.windowConfig.closesAt)}.`,
  },

  open_roles: {
    page: PAGE, title: "Open several roles for applications", level: "approve", test: "refuse", repeat: "key",
    description: "Opens one or more roles for applications with one shared deadline, now or at a set time, and turns the whole program on if it was off. Staff get a dashboard notification.", words: "launch start intake tracks window", methods: ["program.launch", "program.list"],
    params: { role_ids: listOf({ type: "id" }, MAX_ROLES, "role_id of each role."), opens_at: instant("Leave out to open at once."), closes_at: instant("The deadline.") }, required: ["role_ids", "closes_at"],
    async plan(input, ctx) {
      const items: any[] = (await ctx.read("program.list")).items, config = await program(ctx), rows = input.role_ids.map((role: string) => items.find(row => row.id === role) ?? missing(`There is no role ${role}.`));
      for (const row of rows) {
        notArchived(row);
        if (row.status === "draft") refuse(`Publish ${row.name} before opening it.`);
        if (row.fee === null) refuse(`Set the fee and stipend of ${row.name} before opening it.`);
      }
      const next = parseWindowPatch({ mode: "custom", opensAt: input.opens_at, closesAt: input.closes_at }, storedWindow(null), ctx.now.getTime()), off = config.programEnabled !== true;
      if (off && ctx.actor.staffRole !== "admin") refuse("The internship program is switched off. Ask an admin to open these roles.");
      return {
        params: { ids: input.role_ids, opensAt: input.opens_at ?? null, closesAt: input.closes_at }, title: `${next.opensAt ? "Schedule" : "Open"} ${plural(rows.length, "role")} for applications`, detail: { names: rows.map((row: any) => row.name).join(", "), window: windowText(true, next, null) },
        fields: [{ label: "Now", value: rows.map((row: any) => `${row.name}: ${windowText(row.enabled, storedWindow({ window: row.windowConfig }), config.applicationDeadline)}`).join("\n") }, { label: "Becomes", value: windowText(true, next, null) }, ...(off ? [{ label: "Also", value: "The internship program is switched on" }, ...opensField(alsoOpen(items, config, config.applicationDeadline, ctx.now.getTime(), input.role_ids))] : []), { label: "Notifications", value: "1 in the staff dashboard. No email." }], note: MOVING,
      };
    },
    outcome: (_result, plan) => `${plan.detail!.names}: ${plan.detail!.window}.`,
  },

  extend_program_applications: {
    page: "Settings", title: "Extend the program's application deadline", level: "approve", test: "refuse", repeat: "key",
    description: "Gives the whole program more hours or days for applications. If it is closed it opens again, counted from the approval. Roles with their own deadline keep it. The website shows an extension banner and staff get a dashboard notification.",
    words: "reopen longer window intake", methods: ["program.extendDeadline"], params: { amount, unit }, required: ["amount", "unit"],
    async plan(input, ctx) {
      const config = await program(ctx), next = planDeadlineExtension(config.applicationDeadline, input.amount, input.unit, ctx.now.getTime(), config.programEnabled === true);
      const items: any[] = (await ctx.read("program.list")).items, opens = alsoOpen(items, config, next.deadline, ctx.now.getTime());
      const own = items.filter((row: any) => row.status === "published" && row.windowConfig.mode === "custom" && !opens.includes(row)).map((row: any) => row.name);
      return {
        params: { amount: input.amount, unit: input.unit }, title: `${next.reopened ? "Reopen applications for" : "Extend applications by"} ${span(next)}`,
        fields: [{ label: "Now", value: `${next.reopened ? "Closed" : "Open"}. Deadline: ${config.applicationDeadline ? when(config.applicationDeadline) : "none"}` }, { label: "Becomes", value: extendedText(next) }, ...(config.programEnabled === true ? [] : [{ label: "Also", value: "The internship program is switched on" }]), ...opensField(opens), ...(config.resultsSharedAt ? [{ label: "Also cleared", value: "The \"results have been shared\" line on the careers page" }] : []), { label: "Notifications", value: "1 in the staff dashboard. No email." }],
        note: `${MOVING}${own.length ? ` These roles have their own deadline and don't change: ${own.join(", ")}.` : ""}`,
      };
    },
    outcome: (result: { applicationDeadline: string }) => `Applications are open until ${when(result.applicationDeadline)}.`,
  },

  mark_results_shared: {
    page: "Settings", title: "Say that results have been shared", level: "approve", test: "refuse", repeat: "key",
    description: "Makes the careers page say that results have been shared, or go back to saying applications are being reviewed. It emails nobody and changes no application.", words: "announce results published careers", methods: ["program.setResultsShared"], params: { shared: bool() }, required: ["shared"],
    async plan(input, ctx) {
      const before = str((await program(ctx)).resultsSharedAt), line = (shared: boolean) => shared ? "Results have been shared" : "We're reviewing applications";
      if (Boolean(before) === input.shared) refuse(`The careers page says "${line(input.shared)}" already.`);
      return { params: { shared: input.shared }, title: input.shared ? "Say that results have been shared" : "Stop saying that results have been shared", fields: [{ label: "Careers page now", value: before ? `${line(true)} (${when(before)})` : line(false) }, { label: "Becomes", value: line(input.shared) }, nobody], note: "Visitors see this while applications are closed." };
    },
    outcome: (result: { resultsSharedAt: string | null }) => result.resultsSharedAt ? "The careers page now says results have been shared." : "The careers page is back to saying applications are being reviewed.",
  },

  create_batch: {
    page: "Settings", title: "Create a batch", level: "approve", test: "refuse", repeat: "key",
    description: "Creates an empty batch that can then be chosen for new applications, new joiners and moves. It moves nobody. A batch can't be deleted afterwards.", words: "new cohort intake", methods: ["program.createBatch", "program.batches"], params: { name: text(60, "Such as Batch 3.") }, required: ["name"],
    async plan(input, ctx) {
      const { batches } = await ctx.read("program.batches"), taken = batches.find((row: { name: string }) => row.name.toLowerCase() === input.name.toLowerCase());
      if (taken) refuse(`There is already a batch called "${taken.name}".`);
      if (input.name.toLowerCase() === "all") throw invalid("A batch can't be called \"All\".");
      return { params: { name: input.name }, title: `Create ${input.name}`, fields: [{ label: "New batch", value: `${input.name}, with nobody in it` }, { label: "Batches now", value: batches.map((row: { name: string }) => row.name).join(", ") }], note: "New applications keep going where they go now. A batch can't be deleted." };
    },
    outcome: (result: { name: string }) => `${result.name} was created.`,
  },

  set_batch_routing: {
    page: "Settings", title: "Choose where new people go", level: "approve", test: "refuse", repeat: "key",
    description: "Chooses the batch new applications are put in, and the batch people go to when they join. Nobody who is already in a batch moves; for that use move_people_to_batch.", words: "intake cohort current joining default batch", methods: ["program.setBatchRouting", "program.batches"],
    params: { new_applications_batch: text(120), joining_batch: text(120), keep_batch_when_joining: bool("true so people who join stay in the batch they applied in.") },
    async plan(input, ctx) {
      if (input.joining_batch && input.keep_batch_when_joining) throw invalid("Name a joining batch or keep the one they applied in, not both.");
      const { current, joining } = await ctx.read("program.batches"), intake = input.new_applications_batch ? await batchFor(ctx, input.new_applications_batch) : current, next = input.joining_batch ? await batchFor(ctx, input.joining_batch) : input.keep_batch_when_joining ? null : joining;
      if (intake === current && next === joining) refuse("That is where people go already.");
      const stay = "The batch they applied in";
      return {
        params: { ...(intake === current ? {} : { intake }), ...(next === joining ? {} : { joining: next }) }, title: "Change where new people go", detail: { intake, joining: next },
        fields: [...(intake === current ? [] : beforeAfter("New applications go to", current, intake)), ...(next === joining ? [] : beforeAfter("People who join go to", joining ?? stay, next ?? stay))], note: "Nobody who is already in a batch moves.",
      };
    },
    outcome: (result: { intake: string; joining: string | null }) => `New applications go to ${result.intake}. People who join ${result.joining ? `go to ${result.joining}` : "stay in the batch they applied in"}.`,
  },
};
