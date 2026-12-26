import { can } from "../../access/policy";
import type { Principal } from "../../../shared/principal";
import { LEVEL_LABELS, MAX_WARNINGS, addDays, normalizePolicy, validatePolicyInput, type WarningPolicy } from "../../warnings/policy";
import { invalid } from "../param-check";
import type { ChangeRule } from "../write-rules";
import { applicationId, bool, id, missing, oneOf, plural, prose, refuse, str, text, who } from "./helpers";
import { day, internFor, mentorNamed, mentorOrClear, needActive, onDay, toPeople, theirStandup, today, told, turns, type Row } from "./interns-common";
import { EXPORT_CHANGES } from "./exports";
import { LINK_CHANGES } from "./interns-links";
import { PROJECT_CHANGES } from "./interns-projects";
import { TASK_CHANGES } from "./interns-tasks";
import { TEAM_CHANGES } from "./interns-teams";

/**
 * Changes to interns, projects, tasks, teams, warnings and check-ins. File notes are relative to src/.
 *
 * Handlers read end to end: intern.assignMentor and intern.update (modules/lifecycle/lifecycle.service.ts),
 * warnings.* (modules/warnings/warnings.service.ts), checkin.reply (modules/checkins/checkins.service.ts).
 */
const PAGE = "Interns", POLICY_PAGE = "Settings";
const MODES: Record<string, string> = { off: "Off", preview: "Preview (nothing is sent)", on: "On" };
const RULES = { not_started: ["notStarted", "Task not started"], no_activity: ["noActivity", "No work reported"], overdue: ["overdue", "Task overdue"], changes_pending: ["changesPending", "Requested changes not made"], checkins: ["checkins", "Weekly check-in missed"], meetings: ["meetings", "Stand-up meetings missed"] } as const;
const nextDueWarning = (level: number) => LEVEL_LABELS[level + 1] ?? "Final warning";
const needText = (value: string, least: number, what: string) => { if (value.length < least) throw invalid(`${what} needs at least ${least} characters. Ask the person what to write.`); };

