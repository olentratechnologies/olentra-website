import { DomainError } from "../../../shared/errors";
import { applicationInviteSubject, isInviteExpiryDays, renderApplicationInviteEmail } from "../../email-templates/application-invite-email.mjs";
import { emailDefinition } from "../../email-templates/automated-templates";
import { batchOf } from "../../programs/batches";
import { inviteStatus } from "../../invites/applicant-invites";
import { invalid } from "../param-check";
import type { CardField, ChangeRule, Person, PlanContext } from "../write-rules";
import { batchFor, beforeAfter, editText, int, rolesFor, schedule, scheduleName, skippedNote, textChanges, when } from "./content-shared";
import { applicationId, applicationIds, applicationsFor, bool, id, listOf, missing, peopleOf, plural, prose, refuse, str, tally, testMode, text, who } from "./helpers";

/**
 * Messages, announcements, custom emails, invites and email templates. Handlers read end to end:
 * modules/communications/communications.service.ts, modules/templates/*.ts, modules/invites/applicant-invites.ts,
 * modules/email-log/email-log.ts and email.retry (app/command-dispatcher.ts).
 */
const EMAILS = "Custom email", MOST = 500, WEEK = 7 * 86_400_000;
const STATUSES = ["Applied", "Under Review", "Shortlisted", "Selected", "Joined", "Rejected", "Declined", "Withdrawn"] as const;
const subject = text(160, "The subject line."), message = prose(20_000, "The whole text, exactly as it should arrive, greeting included.");

/** Custom email sends the text as it is typed: nothing fills in a placeholder. */
function plainEmail(input: Record<string, any>, count: number): CardField[] {
  const placeholder = `${input.subject}\n${input.message}`.match(/\{\w+\}/)?.[0];
  if (placeholder) throw invalid(`${placeholder} would arrive as it is, because this email isn't filled in per person. Write it without placeholders.`);
  return [{ label: "Subject", value: input.subject }, { label: "Message", value: input.message }, { label: "Emails", value: `${plural(count, "email")}, right away. Everyone gets their own copy and can't see who else did.` }];
}
const emailParams = (input: Record<string, any>, to: string[]) => ({ format: "text", subject: input.subject, body: input.message, recipients: to });
const emailOutcome = (result: { total: number }) => `${plural(result.total, "email")} queued. Ask for the latest custom email to see how delivery went.`;

