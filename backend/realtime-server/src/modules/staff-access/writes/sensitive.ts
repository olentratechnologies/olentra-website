import { PERMISSION_NEEDS } from "../../staff/staff.service";
import { expiredApplicationIds, FINAL_STATUSES } from "../../privacy/erase";
import { durationLabel, parseDuration } from "../../programs/schedule.mjs";
import { DEFAULT_RUBRIC } from "../../reviews/reviews.service";
import { invalid } from "../param-check";
import type { CardField, ChangeRule, PlanContext } from "../write-rules";
import { applicationId, applicationsFor, bool, id, listOf, missing, oneOf, peopleOf, plural, refuse, str, text, who } from "./helpers";

/**
 * Staff, roles, program settings, test accounts and erasing. File notes are relative to src/.
 *
 * Handlers read end to end: staff.invite, .resendInvite, .update and role.* (modules/staff/staff.service.ts),
 * settings.update (modules/communications/communications.service.ts), activity.settings.save
 * (modules/activity/activity.service.ts), assistantSettings.save (modules/assistant/assistant.service.ts),
 * agentKey.setConnection (modules/agent-access/agent-keys.ts), testAccount.delete
 * (modules/test-accounts/test-accounts.ts) and applicant.erase (app/command-dispatcher.ts).
 *
 * Left out: staff.create and staff.resetPassword (passwords). application.submitTest takes the resume the
 * person picks on the card.
 */
const STAFF_PAGE = "Staff & Roles", SETTINGS = "Settings";
type Staff = { id: string; name: string; email: string; staffRole: string | null; disabled: boolean; invite: { expiresAt: string } | null };
type Role = { id: string; name: string; permissions: string[]; mentoring: boolean; version: number };
const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

/** Every staff account: the list is paged and has no search. */
async function staffAccounts(ctx: PlanContext): Promise<Staff[]> {
  const all: Staff[] = [];
  for (let page = 1; page <= 20; page++) {
    const { items, total } = await ctx.read("staff.list", { page, pageSize: 100 });
    all.push(...items);
    if (all.length >= total || !items.length) break;
  }
  return all;
}
async function staffByEmail(ctx: PlanContext, email: string) {
  return (await staffAccounts(ctx)).find(person => same(person.email, email)) ?? missing(`No staff account uses ${email}. Look up "staff" for the right address.`);
}
async function roleCatalog(ctx: PlanContext) {
  const { roles, permissions } = await ctx.read("role.list") as { roles: Role[]; permissions: { id: string; label: string }[] };
  const named = (name: string) => roles.find(role => same(role.name, name)) ?? missing(`There is no staff role "${name}". The roles are: ${roles.map(role => role.name).join(", ")}.`);
  const labels = (ids: readonly string[]) => ids.map(one => permissions.find(permission => permission.id === one)?.label ?? one).join("\n");
  const allows = (role: Role) => role.id === "admin" ? "Everything: full admin access" : `${labels(role.permissions) || "Nothing yet"}${role.mentoring ? "\nOnly for the interns assigned to them" : ""}`;
  const known = (ids: readonly string[]) => { const wrong = ids.filter(one => !permissions.some(permission => permission.id === one)); if (wrong.length) refuse(`${wrong.join(", ")} can't be given to a role. Look up "staff_roles" for the permissions there are.`); return [...ids]; };
  return { roles, named, labels, allows, known };
}
const staffEmail = { type: "email", about: "Their staff account's email." } as const;
const permissionIds = (about: string) => listOf(text(60), 40, about);
const staffLine = (person: Pick<Staff, "name" | "email">): CardField => ({ label: "Staff member", value: `${person.name} (${person.email})` });