const PEOPLE_CHANGES: Record<string, ChangeRule> = {
  assign_mentor: {
    page: PAGE, title: "Assign an intern's mentor", level: "approve", test: "people", repeat: "key",
    description: "Gives one intern a mentor, or removes the one they have with clear. The intern is notified in the portal; no email. For everyone in a team use set_team_mentor.",
    words: "mentor guide supervisor change remove unassign",
    methods: ["intern.assignMentor", "staff.mentors"],
    params: { application_id: applicationId, mentor: text(120, "The mentor's name, from the mentors lookup."), clear: bool("Remove their mentor instead.") }, required: ["application_id"],
    async plan(input, ctx) {
      mentorOrClear(input);
      const person = await internFor(ctx, input.application_id), mentor = input.mentor ? await mentorNamed(ctx, input.mentor) : null, before = str(person.intern!.mentorName);
      if ((person.intern!.mentorId ?? null) === (mentor?.id ?? null)) refuse(mentor ? `${mentor.name} is already ${person.name}'s mentor.` : `${person.name} has no mentor.`);
      return {
        params: { internId: String(person.intern!._id), mentorId: mentor?.id ?? null }, people: toPeople([person]), detail: { name: person.name, before, mentor: mentor?.name ?? "" },
        title: mentor ? `Make ${mentor.name} ${person.name}'s mentor` : `Remove ${person.name}'s mentor`,
        fields: [who(toPeople([person])), turns("Mentor", before, mentor?.name), told(1, "\"Your mentor was updated\"")],
      };
    },
    outcome: (_result, plan) => plan.detail?.mentor ? `${plan.detail.mentor} is now ${plan.detail.name}'s mentor. Before: ${plan.detail.before || "nobody"}.` : `${plan.detail?.name} has no mentor now. Before: ${plan.detail?.before}.`,
  },

  end_internship: {
    page: PAGE, title: "End an internship", level: "typed", test: "people", repeat: "key",
    description: "Marks one internship Completed or Dropped. Completed needs every required task and project approved, and can't be changed afterwards. Dropped can be undone with reopen_internship. The person must say which. To stop someone for a while use pause_internship.",
    words: "complete finish drop terminate leave quit remove intern",
    methods: ["intern.update"], params: { application_id: applicationId, outcome: oneOf(["Completed", "Dropped"], "Ask if they didn't say.") }, required: ["application_id", "outcome"],
    async plan(input, ctx) {
      const person = await internFor(ctx, input.application_id), done = input.outcome === "Completed";
      if (person.status === input.outcome) refuse(`${person.name}'s internship is already ${person.status.toLowerCase()}.`);
      if (person.status === "Completed") refuse(`${person.name}'s internship is completed, and that can't be changed.`);
      if (done && person.status !== "Active") refuse(`Only an active internship can be completed. ${person.name}'s is ${person.status.toLowerCase()}.`);
      if (done) {
        const open: Row[] = await ctx.collection("tasks").find({ applicationId: person.id, required: true, status: { $ne: "Approved" } }, { projection: { title: 1 } }).toArray();
        if (open.length) refuse(`${person.name} still has ${plural(open.length, "required task")} to be approved first: ${open.slice(0, 3).map(task => `"${str(task.title)}"`).join(", ")}${open.length > 3 ? " and more" : ""}.`);
      }
      return {
        params: { id: String(person.intern!._id), patch: { status: input.outcome } }, people: toPeople([person]), detail: { name: person.name }, phrase: person.email || person.name,
        title: done ? `Complete ${person.name}'s internship` : `Drop ${person.name} from the internship`,
        fields: [who(toPeople([person])), { label: "Role", value: `${person.program || "No role"}, until ${onDay(person.intern!.endOn)}` }, { label: "Now", value: person.status }, { label: "Becomes", value: input.outcome }, told(1, "\"Internship status updated\"", ""), ...await theirStandup(ctx, person, "1 email takes their team's standup off their calendar."),
          { label: "Outside the portal", value: "If GitHub is connected, their repository access is removed. If Slack's farewell message is on, they get it." }],
        note: done ? "This can't be undone. Their certificate is issued separately." : "They can't work on tasks any more. Their work stays, and the internship can be reopened.",
      };
    },
    outcome: (result, plan) => `${plan.detail?.name}'s internship is now ${str(result?.status).toLowerCase() || str(plan.params.patch.status).toLowerCase()}.`,
  },

  reopen_internship: {
    page: PAGE, title: "Reopen a dropped internship", level: "approve", test: "people", repeat: "key",
    description: "Makes a Dropped internship Active again. The intern is notified in the portal; no email. A paused one is resumed with resume_internship. A completed one can't be reopened.",
    words: "reactivate restore bring back undo drop", methods: ["intern.update"], params: { application_id: applicationId }, required: ["application_id"],
    async plan(input, ctx) {
      const person = await internFor(ctx, input.application_id);
      if (person.status !== "Dropped") refuse(person.status === "Paused" ? `${person.name}'s internship is paused. Use resume_internship.` : `${person.name}'s internship is ${person.status.toLowerCase()}, so there is nothing to reopen.`);
      return {
        params: { id: String(person.intern!._id), patch: { status: "Active" } }, people: toPeople([person]), detail: { name: person.name }, title: `Reopen ${person.name}'s internship`,
        fields: [who(toPeople([person])), { label: "Now", value: "Dropped" }, { label: "Becomes", value: "Active" }, told(1, "\"Internship status updated\"", ""), ...await theirStandup(ctx, person, "1 calendar invite to their team's standup, by email."), { label: "Outside the portal", value: "If GitHub is connected, they're invited again to the repositories of projects they are still on." }],
      };
    },
    outcome: (_result, plan) => `${plan.detail?.name}'s internship is active again.`,
  },

  issue_warning: {
    page: PAGE, title: "Give an intern a warning", level: "approve", test: "people", repeat: "key",
    description: "Sends one active intern their next warning (first, second, then final) with a message the person words. It is emailed and shown in their portal. After a final warning the next step is pause_internship.",
    words: "warn strike discipline formal notice", methods: ["warnings.issue", "warnings.history"],
    params: { application_id: applicationId, message: prose(1000, "What the intern reads. At least 10 characters. In the person's words.") }, required: ["application_id", "message"],
    async plan(input, ctx) {
      needText(input.message, 10, "The warning");
      const person = await internFor(ctx, input.application_id), level = await warningsOf(ctx, person.id);
      needActive([person]);
      if (level >= MAX_WARNINGS) refuse(`${person.name} already has a final warning. The next step is pause_internship.`);
      const label = nextDueWarning(level);
      return {
        params: { applicationId: person.id, note: input.message }, people: toPeople([person]), detail: { name: person.name }, title: `${label} for ${person.name}`,
        fields: [who(toPeople([person])), { label: "Warnings now", value: String(level) }, { label: "Sends", value: label }, { label: "Message", value: input.message }, { label: "Emails", value: "1 warning email with this message, right away" }, { label: "Notifications", value: "The intern and staff, in the portal" }],
        note: "It can be withdrawn later, but the email can't be taken back.",
      };
    },
    outcome: (result, plan) => `${LEVEL_LABELS[result?.level] ?? "The warning"} sent to ${plan.detail?.name}.`,
  },

  issue_due_warning: {
    page: PAGE, title: "Issue what the work check found", level: "approve", test: "people", repeat: "never",
    description: "Runs the work check on one intern now and issues the step it finds due: the next warning, a pause after the final one, or a pause recommendation for staff. Only when warnings are switched on and something is due. For a warning in the person's own words use issue_warning.",
    words: "check now issue now lapse overdue automatic warning", methods: ["warnings.check", "warnings.history"],
    params: { application_id: applicationId }, required: ["application_id"],
    async plan(input, ctx) {
      const person = await internFor(ctx, input.application_id);
      needActive([person]);
      const { evaluation, policy, canManage } = await ctx.read("warnings.history", { applicationId: person.id });
      if (!canManage) refuse("This person's role can't issue warnings. An admin can.");
      if (policy?.mode !== "on") refuse("Warnings aren't switched on, so nothing can be issued from a check. Use issue_warning for one in the person's own words.");
      if (evaluation?.state !== "due") refuse(`The check finds nothing to warn ${person.name} about right now.`);
      const step = evaluation.action === "pause" ? "Pause the internship" : evaluation.action === "recommend" ? "Recommend a pause to staff" : nextDueWarning(evaluation.nextLevel - 1);
      return {
        params: { applicationId: person.id, apply: true }, people: toPeople([person]), detail: { name: person.name }, title: `${step}: ${person.name}`,
        fields: [who(toPeople([person])), { label: "Found", value: evaluation.reasons.map((reason: Row) => `${str(reason.label)}: ${str(reason.detail)}`).join("\n") }, { label: "Step", value: step },
          { label: "Emails", value: evaluation.action === "recommend" ? "None. Staff see a notification and decide." : `1 ${evaluation.action === "pause" ? "pause" : "warning"} email listing what was found, right away` },
          ...(evaluation.action === "recommend" ? [] : [{ label: "Notifications", value: "The intern and staff, in the portal" }])],
      };
    },
    outcome: (result, plan) => result?.action === "pause" ? `${plan.detail?.name}'s internship is paused.` : result?.action === "recommend" ? `Staff were told a pause is recommended for ${plan.detail?.name}.` : `${LEVEL_LABELS[result?.level] ?? "The warning"} sent to ${plan.detail?.name}.`,
  },

  withdraw_warning: {
    page: PAGE, title: "Withdraw a warning", level: "approve", test: "people", repeat: "key",
    description: "Takes back one active warning. The intern gets a portal notification with the reason; no email. It can't be put back, only issued again.",
    words: "cancel remove undo warning", methods: ["warnings.withdraw"],
    params: { application_id: applicationId, warning_id: id("The warning's id, from the warnings lookup."), reason: prose(500, "The intern reads it. At least 5 characters.") }, required: ["application_id", "warning_id", "reason"],
    async plan(input, ctx) {
      needText(input.reason, 5, "The reason");
      const person = await internFor(ctx, input.application_id), row: Row = await ctx.collection("warnings").findOne({ _id: input.warning_id, applicationId: person.id, kind: "warning", status: "active" }) ?? missing(`${person.name} has no active warning ${input.warning_id}. Look them up with the warnings lookup.`);
      const label = LEVEL_LABELS[Number(row.level)] ?? "Warning";
      return {
        params: { id: input.warning_id, reason: input.reason }, people: toPeople([person]), detail: { name: person.name, label }, title: `Withdraw ${person.name}'s ${label.toLowerCase()}`,
        fields: [who(toPeople([person])), { label: "Warning", value: `${label}, ${onDay(row.day)}: ${str(row.note) || (row.reasons ?? []).map((reason: Row) => str(reason.label)).join(", ")}` }, { label: "Reason", value: input.reason }, told(1, "with the reason")],
      };
    },
    outcome: (result, plan) => `${plan.detail?.label} withdrawn. ${plan.detail?.name} now has ${plural(Number(result?.level) || 0, "active warning")}.`,
  },

  pause_internship: {
    page: PAGE, title: "Pause an internship", level: "approve", test: "people", repeat: "key",
    description: "Pauses one active internship with a reason the intern reads. They're emailed and can't work on tasks until resume_internship. To end it for good use end_internship.",
    words: "suspend stop hold", methods: ["warnings.pause"],
    params: { application_id: applicationId, reason: prose(1000, "The intern reads it. At least 10 characters. In the person's words.") }, required: ["application_id", "reason"],
    async plan(input, ctx) {
      needText(input.reason, 10, "The reason");
      const person = await internFor(ctx, input.application_id);
      needActive([person]);
      return {
        params: { applicationId: person.id, reason: input.reason }, people: toPeople([person]), detail: { name: person.name }, title: `Pause ${person.name}'s internship`,
        fields: [who(toPeople([person])), { label: "Now", value: "Active" }, { label: "Becomes", value: "Paused" }, { label: "Reason", value: input.reason }, { label: "Emails", value: "1 email with this reason, right away" }, { label: "Notifications", value: "The intern and staff, in the portal" }, { label: "GitHub", value: "If GitHub is connected, their repository access is paused." }],
      };
    },
    outcome: (_result, plan) => `${plan.detail?.name}'s internship is paused, and they were emailed.`,
  },

  resume_internship: {
    page: PAGE, title: "Resume a paused internship", level: "approve", test: "people", repeat: "key",
    description: "Makes a paused internship active again, with a note that is in the email they get. clear_warnings also removes their earlier warnings; otherwise those still stand. Ask which the person wants if they have warnings.",
    words: "unpause restart continue", methods: ["warnings.resume", "warnings.history"],
    params: { application_id: applicationId, note: prose(1000, "Why it resumes. The intern reads it."), clear_warnings: bool("Remove their earlier warnings. Default false.") }, required: ["application_id", "note"],
    async plan(input, ctx) {
      needText(input.note, 5, "The note");
      const person = await internFor(ctx, input.application_id), level = await warningsOf(ctx, person.id), clear = input.clear_warnings === true;
      if (person.status !== "Paused") refuse(`${person.name}'s internship is ${person.status.toLowerCase()}, not paused.`);
      return {
        params: { applicationId: person.id, note: input.note, clear }, people: toPeople([person]), detail: { name: person.name }, title: `Resume ${person.name}'s internship`,
        fields: [who(toPeople([person])), { label: "Now", value: "Paused" }, { label: "Becomes", value: "Active" }, { label: "Warnings", value: !level ? "None" : clear ? `${level} → 0` : `${level}, still standing` }, { label: "Note", value: input.note }, { label: "Emails", value: "1 email with this note, right away" }, { label: "Notifications", value: "1, in their portal" }, { label: "GitHub", value: "If GitHub is connected, their repository access comes back." }],
        ...(level && !clear ? { note: "One more lapse can bring the next step on the warning ladder." } : {}),
      };
    },
    outcome: (result, plan) => `${plan.detail?.name}'s internship is active again, with ${plural(Number(result?.level) || 0, "active warning")}.`,
  },

  set_intern_leave: {
    page: PAGE, title: "Record an intern's leave", level: "approve", test: "people", repeat: "key",
    description: "Excuses one intern from the work check up to and including a day, at most 90 days ahead. It shows in their standing; nobody is emailed. It replaces any leave already recorded. To stop it early use end_intern_leave.",
    words: "excuse absence sick exams holiday time off", methods: ["warnings.excuse"],
    params: { application_id: applicationId, until: day("The last day of leave."), reason: text(500, "Why, such as exams. The intern can see it.") }, required: ["application_id", "until", "reason"],
    async plan(input, ctx) {
      needText(input.reason, 3, "The reason");
      const person = await internFor(ctx, input.application_id), standing = person.intern!.standing ?? {};
      if (!["Active", "Paused"].includes(person.status)) refuse(`${person.name}'s internship is ${person.status.toLowerCase()}, so leave can't be recorded.`);
      if (input.until < today(ctx) || input.until > addDays(today(ctx), 90)) throw invalid(`"until" must be a day from today to ${addDays(today(ctx), 90)}.`);
      return {
        params: { applicationId: person.id, until: input.until, reason: input.reason }, people: toPeople([person]), detail: { name: person.name }, title: `Record leave for ${person.name}`,
        fields: [who(toPeople([person])), turns("Leave until", standing.excusedUntil && onDay(standing.excusedUntil), onDay(input.until)), { label: "Reason", value: input.reason }, { label: "They're told", value: "It shows in their portal. No email or notification." }],
      };
    },
    outcome: (_result, plan) => `${plan.detail?.name} is on leave until ${onDay(plan.params.until)}.`,
  },

  end_intern_leave: {
    page: PAGE, title: "End an intern's leave", level: "approve", test: "people", repeat: "key",
    description: "Clears the leave recorded for one intern, so the work check counts for them again. Nobody is emailed.",
    words: "back from leave cancel excuse", methods: ["warnings.excuse"], params: { application_id: applicationId }, required: ["application_id"],
    async plan(input, ctx) {
      const person = await internFor(ctx, input.application_id), until = str(person.intern!.standing?.excusedUntil);
      if (!until) refuse(`${person.name} has no leave recorded.`);
      if (!["Active", "Paused"].includes(person.status)) refuse(`${person.name}'s internship is ${person.status.toLowerCase()}, so their leave can't be changed.`);
      return {
        params: { applicationId: person.id, until: "", reason: "" }, people: toPeople([person]), detail: { name: person.name, until }, title: `End ${person.name}'s leave`,
        fields: [who(toPeople([person])), turns("Leave until", onDay(until), "no leave"), { label: "They're told", value: "It shows in their portal. No email or notification." }],
      };
    },
    outcome: (_result, plan) => `${plan.detail?.name}'s leave has ended. It was until ${onDay(plan.detail?.until)}.`,
  },

  change_warning_policy: {
    page: POLICY_PAGE, title: "Change the warning policy", level: "typed", test: "refuse", repeat: "key",
    description: "Changes how the daily work check warns and pauses interns: off, preview or on, how long before a lapse counts, which rules apply. Admins only. Only what is given changes. When on, it emails interns by itself every working day.",
    words: "automatic warnings settings rules switch on off auto pause standards", methods: ["warnings.policy.save", "warnings.policy.get"],
    params: {
      mode: oneOf(["off", "preview", "on"]), inactive_days: { type: "int", min: 1, max: 10, about: "Working days without work before a lapse." }, count_weekends: bool(), overdue_grace_days: { type: "int", min: 0, max: 7, about: "Days late before a task is overdue." },
      missed_meetings: { type: "int", min: 1, max: 10, about: "Missed stand-ups that count as a lapse." }, auto_pause: bool("Pause by itself after the final warning."), day_before_email: bool("Email interns the working day before a warning or a pause."),
      rules: { type: "object", fields: Object.fromEntries(Object.keys(RULES).map(name => [name, bool()])), about: "Which lapses count." }, support_email: { type: "email", about: "Where interns are told to write." },
    },
    async plan(input, ctx) {
      const current = normalizePolicy(await ctx.read("warnings.policy.get")), sent: Row = {};
      for (const [from, to] of [["mode", "mode"], ["inactive_days", "inactiveDays"], ["count_weekends", "weekends"], ["overdue_grace_days", "overdueGraceDays"], ["missed_meetings", "missedMeetings"], ["auto_pause", "autoPause"], ["day_before_email", "headsUp"], ["support_email", "supportEmail"]] as const) if (input[from] !== undefined) sent[to] = input[from];
      if (input.rules) sent.rules = Object.fromEntries(Object.entries(input.rules).map(([name, on]) => [RULES[name as keyof typeof RULES][0], on]));
      const next = validatePolicyInput(sent, current), onOff = (value: boolean) => value ? "On" : "Off";
      const rows: [string, string, string][] = [
        ["Warnings", MODES[current.mode]!, MODES[next.mode]!], ["Working days before a lapse", String(current.inactiveDays), String(next.inactiveDays)], ["Weekends count", onOff(current.weekends), onOff(next.weekends)], ["Days late before overdue", String(current.overdueGraceDays), String(next.overdueGraceDays)],
        ["Missed stand-ups that count", String(current.missedMeetings), String(next.missedMeetings)], ["Pause after the final warning", onOff(current.autoPause), onOff(next.autoPause)], ["Email interns the working day before", onOff(current.headsUp), onOff(next.headsUp)],
        ...Object.values(RULES).map(([rule, label]) => [label, onOff(current.rules[rule]), onOff(next.rules[rule])] as [string, string, string]), ["Support email", current.supportEmail, next.supportEmail],
      ];
      const changes = rows.filter(([, before, after]) => before !== after);
      if (!changes.length) refuse("The warning policy is already like that.");
      return {
        params: next, phrase: "change warnings", title: next.mode !== current.mode ? `Switch intern warnings to ${next.mode}` : "Change the warning policy", detail: { before: changes.map(([label, before]) => `${label}: ${before}`).join(", ") },
        fields: [...changes.map(([label, before, after]) => turns(label, before, after)), { label: "Affects", value: "Every active intern" }],
        note: effect(next, current.mode !== "on"),
      };
    },
    outcome: (_result, plan) => `The warning policy is saved. Before: ${plan.detail?.before}.`,
  },

  reply_to_checkin: {
    page: PAGE, title: "Reply to a weekly check-in", level: "approve", test: "people", repeat: "key",
    description: "Answers one intern's weekly check-in. They see it in their portal with a notification; no email. A reply already there is replaced.",
    words: "check-in answer respond weekly update", methods: ["checkin.reply"],
    params: { application_id: applicationId, checkin_id: id("The check-in's id, from the checkins lookup."), reply: prose(2000) }, required: ["application_id", "checkin_id", "reply"],
    async plan(input, ctx) {
      if (!can(ctx.actor as Principal, "submissions.feedback")) refuse("This person's role can't reply to check-ins.");
      const person = await internFor(ctx, input.application_id), row: Row = await ctx.collection("checkins").findOne({ _id: input.checkin_id, applicationId: person.id }) ?? missing(`${person.name} has no check-in ${input.checkin_id}. Look them up with the checkins lookup.`);
      return {
        params: { id: input.checkin_id, reply: input.reply }, people: toPeople([person]), detail: { name: person.name }, title: `Reply to ${person.name}'s check-in`,
        fields: [who(toPeople([person])), { label: `Check-in, ${str(row.week)}`, value: `${str(row.done)}${str(row.blockers) ? `\nBlockers: ${str(row.blockers)}` : ""}` }, { label: "Reply", value: input.reply }, ...(str(row.reply) ? [{ label: "Replaces", value: str(row.reply) }] : []), told(1, "with the reply")],
      };
    },
    outcome: (_result, plan) => `The reply was sent to ${plan.detail?.name}'s portal.`,
  },
};

const warningsOf = (ctx: { collection: (name: string) => any }, one: string): Promise<number> => ctx.collection("warnings").countDocuments({ applicationId: one, kind: "warning", status: "active" });
function effect(next: Omit<WarningPolicy, "enforcedSince">, switched: boolean) {
  if (next.mode === "off") return "Nothing is checked or sent. Warnings already given stay.";
  if (next.mode === "preview") return "Staff see who would be warned. Nothing is sent.";
  return `${switched ? "From the next working day" : "Every working day"} at 10:00 IST, interns whose work stalls are emailed a formal warning. After a final warning ${next.autoPause ? "the next lapse pauses their internship by itself" : "staff decide about a pause"}.${switched ? " Lapses before today don't count." : ""}`;
}

export const INTERN_CHANGES: Record<string, ChangeRule> = { ...PEOPLE_CHANGES, ...PROJECT_CHANGES, ...LINK_CHANGES, ...TASK_CHANGES, ...TEAM_CHANGES, ...EXPORT_CHANGES };