/** The words of the invitation, from the same template that sends it. */
const inviteText = (programName: string) => renderApplicationInviteEmail({ name: "", inviteUrl: "https://example.com", expiresAt: "", programName })
  .replace(/^[\s\S]*?(?=Hello,)/, "").replace(/<(br|\/p|\/div|\/tr|\/td)\b[^>]*>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
const validDays = int(3, 30, "How long the link works: 3, 7, 14 or 30 days.");
const daysOf = (value: number) => isInviteExpiryDays(value) ? value : (() => { throw invalid("\"valid_days\" must be 3, 7, 14 or 30."); })();

const automated = async (ctx: PlanContext, emailId: string) => (await ctx.read("automatedEmail.list")).find((row: { id: string }) => row.id === emailId) ?? missing(`There is no automated email "${emailId}". Use an id from the lookup automated_emails.`);

export const MESSAGE_CHANGES: Record<string, ChangeRule> = {
  send_portal_message: {
    page: "Applications", title: "Send a message in the portal", level: "approve", test: "people", repeat: "key",
    description: "Sends one person a message in their portal, with a portal notification. No email goes out. To email someone use email_people.",
    words: "write reply intern candidate chat", methods: ["message.send", "message.list"],
    params: { application_id: applicationId, subject: text(140), message: prose(3000) }, required: ["application_id", "subject", "message"],
    async plan(input, ctx) {
      // The portal decides whose conversations this role may open.
      await ctx.read("message.list", { applicationId: input.application_id, pageSize: 1 });
      const [row] = await applicationsFor(ctx, [input.application_id]), people = peopleOf([row!]);
      return {
        params: { applicationId: row!.id, subject: input.subject, body: input.message }, people, title: `Message ${row!.name} in the portal`,
        fields: [who(people), { label: "Subject", value: input.subject }, { label: "Message", value: input.message }, { label: "Notifications", value: "1 in their portal. No email." }],
        ...(["Selected", "Joined"].includes(row!.status) ? {} : { note: `They are at ${row!.status}, and the portal opens at Selected, so they can't read it yet.` }),
      };
    },
    outcome: () => "The message was sent. It is in their portal.",
  },

  send_announcement: {
    page: "Dashboard", title: "Send an announcement to interns", level: "typed", test: "scoped", repeat: "key",
    description: "Posts an announcement to the portal notifications of all interns, or of one role's interns. No email goes out, and it can't be taken back. In Test mode it goes to all test interns.",
    words: "notify everyone broadcast news update", methods: ["announcement.send"],
    params: { role_id: id("Only this role's interns (role_id from get_roles_and_setup). Leave out for everyone."), subject: text(140), message: prose(3000) }, required: ["subject", "message"],
    async plan(input, ctx) {
      const test = ctx.scope === "test", [role] = input.role_id ? await rolesFor(ctx, [input.role_id], ["published", "archived"]) : [];
      const count = await ctx.collection("applications").countDocuments({ status: "Joined", ...(test ? { test: true } : { test: { $ne: true }, ...(role ? { programId: input.role_id } : {}) }) });
      if (!count) refuse("Nobody would get it: no intern in that group has joined.");
      const audience = test ? "All test interns" : role ? `${role} interns` : "All interns";
      return {
        params: { subject: input.subject, message: input.message, audience: input.role_id ?? "all-interns", ...testMode(ctx) }, title: `Announce to ${role && !test ? audience : audience.toLowerCase()}`, phrase: audience, detail: { count },
        fields: [{ label: "Who sees it", value: `${audience}, ${count} now` }, { label: "Subject", value: input.subject }, { label: "Message", value: input.message }, { label: "Notifications", value: `${count} in the portal. No email.` }, ...(test ? [] : [{ label: "Also seen by", value: "Anyone who joins later, interns who left but are still at Joined, and test accounts" }])],
        note: "It can't be edited or taken back.",
      };
    },
    outcome: (_result, plan) => `The announcement was posted to ${plural(plan.detail!.count, "intern")}.`,
  },

  mark_notifications_read: {
    page: "Notifications", title: "Mark my notifications as read", level: "now", test: "refuse", repeat: "key",
    description: "Marks your own dashboard notifications as read. Nobody else's change.", words: "clear unread alerts bell",
    methods: ["notification.markRead", "notification.list"],
    params: { notification_ids: listOf({ type: "id" }, 100, "The id of each one, from the lookup notifications.") }, required: ["notification_ids"],
    async plan(input, ctx) {
      const wanted = new Set<string>(input.notification_ids), found: { id: string; title: string; unread: boolean }[] = [];
      for (let page = 1, more = true; more && page <= 10 && found.length < wanted.size; page++) {
        const { items, total } = await ctx.read("notification.list", { page, pageSize: 100 });
        found.push(...items.filter((row: { id: string }) => wanted.has(row.id)));
        more = page * 100 < total;
      }
      if (found.length < wanted.size) missing("Some of these aren't among your latest notifications. Look them up again.");
      const unread = found.filter(row => row.unread);
      if (!unread.length) refuse("They are all read already.");
      const titles = unread.map(row => row.title);
      return { params: { ids: unread.map(row => row.id) }, title: `Mark ${plural(unread.length, "notification")} as read`, fields: [{ label: "Notifications", value: titles.join("\n") }], detail: { titles } };
    },
    outcome: (_result, plan) => `Marked as read: ${plan.detail!.titles.join("; ")}. ${plan.detail!.titles.length === 1 ? "It was" : "They were"} unread before.`,
  },

  email_people: {
    page: EMAILS, title: "Email named people", level: "approve", test: "people", repeat: "key",
    description: "Emails the people you name, applicants by application_id or anyone by address, with a text you write. Each gets their own copy. For a whole batch, role or status use email_group.",
    words: "send custom email write contact applicant intern", methods: ["customEmail.send"],
    params: { application_ids: applicationIds, email_addresses: listOf({ type: "email" }, 100, "People who aren't applicants, or whose address the person gave."), subject, message }, required: ["subject", "message"],
    async plan(input, ctx) {
      const addresses: string[] = input.email_addresses ?? [];
      if (!input.application_ids && !addresses.length) throw invalid("Say who to email: application_ids, email_addresses or both.");
      if (addresses.length && ctx.scope === "test") throw new DomainError("TEST_SCOPE", "In Test mode, name test accounts by application_id.");
      const rows = input.application_ids ? await applicationsFor(ctx, input.application_ids) : [], without = rows.find(row => !row.email);
      if (without) refuse(`${without.name} has no email address.`);
      if (addresses.length && await ctx.collection("applications").findOne({ email: { $in: addresses }, test: true }, { projection: { _id: 1 } })) throw new DomainError("TEST_SCOPE", "One of these addresses belongs to a test account. Test accounts are emailed in Test mode.");
      const people = peopleOf(rows), to = [...new Set([...rows.map(row => row.email.toLowerCase()), ...addresses])], others = addresses.filter(email => !rows.some(row => row.email.toLowerCase() === email));
      return {
        params: emailParams(input, to), people, title: to.length === 1 ? `Email ${rows[0]?.name ?? to[0]}` : `Email ${to.length} people`,
        fields: [...(rows.length ? [who(people)] : []), ...(others.length ? [{ label: rows.length ? "Also to" : "To", value: others.join(", ") }] : []), ...plainEmail(input, to.length)],
      };
    },
    outcome: emailOutcome,
  },

  email_group: {
    page: EMAILS, title: "Email a whole batch or role", level: "typed", test: "people", repeat: "key",
    description: "Emails everyone in a batch or role who is at the statuses you name, up to 500 people, with a text you write. Interns who dropped out are left out. For named people use email_people.",
    words: "send custom email everyone all batch audience mass bulk", methods: ["customEmail.send"],
    params: { batch: text(120, "For example Batch 1."), role_id: id("role_id from get_roles_and_setup."), schedule: schedule(), statuses: { type: "enumList", values: STATUSES, max: 8, about: "Application statuses. Joined means interns." }, subject, message }, required: ["statuses", "subject", "message"],
    async plan(input, ctx) {
      if (!input.batch && !input.role_id) throw invalid("Name a batch, a role or both.");
      if (!input.statuses.length) throw invalid("Name at least one status.");
      const batch = input.batch ? await batchFor(ctx, input.batch) : "", [role = ""] = input.role_id ? await rolesFor(ctx, [input.role_id], ["published", "draft", "archived"]) : [];
      const statuses = [...new Set<string>(input.statuses)];
      const rows = await ctx.collection("applications").find({ status: { $in: statuses }, test: ctx.scope === "test" ? true : { $ne: true }, ...(input.role_id ? { programId: input.role_id } : {}), ...(input.schedule ? { schedule: input.schedule } : {}) }, { projection: { name: 1, email: 1, status: 1, batch: 1 } }).sort({ name: 1, _id: 1 }).toArray();
      const interns = new Map<string, any>((await ctx.collection("interns").find({ applicationId: { $in: rows.map((row: any) => row._id) } }, { projection: { applicationId: 1, batch: 1, status: 1 } }).toArray()).map((row: any) => [row.applicationId, row]));
      const chosen = rows.filter((row: any) => str(row.email) && interns.get(row._id)?.status !== "Dropped" && (!batch || batchOf(row, interns.get(row._id)) === batch));
      const people: Person[] = chosen.map((row: any) => ({ id: row._id, name: str(row.name) || "Unnamed applicant", email: str(row.email) })), to = [...new Set(people.map(person => person.email!.toLowerCase()))];
      if (!to.length) refuse("Nobody matches that group.");
      if (to.length > MOST) refuse(`That is ${to.length} people, and one email goes to at most ${MOST}. Narrow it by role, schedule or status.`);
      const audience = [batch, role, input.schedule && scheduleName(input.schedule)].filter(Boolean).join(", ");
      return {
        params: emailParams(input, to), people, title: `Email ${plural(to.length, "person", "people")} in ${audience}`, phrase: batch || role,
        fields: [{ label: "Group", value: `${audience}: ${tally(chosen.map((row: any) => row.status))}` }, who(people), ...plainEmail(input, to.length)],
      };
    },
    outcome: emailOutcome,
  },

  email_application_invites: {
    page: EMAILS, title: "Email invitations to apply", level: "approve", test: "refuse", repeat: "key",
    description: "Emails people a personal, single-use link to apply, which works even while applications are closed. Anyone who already applied is skipped. The text is the portal's fixed invitation.",
    words: "invite candidate application link", methods: ["customEmail.send"],
    params: {
      people: listOf({ type: "object", fields: { email: { type: "email" }, name: text(120) }, required: ["email"] }, 100, "Who to invite. The name is for the greeting."),
      role_id: id("Invite to this role only (role_id from get_roles_and_setup). Leave out to let them choose."), valid_days: validDays,
    }, required: ["people", "valid_days"],
    async plan(input, ctx) {
      const inviteDays = daysOf(input.valid_days), [role = ""] = input.role_id ? await rolesFor(ctx, [input.role_id], ["published"]) : [];
      const list: { email: string; name?: string }[] = input.people, emails = list.map(row => row.email);
      if (new Set(emails).size !== emails.length) throw invalid("The same address is listed twice.");
      const applied = new Set((await ctx.collection("applications").find({ email: { $in: emails }, ...(input.role_id ? { programId: input.role_id } : {}) }, { projection: { email: 1 } }).toArray()).map((row: any) => row.email));
      const to = list.filter(row => !applied.has(row.email)), skipped = emails.filter(email => applied.has(email));
      if (!to.length) refuse("Everyone on this list has already applied, so there is nobody to invite.");
      return {
        params: { format: "invite", inviteDays, recipients: list.map(({ email, name }) => ({ email, name: name ?? "" })), ...(input.role_id ? { programId: input.role_id } : {}) }, title: `Invite ${plural(to.length, "person", "people")} to apply`,
        fields: [
          { label: `To (${to.length})`, value: to.map(row => row.name ? `${row.name} (${row.email})` : row.email).join("\n") }, { label: "Role", value: role || "Any open role" }, { label: "Link works for", value: `${inviteDays} days, once, only for that address` },
          { label: "Subject", value: applicationInviteSubject(role) }, { label: "Message", value: inviteText(role) }, { label: "Emails", value: `${plural(to.length, "email")}, right away` },
        ],
        ...(skipped.length ? { note: `Already applied, so skipped: ${skipped.join(", ")}.` } : {}),
      };
    },
    outcome: (result: { total: number; skipped: string[] }) => `${plural(result.total, "invitation")} queued.${result.skipped.length ? ` ${result.skipped.length} skipped, because they already applied.` : ""}`,
  },

  // The link itself is only ever shown on the dashboard page, so this makes the invite and says where to get it.
  create_application_invite: {
    page: EMAILS, title: "Create an invite link without an email", level: "approve", test: "refuse", repeat: "key",
    description: "Creates a personal invite to apply for someone, without emailing them. The person gets the link on the card once they approve; you never see it. To email the link use email_application_invites.",
    words: "application link share whatsapp", methods: ["invite.create"],
    params: { email: { type: "email", about: "The only address the link will work for." }, name: text(120), valid_days: validDays }, required: ["email", "valid_days"],
    async plan(input, ctx) {
      const inviteDays = daysOf(input.valid_days);
      if (await ctx.collection("applications").findOne({ email: input.email }, { projection: { _id: 1 } })) refuse(`${input.email} has already applied.`);
      if (await ctx.collection("applicant_invites").findOne({ email: input.email, usedAt: { $exists: false }, revokedAt: { $exists: false }, expiresAt: { $gt: ctx.now } }, { projection: { _id: 1 } })) refuse(`${input.email} already has an active invite. renew_invite_link gives it a new link.`);
      return {
        params: { email: input.email, name: input.name ?? "", inviteDays }, title: `Create an invite for ${input.name || input.email}`,
        fields: [{ label: "For", value: input.name ? `${input.name} (${input.email})` : input.email }, { label: "Link works for", value: `${inviteDays} days, once, only for that address` }, { label: "Emails", value: "None. The link appears on this card once you approve, for you to share yourself." }],
      };
    },
    handOver: result => ({ link: { url: result.url, label: "Invite link" } }),
    outcome: (_result, plan) => `The invite for ${plan.params.email} was created and nobody was emailed. The link is shown once, on this card.`,
  },

  renew_invite_link: {
    page: EMAILS, title: "Get a new invite link", level: "approve", test: "refuse", repeat: "never", approveLabel: "Get the link",
    description: "Makes a new link for an invite that is still active, for the person to copy and share. The old link stops working. They get it on the card once they approve; you never see it. Nobody is emailed.",
    words: "reissue copy resend invite link lost share", methods: ["invite.reissue"], params: { invite_id: id("The invite's id, from the lookup application_invites.") }, required: ["invite_id"],
    async plan(input, ctx) {
      const row = await ctx.collection("applicant_invites").findOne({ _id: input.invite_id }) ?? missing("There is no such invite. Look it up in application_invites.");
      const status = inviteStatus(row, ctx.now.getTime());
      if (status === "used" || status === "revoked" || status === "expired") refuse(`This invite ${status === "used" ? "was already used to apply" : status === "revoked" ? "was revoked" : "has expired"}, so it can't get a new link.${status === "used" ? "" : " create_invite_link makes a new invite."}`);
      return {
        params: { id: row._id }, detail: { email: row.email }, title: `New invite link for ${row.name || row.email}`,
        fields: [{ label: "Invite", value: row.name ? `${row.name} (${row.email})` : row.email }, { label: "Works until", value: when(row.expiresAt) }, { label: "What happens", value: "You get a new link on this card. Any link sent before stops working" }, { label: "Emails", value: "None. You share the link yourself." }],
      };
    },
    handOver: result => ({ link: { url: result.url, label: "Invite link" } }),
    outcome: (_result, plan) => `The invite for ${plan.detail?.email} has a new link, shown once on this card. The old one no longer works.`,
  },

  revoke_application_invite: {
    page: EMAILS, title: "Revoke an invite to apply", level: "approve", test: "refuse", repeat: "key",
    description: "Stops an invite link from working. The person isn't told, and it can't be undone; a new invite can be made.", words: "cancel stop invite link",
    methods: ["invite.revoke"], params: { invite_id: id("The invite's id, from the lookup application_invites.") }, required: ["invite_id"],
    async plan(input, ctx) {
      const row = await ctx.collection("applicant_invites").findOne({ _id: input.invite_id }) ?? missing("There is no such invite. Look it up in application_invites.");
      const status = inviteStatus(row, ctx.now.getTime());
      if (status === "used") refuse("This invite was already used to apply, so it can't be revoked.");
      if (status === "revoked") refuse("This invite is revoked already.");
      return {
        params: { id: row._id }, title: `Revoke the invite for ${row.name || row.email}`,
        fields: [{ label: "Invite", value: row.name ? `${row.name} (${row.email})` : row.email }, { label: "Now", value: status === "expired" ? "Expired" : `Works until ${when(row.expiresAt)}` }, { label: "Becomes", value: "The link stops working. Nobody is told." }],
      };
    },
    outcome: () => "The invite was revoked. Its link no longer works.",
  },

  // The email log keeps no way to tell test emails apart, so those about test accounts are left out here.
  retry_failed_emails: {
    page: "Email log", title: "Send failed emails again", level: "approve", test: "refuse", repeat: "key",
    description: "Sends emails that failed in the last 7 days again, to the addresses you name or, with all_failed, up to 100 of them. Sign-in links and old custom emails can't be resent. Find failed emails with search_emails.",
    words: "resend bounce retry delivery", methods: ["email.retry", "email.log"],
    params: { to: listOf({ type: "email" }, 100, "The addresses whose failed emails go again."), all_failed: bool("true for every failed email that can be sent again.") },
    async plan(input, ctx) {
      if (Boolean(input.to) === (input.all_failed === true)) throw invalid("Name the addresses in \"to\", or set all_failed to true.");
      const wanted = input.to ? new Set<string>(input.to) : null, rows: { id: string; to: string; label: string; error?: string; applicationId: string | null; applicantName: string | null }[] = [];
      for (let page = 1, more = true; more && page <= 20; page++) {
        const log = await ctx.read("email.log", { status: "failed", from: new Date(ctx.now.getTime() - WEEK).toISOString(), page, pageSize: 100 });
        rows.push(...log.items.filter((row: any) => row.retryable && (!wanted || wanted.has(row.to.toLowerCase()))));
        more = page * 100 < log.total;
      }
      const tests = new Set((await ctx.collection("applications").find({ _id: { $in: rows.map(row => row.applicationId).filter(Boolean) }, test: true }, { projection: { _id: 1 } }).toArray()).map((row: any) => row._id));
      const all = rows.filter(row => !tests.has(row.applicationId!)), chosen = all.slice(0, 100);
      if (!chosen.length) refuse("No failed email there can be sent again. Only emails that failed in the last 7 days can.");
      const people = [...new Map(chosen.filter(row => row.applicationId).map(row => [row.applicationId!, { id: row.applicationId!, name: row.applicantName || row.to, email: row.to }])).values()];
      return {
        params: { ids: chosen.map(row => row.id) }, people, title: `Send ${plural(chosen.length, "failed email")} again`,
        fields: [{ label: `Emails (${chosen.length})`, value: chosen.map(row => `${row.label}, to ${row.to}${row.error ? ` (failed: ${row.error})` : ""}`).join("\n") }],
        ...(all.length > chosen.length ? { note: `${all.length - chosen.length} more failed emails are left. 100 go at a time.` } : {}),
      };
    },
    outcome: (result: { retried: string[]; skipped: { reason: string }[] }) => `${plural(result.retried.length, "email")} queued again.${skippedNote(result.skipped)}`,
  },

  save_message_template: {
    page: "Settings", title: "Add or change a message template", level: "approve", test: "refuse", repeat: "key",
    description: "Adds a message template for staff, or changes one: with template_id, only the parts you send change. Staff pick templates when they write a message; nothing is sent.",
    words: "saved reply canned text edit", methods: ["template.save", "template.list"],
    params: { template_id: id("To change one: template_id from get_roles_and_setup (it starts with TPL-)."), name: text(60), subject, message: prose(5000, "The whole text. {firstName}, {fullName}, {track} and {interviewTime} are filled in when staff use it.") },
    async plan(input, ctx) {
      const list: { id: string; name: string; subject: string; body: string }[] = await ctx.read("template.list");
      const old = input.template_id ? list.find(row => row.id === input.template_id) ?? missing("There is no such template.") : null;
      const next = { name: input.name || old?.name || "", subject: input.subject || old?.subject || "", body: input.message || old?.body || "" };
      if (!next.name || !next.subject || !next.body) throw invalid("A new template needs a name, a subject and a message.");
      if (!old && list.length >= 50) refuse("There are already 50 templates, which is the most. Delete one first.");
      const fields = old ? ([["Name", "name"], ["Subject", "subject"], ["Message", "body"]] as const).flatMap(([label, key]) => old[key] === next[key] ? [] : beforeAfter(label, old[key], next[key])) : [{ label: "Name", value: next.name }, { label: "Subject", value: next.subject }, { label: "Message", value: next.body }];
      if (!fields.length) refuse("That is what the template says already.");
      return { params: { ...(old ? { id: old.id } : {}), ...next }, title: old ? `Change the template "${old.name}"` : `Add the template "${next.name}"`, fields, note: "Only staff see templates. Nothing is sent." };
    },
    outcome: (row: { name: string }) => `The template "${row.name}" was saved.`,
  },

  delete_message_template: {
    page: "Settings", title: "Delete a message template", level: "approve", test: "refuse", repeat: "key",
    description: "Deletes a saved message template. Messages already sent stay.", words: "remove saved reply", methods: ["template.delete", "template.list"],
    params: { template_id: id("template_id from get_roles_and_setup (it starts with TPL-).") }, required: ["template_id"],
    async plan(input, ctx) {
      const row = (await ctx.read("template.list")).find((item: { id: string }) => item.id === input.template_id) ?? missing("There is no such template.");
      return { params: { id: row.id }, detail: { name: row.name }, title: `Delete the template "${row.name}"`, fields: [{ label: "Subject", value: row.subject }, { label: "Message", value: row.body }], note: "It can't be brought back, but it can be added again from this text." };
    },
    outcome: (_result, plan) => `The template "${plan.detail!.name}" was deleted.`,
  },

  edit_automated_email: {
    page: "Settings", title: "Change an automated email", level: "approve", test: "refuse", repeat: "key",
    description: "Changes the subject or text of an email the portal sends by itself, such as the offer or the shortlist email. It applies to every one sent from then on. Nothing is sent now.",
    words: "template wording automatic", methods: ["automatedEmail.save", "automatedEmail.list", "automatedEmail.preview"],
    params: { email_id: id("The email's id, from the lookup automated_emails."), subject, message: prose(5000, "The whole new text. Only this email's own {placeholders} work."), text_changes: textChanges }, required: ["email_id"],
    async plan(input, ctx) {
      const row = await automated(ctx, input.email_id), edited = editText("Message", row.body, { whole: input.message || undefined, changes: input.text_changes });
      const next = { id: row.id, subject: input.subject || row.subject, body: edited.text }, fields = [...(next.subject === row.subject ? [] : beforeAfter("Subject", row.subject, next.subject)), ...edited.fields];
      if (!fields.length) refuse("That is what the email says already.");
      // The portal's own check of placeholders and links; it sends nothing.
      await ctx.read("automatedEmail.preview", next);
      return { params: next, detail: { name: row.name }, title: `Change the "${row.name}" email`, fields: [{ label: "Goes out when", value: row.trigger }, ...fields], note: "Every one sent from now on uses the new text. Nothing is sent by this change." };
    },
    outcome: (_row, plan) => `The "${plan.detail!.name}" email was changed. It can be put back to the original with reset_automated_email.`,
  },

  reset_automated_email: {
    page: "Settings", title: "Put an automated email back to the original", level: "approve", test: "refuse", repeat: "key",
    description: "Removes the changes staff made to an automated email, so the portal's original text is used again. Nothing is sent.", words: "undo restore default template",
    methods: ["automatedEmail.reset", "automatedEmail.list"], params: { email_id: id("The email's id, from the lookup automated_emails.") }, required: ["email_id"],
    async plan(input, ctx) {
      const row = await automated(ctx, input.email_id), original = emailDefinition(row.id);
      if (!row.customized) refuse(`The "${row.name}" email already uses the original text.`);
      return {
        params: { id: row.id }, detail: { name: row.name }, title: `Put the "${row.name}" email back to the original`,
        fields: [{ label: "Goes out when", value: row.trigger }, ...beforeAfter("Subject", row.subject, original.subject), ...beforeAfter("Message", row.body, original.body)], note: "The text it has now isn't kept anywhere else.",
      };
    },
    outcome: (_row, plan) => `The "${plan.detail!.name}" email uses the original text again.`,
  },
};