/** The saved program settings, as the handler that changes them reads them. */
const program = async (ctx: PlanContext): Promise<Record<string, any>> => (await ctx.collection("settings").findOne({ _id: "program" })) ?? {};
const onOff = (value: unknown) => value ? "On" : "Off";
// Date and time apart: together, some systems write "1 Feb 2027 at 18:00" and others "1 Feb 2027, 18:00".
const DATE = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", dateStyle: "medium" }), CLOCK = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", timeStyle: "short" });
const day = (value: unknown) => typeof value === "string" && value ? `${DATE.format(new Date(value))} at ${CLOCK.format(new Date(value))} India time` : "None";
type Change = { label: string; now: string; next: string; patch: Record<string, any> };
/** A settings card: only what really changes, each as "now → becomes". */
function settingsPlan(title: string, changes: Change[], note?: string) {
  const real = changes.filter(change => change.now !== change.next);
  if (!changes.length) refuse("Say what to change.");
  if (!real.length) refuse("These settings are already like that.");
  return {
    params: { patch: Object.assign({}, ...real.map(change => change.patch)) }, title,
    fields: real.map(change => ({ label: change.label, value: `${change.now} → ${change.next}` })), ...(note ? { note } : {}), detail: { labels: real.map(change => change.label) },
  };
}
/** A permission that needs another one is refused before the card, not after it was approved. */
function needsMet(permissions: readonly string[]) {
  const short = permissions.flatMap(one => (PERMISSION_NEEDS[one] ?? []).filter(need => !permissions.includes(need)).map(need => `${one} also needs ${need}`));
  if (short.length) refuse(`${short.join("; ")}. Add what is missing, or leave those out.`);
}
const settingsSaved = (_result: unknown, plan: { detail?: Record<string, any> }) => `Saved: ${(plan.detail?.labels ?? []).join(", ")}.`;
/** Keeps the saved id of a row whose name stays, so earlier scores and uploads stay with it. */
const keepIds = <T extends { label: string }>(next: T[], now: { id?: string; label?: string }[]) => next.map(item => { const old = now.find(row => same(str(row.label), item.label)); return old?.id ? { ...item, id: old.id } : item; });
const noRepeats = (labels: string[]) => { if (new Set(labels.map(label => label.toLowerCase())).size !== labels.length) refuse("Two of them have the same name. Each needs its own."); };

export const SENSITIVE_CHANGES: Record<string, ChangeRule> = {
  // ---- Staff ----
  invite_staff: {
    page: STAFF_PAGE, title: "Invite a staff member", level: "typed", test: "refuse", repeat: "key",
    description: "Creates a staff account with a role and emails the person a link to set their own password. Admins only. Look up staff_roles for the role names.",
    words: "add new admin mentor recruiter manager team member account", methods: ["staff.invite"],
    params: { name: text(120, "Their full name."), email: { type: "email", about: "Their work email." }, role: text(100, "The role's name, such as Mentor.") }, required: ["name", "email", "role"],
    async plan(input, ctx) {
      const catalog = await roleCatalog(ctx), role = catalog.named(input.role);
      if (await ctx.collection("accounts").findOne({ email: input.email }, { projection: { _id: 1 } })) refuse(`There's already an account with the email ${input.email}.`);
      return {
        params: { name: input.name, email: input.email, staffRole: role.id }, phrase: input.email, detail: { name: input.name, role: role.name },
        title: `Invite ${input.name} as ${role.name}`,
        fields: [staffLine({ name: input.name, email: input.email }), { label: "Role", value: role.name }, { label: "They will be able to", value: catalog.allows(role) }, { label: "Emails", value: "1 invite with a link to set a password, right away. The link works for 3 days." }],
      };
    },
    outcome: (_result, plan) => `${plan.detail?.name} was added as ${plan.detail?.role} and the invite email is queued.`,
  },
  resend_staff_invite: {
    page: STAFF_PAGE, title: "Send a staff invite again", level: "approve", test: "refuse", repeat: "key",
    description: "Emails a new invite link to a staff member who hasn't set a password yet. The link sent before stops working.",
    words: "expired link again reminder", methods: ["staff.resendInvite"], params: { email: staffEmail }, required: ["email"],
    async plan(input, ctx) {
      const person = await staffByEmail(ctx, input.email);
      if (!person.invite) refuse(`${person.name} has already set a password, so there is no invite to send.`);
      if (person.disabled) refuse(`${person.name}'s account is disabled. Enable it first with change_staff_access.`);
      return { params: { id: person.id }, title: `Send ${person.name}'s invite again`, detail: { name: person.name }, fields: [staffLine(person), { label: "Emails", value: "1 invite, right away. The link sent before stops working." }] };
    },
    outcome: (_result, plan) => `A new invite for ${plan.detail?.name} is queued.`,
  },
  change_staff_access: {
    page: STAFF_PAGE, title: "Change a staff member's access", level: "typed", test: "refuse", repeat: "key",
    description: "Gives a staff member another role, or disables or enables their account. It signs them out everywhere. Your own access can't be changed here.",
    words: "role promote demote disable enable deactivate remove block admin permission", methods: ["staff.update"],
    params: { email: staffEmail, role: text(100, "The new role's name. Leave out to keep it."), disabled: bool("true to disable the account, false to enable it.") }, required: ["email"],
    async plan(input, ctx) {
      const [person, catalog] = await Promise.all([staffByEmail(ctx, input.email), roleCatalog(ctx)]);
      if (person.id === ctx.actor.id) refuse("That is your own account. Ask another admin, or use Staff & Roles in the dashboard.");
      const role = input.role === undefined ? undefined : catalog.named(input.role), now = catalog.roles.find(one => one.id === person.staffRole);
      const newRole = role && role.id !== person.staffRole ? role : undefined, disabled = input.disabled !== undefined && input.disabled !== person.disabled ? input.disabled as boolean : undefined;
      if (!newRole && disabled === undefined) refuse(`Nothing to change: ${person.name} is ${now?.name ?? "without a role"} and the account is ${person.disabled ? "disabled" : "active"}.`);
      return {
        params: { id: person.id, ...(newRole ? { staffRole: newRole.id } : {}), ...(disabled === undefined ? {} : { disabled }) }, phrase: person.email, detail: { name: person.name },
        title: newRole ? `Make ${person.name} ${newRole.name}${disabled === undefined ? "" : disabled ? " and disable the account" : " and enable the account"}` : `${disabled ? "Disable" : "Enable"} ${person.name}'s staff account`,
        fields: [
          staffLine(person),
          ...(newRole ? [{ label: "Role", value: `${now?.name ?? "None"} → ${newRole.name}` }, { label: "They will be able to", value: catalog.allows(newRole) }] : []),
          ...(disabled === undefined ? [] : [{ label: "Account", value: disabled ? "Active → Disabled. They can't sign in." : "Disabled → Active" }]),
          { label: "Emails", value: person.invite && !(disabled ?? person.disabled) ? "1 new invite, as they haven't set a password yet" : "None" },
        ],
        note: "It takes effect right away and signs them out everywhere.",
      };
    },
    outcome: (_result, plan) => `${plan.detail?.name}'s access was changed.`,
  },
  create_staff_role: {
    page: STAFF_PAGE, title: "Create a staff role", level: "typed", test: "refuse", repeat: "key",
    description: "Creates a staff role with the permissions listed. Nobody has it until someone is given it. Look up staff_roles for the permission ids.",
    words: "permissions access level custom", methods: ["role.create"],
    params: { name: text(100), permissions: permissionIds("Permission ids from staff_roles."), mentoring: bool("true if its staff only work with the interns assigned to them.") }, required: ["name", "permissions"],
    async plan(input, ctx) {
      const catalog = await roleCatalog(ctx), permissions = catalog.known(input.permissions);
      needsMet(permissions);
      if (catalog.roles.some(role => same(role.name, input.name))) refuse(`There is already a role called "${input.name}".`);
      return { params: { name: input.name, permissions, mentoring: input.mentoring === true }, phrase: input.name, title: `Create the staff role "${input.name}"`, fields: [{ label: "Allows", value: catalog.labels(permissions) }, { label: "Only their own interns", value: input.mentoring ? "Yes" : "No" }] };
    },
    outcome: (_result, plan) => `The role "${plan.params.name}" was created.`,
  },
  change_staff_role: {
    page: STAFF_PAGE, title: "Change what a staff role allows", level: "typed", test: "refuse", repeat: "key",
    description: "Renames a staff role, or adds or removes permissions. Everyone who has the role is affected at once and signed out. The Admin role can't be changed.",
    words: "permissions edit access rename", methods: ["role.update"],
    params: { role: text(100, "The role's current name."), new_name: text(100), add_permissions: permissionIds("Permission ids to add."), remove_permissions: permissionIds("Permission ids to remove."), mentoring: bool("true if its staff only work with the interns assigned to them.") }, required: ["role"],
    async plan(input, ctx) {
      const catalog = await roleCatalog(ctx), role = catalog.named(input.role), name = input.new_name || role.name;
      if (role.id === "admin") refuse("The Admin role can't be changed.");
      const removed = catalog.known(input.remove_permissions ?? []).filter(one => role.permissions.includes(one)), added = catalog.known(input.add_permissions ?? []).filter(one => !role.permissions.includes(one));
      const permissions = [...role.permissions.filter(one => !removed.includes(one)), ...added.filter(one => !removed.includes(one))], mentoring = role.id === "mentor" || (input.mentoring ?? role.mentoring);
      needsMet(permissions);
      if (name === role.name && !removed.length && !added.length && mentoring === role.mentoring) refuse(`The role "${role.name}" is already like that.`);
      if (!same(name, role.name) && catalog.roles.some(other => same(other.name, name))) refuse(`There is already a role called "${name}".`);
      const members = (await staffAccounts(ctx)).filter(person => person.staffRole === role.id);
      return {
        params: { id: role.id, name, permissions, mentoring, expectedVersion: role.version }, phrase: role.name, title: `Change the staff role "${role.name}"`,
        fields: [
          { label: `Staff with this role (${members.length})`, value: members.length ? `${members.slice(0, 10).map(person => person.name).join(", ")}${members.length > 10 ? ` and ${members.length - 10} more` : ""}` : "Nobody" },
          ...(name === role.name ? [] : [{ label: "Name", value: `${role.name} → ${name}` }]),
          ...(added.length ? [{ label: "Added", value: catalog.labels(added) }] : []), ...(removed.length ? [{ label: "Removed", value: catalog.labels(removed) }] : []),
          ...(mentoring === role.mentoring ? [] : [{ label: "Only their own interns", value: mentoring ? "No → Yes" : "Yes → No" }]),
        ],
        ...(members.length ? { note: "They are signed out everywhere and get the new access when they sign in again." } : {}),
      };
    },
    outcome: (_result, plan) => `The role "${plan.params.name}" was changed.`,
  },

  // ---- Program settings ----
  change_program_settings: {
    page: SETTINGS, title: "Change the program settings", level: "approve", test: "refuse", repeat: "key",
    description: "Changes the program's name, its master switch for taking applications, whether it takes free or paid internships, the default deadline, the default internship length, or the onboarding lead time. Give only what changes. One role's own dates are changed with the role's own actions.",
    words: "open close applications program duration length deadline free paid name general", methods: ["settings.update"],
    params: {
      program_name: text(100), taking_applications: bool("The master switch. When off, no role takes applications."), internship_type: oneOf(["free", "paid", "both"]),
      deadline: { type: "instant", about: "Default closing time for roles that follow the program." }, remove_deadline: bool("true to have no default deadline."),
      duration_quantity: { type: "int", min: 1, max: 366 }, duration_unit: oneOf(["months", "weeks", "days"]), onboarding_lead_days: { type: "int", min: 0, max: 30, about: "Offers must close at least this many days before the start." },
    },
    async plan(input, ctx) {
      const now = await program(ctx), changes: Change[] = [], also: string[] = [];
      if (input.program_name) changes.push({ label: "Program name", now: str(now.programName) || "Olentra Internship Program", next: input.program_name, patch: { programName: input.program_name } });
      if (input.taking_applications !== undefined) changes.push({ label: "Taking applications", now: onOff(now.programEnabled === true), next: onOff(input.taking_applications), patch: { programEnabled: input.taking_applications } });
      if (input.internship_type) changes.push({ label: "Internship type", now: str(now.compensationMode) || "both", next: input.internship_type, patch: { compensationMode: input.internship_type } });
      if (input.deadline && input.remove_deadline) refuse("Give a deadline or remove it, not both.");
      if (input.deadline || input.remove_deadline) {
        if (input.deadline && Date.parse(input.deadline) <= ctx.now.getTime()) refuse("Choose a deadline in the future.");
        const next = input.deadline ? new Date(input.deadline).toISOString() : null;
        changes.push({ label: "Default deadline", now: day(now.applicationDeadline), next: day(next), patch: { applicationDeadline: next } });
        if (next && now.resultsSharedAt) also.push("The careers page stops saying the results are out.");
        if (now.deadlineExtension) also.push("The \"deadline extended\" banner is taken down.");
      }
      if ((input.duration_quantity === undefined) !== (input.duration_unit === undefined)) refuse("Give both duration_quantity and duration_unit.");
      if (input.duration_quantity) {
        const next = { quantity: input.duration_quantity, unit: input.duration_unit };
        changes.push({ label: "Internship length for new offers", now: parseDuration(now.durationSpec || now.duration) ? durationLabel(now.durationSpec || now.duration) : "Not set", next: durationLabel(next), patch: { durationSpec: next } });
      }
      if (input.onboarding_lead_days !== undefined) changes.push({ label: "Onboarding lead time", now: now.onboardingLeadDays === undefined ? "Default" : plural(now.onboardingLeadDays, "day"), next: plural(input.onboarding_lead_days, "day"), patch: { onboardingLeadDays: input.onboarding_lead_days } });
      const visible = input.program_name || input.taking_applications !== undefined || input.internship_type || input.deadline || input.remove_deadline;
      return settingsPlan("Change the program settings", changes, `${visible ? "The careers page shows this right away. " : ""}${also.length ? `${also.join(" ")} ` : ""}Offers already sent keep their dates. Nobody is emailed.`);
    },
    outcome: settingsSaved,
  },
  change_notification_settings: {
    page: SETTINGS, title: "Change which automatic emails are sent", level: "approve", test: "refuse", repeat: "key",
    description: "Turns the program's own emails on or off: alerts to staff for new applications, rejection emails to applicants, the weekly digest and the review reminder. Give only what changes.",
    words: "notifications alerts digest reminder rejection emails preferences", methods: ["settings.update"],
    params: { application_alerts: bool("Tell staff about new applications."), rejection_emails: bool("Email applicants when they are rejected."), weekly_digest: bool("Weekly summary for staff."), review_reminder: bool("Remind staff of applications waiting for review.") },
    async plan(input, ctx) {
      const now = await program(ctx), row = (label: string, name: string, next: unknown, saved: boolean): Change[] => next === undefined ? [] : [{ label, now: onOff(saved), next: onOff(next), patch: { [name]: next } }];
      return settingsPlan("Change which automatic emails are sent", [
        ...row("Alerts for new applications", "applicationAlerts", input.application_alerts, now.applicationAlerts !== false), ...row("Rejection emails to applicants", "rejectionEmails", input.rejection_emails, now.rejectionEmails === true),
        ...row("Weekly digest", "weeklyDigest", input.weekly_digest, now.weeklyDigest === true), ...row("Review reminder", "reviewReminder", input.review_reminder, now.reviewReminder === true),
      ]);
    },
    outcome: settingsSaved,
  },
  set_scoring_criteria: {
    page: SETTINGS, title: "Set the scoring criteria", level: "approve", test: "refuse", repeat: "key",
    description: "Replaces the list of criteria reviewers score applicants on. Send the whole list: a criterion left out is removed. Look up program_settings for the list as it is.",
    words: "rubric weights score review", methods: ["settings.update"],
    params: { criteria: listOf({ type: "object", fields: { label: text(40), weight: { type: "int", min: 1, max: 5, about: "Counts this many times in the average." } }, required: ["label", "weight"] }, 8) }, required: ["criteria"],
    async plan(input, ctx) {
      const rubric = (await program(ctx)).rubric, saved = Array.isArray(rubric) && rubric.length ? rubric : DEFAULT_RUBRIC, line = (rows: any[]) => rows.map(row => `${row.label} ×${row.weight}`).join(", ");
      noRepeats(input.criteria.map((row: any) => row.label));
      return settingsPlan("Set the scoring criteria", [{ label: "Criteria", now: line(saved), next: line(input.criteria), patch: { rubric: keepIds(input.criteria, saved) } }], "Averages already shown on applications stay as they are until someone scores that application again.");
    },
    outcome: settingsSaved,
  },
  set_onboarding_documents: {
    page: SETTINGS, title: "Set the onboarding documents", level: "approve", test: "refuse", repeat: "key",
    description: "Replaces the list of documents new interns upload during onboarding. Send the whole list: one left out is no longer asked for. Look up program_settings for the list as it is.",
    words: "checklist id proof upload required", methods: ["settings.update"],
    params: { documents: { type: "list", min: 0, max: 10, of: { type: "object", fields: { label: text(60), required: bool("true if onboarding can't be approved without it.") }, required: ["label", "required"] } } }, required: ["documents"],
    async plan(input, ctx) {
      const saved = (await program(ctx)).onboardingDocuments ?? [], line = (rows: any[]) => rows.map(row => `${row.label}${row.required === false ? " (optional)" : ""}`).join(", ") || "None";
      noRepeats(input.documents.map((row: any) => row.label));
      return settingsPlan("Set the onboarding documents", [{ label: "Documents", now: line(saved), next: line(input.documents), patch: { onboardingDocuments: keepIds(input.documents, saved) } }], "Everyone still in onboarding is asked for this list from now on.");
    },
    outcome: settingsSaved,
  },
  set_applicant_data_deletion: {
    page: SETTINGS, title: "Set when old applicants are deleted", level: "typed", test: "refuse", repeat: "key",
    description: "Sets after how many days rejected, declined and withdrawn applicants are deleted for good, automatically, or turns that off.",
    words: "retention privacy delete old applicants automatic erase", methods: ["settings.update"],
    params: { days: { type: "int", min: 30, max: 3650 }, turn_off: bool("true to stop deleting automatically.") },
    async plan(input, ctx) {
      if ((input.days === undefined) === (input.turn_off !== true)) refuse("Give the number of days, or turn_off: true.");
      const saved = (await program(ctx)).retentionDays, next: number | null = input.turn_off ? null : input.days, label = (value: unknown) => typeof value === "number" ? `After ${value} days` : "Never";
      const due = next === null ? 0 : (await expiredApplicationIds(ctx.collection("applications"), next, ctx.now.getTime(), 10_000)).length;
      return {
        ...settingsPlan("Set when old applicants are deleted", [{ label: `Delete ${FINAL_STATUSES.join(", ").toLowerCase()} applicants`, now: label(saved), next: label(next), patch: { retentionDays: next } }], next === null ? undefined : `${plural(due, "applicant")} ${due === 1 ? "is" : "are"} already past ${next} days, and will be deleted in the coming hours with their files and messages. This can't be undone.`),
        phrase: next === null ? "never delete" : `delete after ${next} days`,
      };
    },
    outcome: settingsSaved,
  },
  set_activity_history_days: {
    page: SETTINGS, title: "Set how long intern activity is kept", level: "typed", test: "refuse", repeat: "never",
    description: "Sets how many days of intern portal activity (visits, pages, actions) are kept. Older activity is deleted.",
    words: "retention activity log tracking", methods: ["activity.settings.save"], params: { days: { type: "int", min: 7, max: 365 } }, required: ["days"],
    async plan(input, ctx) {
      const { retentionDays } = await ctx.read("activity.settings.get");
      if (retentionDays === input.days) refuse(`It is already ${input.days} days.`);
      return { params: { retentionDays: input.days }, phrase: `${input.days} days`, title: `Keep intern activity for ${input.days} days`, fields: [{ label: "Kept for", value: `${retentionDays} days → ${input.days} days` }], ...(input.days < retentionDays ? { note: `Activity older than ${input.days} days is deleted and can't be brought back.` } : {}) };
    },
    outcome: result => `Intern activity is now kept for ${result.retentionDays} days.`,
  },
  change_portal_assistant_settings: {
    page: SETTINGS, title: "Change the interns' and candidates' assistant", level: "approve", test: "refuse", repeat: "never",
    description: "Switches the assistant in the candidate and intern portal on or off, or changes its limits. This is not your own assistant, whose settings are only in the dashboard. Give only what changes.",
    words: "portal chat ai budget questions voice", methods: ["assistantSettings.save"],
    params: { available_to: oneOf(["off", "test", "on"], "off, test accounts only, or everyone."), candidates: bool("Offer it to candidates."), interns: bool("Offer it to interns."), monthly_budget_usd: { type: "int", min: 1, max: 1000 }, questions_per_day: { type: "int", min: 1, max: 500, about: "For each person." }, voice_input: bool() },
    async plan(input, ctx) {
      const { settings: now } = await ctx.read("assistantSettings.get"), modes: Record<string, string> = { off: "Off", test: "Test accounts only", on: "Everyone" };
      const rows: Change[] = [
        ...(input.available_to ? [{ label: "Available to", now: modes[now.mode]!, next: modes[input.available_to]!, patch: { mode: input.available_to } }] : []),
        ...(input.candidates === undefined ? [] : [{ label: "Candidates", now: onOff(now.stages.candidate), next: onOff(input.candidates), patch: {} }]), ...(input.interns === undefined ? [] : [{ label: "Interns", now: onOff(now.stages.intern), next: onOff(input.interns), patch: {} }]),
        ...(input.monthly_budget_usd ? [{ label: "Budget a month", now: `$${now.monthlyBudgetUsd}`, next: `$${input.monthly_budget_usd}`, patch: { monthlyBudgetUsd: input.monthly_budget_usd } }] : []),
        ...(input.questions_per_day ? [{ label: "Questions a day for each person", now: String(now.dailyLimit), next: String(input.questions_per_day), patch: { dailyLimit: input.questions_per_day } }] : []),
        ...(input.voice_input === undefined ? [] : [{ label: "Voice input", now: onOff(now.voiceInput), next: onOff(input.voice_input), patch: { voiceInput: input.voice_input } }]),
      ];
      const plan = settingsPlan("Change the interns' and candidates' assistant", rows);
      return { ...plan, params: { ...plan.params.patch, stages: { candidate: input.candidates ?? now.stages.candidate, intern: input.interns ?? now.stages.intern }, revision: now.revision } };
    },
    outcome: settingsSaved,
  },
  link_agent_key: {
    page: SETTINGS, title: "Link an agent key to a program", level: "approve", test: "refuse", repeat: "never",
    description: "Links an AI agent's key to the Paperclip program that writes projects for its roles, or unlinks it. Keys themselves are created and revoked in the dashboard. Look up agent_keys for both ids.",
    words: "paperclip connection agent", methods: ["agentKey.setConnection"], params: { key_id: id("Key id from agent_keys."), connection_id: id("Program id (connectionId). Leave out to unlink.") }, required: ["key_id"],
    async plan(input, ctx) {
      const key = (await ctx.read("agentKey.list")).items.find((row: any) => row.id === input.key_id && row.status === "active") ?? missing("There is no active agent key with that id. Look up agent_keys.");
      const label = async (one?: string | null) => one ? str((await ctx.collection("project_request_connections").findOne({ _id: one }, { projection: { label: 1 } }))?.label) || one : "None";
      if ((key.connectionId ?? null) === (input.connection_id ?? null)) refuse("The key is already linked that way.");
      return { params: { id: key.id, connectionId: input.connection_id ?? "" }, title: `${input.connection_id ? "Link" : "Unlink"} the agent key "${key.label}"`, fields: [{ label: "Program", value: `${await label(key.connectionId)} → ${await label(input.connection_id)}` }], detail: { label: key.label } };
    },
    outcome: (_result, plan) => `The key "${plan.detail?.label}" was updated.`,
  },

  // ---- Test accounts ----
  submit_test_application: {
    page: "Test Accounts", title: "Submit a test application", level: "approve", test: "scoped", repeat: "never", approveLabel: "Submit", file: { label: "Resume (PDF, DOC or DOCX, up to 5 MB)", accept: ".pdf,.doc,.docx" },
    description: "Applies to a role with a made-up person, to try the portal out. It is marked as a test everywhere. Works only in Test mode. The person picks the resume file on the card. The usual emails really go to the address given.",
    words: "create test account apply practice trial candidate upload resume", methods: ["application.submitTest"],
    params: { name: text(120), email: { type: "email", about: "An address the person can open, or one ending in .test." }, role_id: id("role_id, from get_roles_and_setup."), schedule: oneOf(["full_time", "part_time"]), linkedin: { type: "url" }, github: { type: "url", about: "GitHub, or what the role asks for instead." }, video_url: { type: "url" } }, required: ["name", "email", "role_id", "schedule"],
    async plan(input, ctx) {
      if (ctx.scope !== "test") refuse("Test applications are made in Test mode. Turn on Test mode at the top of the dashboard, and ask again there.");
      const role = await ctx.collection("programs").findOne({ _id: input.role_id });
      if (!role || role.status === "archived") return missing(`There is no open role ${input.role_id}. Use a role_id from get_roles_and_setup.`);
      if (input.name.length < 2) throw invalid("Give the full name.");
      if (await ctx.collection("applications").findOne({ email: input.email, programId: input.role_id }, { projection: { _id: 1 } })) refuse(`${input.email} has already applied for ${str(role.name)}.`);
      const page = await ctx.collection("program_content").findOne({ _id: input.role_id }), form = page?.published?.form ?? page?.draft?.form ?? {};
      if ((form.linkedin ?? "required") === "required" && !input.linkedin) throw invalid("This role needs a LinkedIn address: ask for \"linkedin\", such as https://www.linkedin.com/in/test-person.");
      if (form.github === "required" && !input.github) throw invalid(`This role needs ${str(form.githubLabel) || "a GitHub or portfolio link"}: ask for "github".`);
      if (form.videoUrl === "required" && !input.video_url) throw invalid("This role needs an intro video link: ask for \"video_url\".");
      return {
        params: { name: input.name, email: input.email, programId: input.role_id, schedule: input.schedule, ...(input.linkedin ? { linkedin: input.linkedin } : {}), ...(input.github ? { github: input.github } : {}), ...(input.video_url ? { videoUrl: input.video_url } : {}), testMode: true }, detail: { name: input.name }, title: `Submit a test application for ${input.name}`,
        fields: [{ label: "Person", value: `${input.name} (${input.email})` }, { label: "Role", value: `${str(role.name)}, ${input.schedule === "full_time" ? "full-time" : "part-time"}` }, ...(input.linkedin ? [{ label: "LinkedIn", value: input.linkedin }] : []), ...(input.github ? [{ label: "GitHub or portfolio", value: input.github }] : []), ...(input.video_url ? [{ label: "Video", value: input.video_url }] : []), { label: "Emails", value: `The usual confirmation, and the role's assignment if it goes out when people apply. Both are really sent to ${input.email}` }],
      };
    },
    run: (plan, ctx) => ctx.execute("application.submitTest", { ...plan.params, resumeAttachmentId: ctx.file!.id, resumeAccessToken: ctx.file!.accessToken }, ctx.key),
    outcome: (result, plan) => `The test application for ${plan.detail?.name} was submitted.${result.applicationId ? ` Its application id is ${result.applicationId}.` : ""}`,
  },

  // ---- Erasing ----
  delete_test_account: {
    page: "Test Accounts", title: "Delete a test account", level: "typed", test: "people", repeat: "never",
    description: "Deletes a test account completely, with everything it did, in the portal and in Zoom and Quidlo. Works only in Test mode. It can't be undone.",
    words: "remove erase test", methods: ["testAccount.delete"], params: { application_id: applicationId }, required: ["application_id"],
    async plan(input, ctx) {
      const [row] = await applicationsFor(ctx, [input.application_id]), people = peopleOf([row!]);
      if (!row!.test) refuse("This is a real application, not a test account.");
      return { params: { applicationId: row!.id, confirmEmail: row!.email }, people, phrase: row!.email, title: `Delete the test account ${row!.name}`, fields: [who(people), { label: "Status", value: `${row!.status} · ${row!.program}` }, { label: "Deleted", value: "The application, sign-in, offer, internship, work, messages, files and attendance. Their Zoom registrations and Quidlo invite are removed too." }], note: "This can't be undone." };
    },
    outcome: result => `The test account was deleted.${result.notes?.length ? ` ${result.notes.join(" ")}` : ""}`,
  },
  erase_applicant: {
    page: "Applications", title: "Erase an applicant's data", level: "typed", test: "refuse", repeat: "never",
    description: "Permanently deletes one real person: the application, account and everything recorded about them, and their Zoom registrations and Quidlo account. Only the staff log stays. Admins only. For a privacy request, not for rejecting someone. It can't be undone. An active internship has to be ended first.",
    words: "delete remove gdpr privacy forget person data", methods: ["applicant.erase"], params: { application_id: applicationId }, required: ["application_id"],
    async plan(input, ctx) {
      const [row] = await applicationsFor(ctx, [input.application_id]), people = peopleOf([row!]);
      if (!row!.email) refuse("This application has no email address, so it can't be confirmed. Erase it from the dashboard.");
      if (await ctx.collection("interns").findOne({ applicationId: row!.id, status: { $in: ["Active", "Paused"] } }, { projection: { _id: 1 } })) refuse(`${row!.name}'s internship is still running. End it first.`);
      const others = await ctx.collection("applications").countDocuments({ email: row!.email, _id: { $ne: row!.id } });
      return {
        params: { applicationId: row!.id, confirmEmail: row!.email }, people, phrase: row!.email, title: `Erase ${row!.name}`,
        fields: [who(people), { label: "Application", value: `${row!.status} · ${row!.program}${row!.batch ? ` · ${row!.batch}` : ""}` }, { label: "Deleted for good", value: "The application, offers, internship, work, certificates, messages, files, emails, attendance, AI reviews, handbook progress and team places, and every assistant chat that looked them up, this one included." }, { label: "Other services", value: "They are taken off upcoming Zoom meetings and out of Quidlo, and lose the GitHub access the portal gave them. Zoom, Slack and GitHub keep their own history." }, { label: "Stays", value: "The staff log: who did what, and when." }, ...(others ? [{ label: "Kept", value: `Their ${plural(others, "other application")}, and the account they sign in with` }] : [])],
        note: "This can't be undone. Nobody is emailed.",
      };
    },
    outcome: result => `Everything the portal held about them was erased, except the staff log.${result.notes?.length ? ` ${result.notes.join(" ")}` : ""}`,
  },
};
