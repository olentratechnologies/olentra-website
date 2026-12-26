import { isKnownBatch } from "../../programs/batches";
import { addDays } from "../../warnings/policy";
import { invalid } from "../param-check";
import type { ChangeRule } from "../write-rules";
import { applicationId, applicationsFor, oneOf, peopleOf, refuse, testMode, text, who } from "./helpers";
import { day, onDay, roleNamed, today } from "./interns-common";

/**
 * Downloads. They change nothing, but the file leaves the portal with people's details in it, so each
 * waits for the person's click. The rows go from the portal to their browser only (write-rules.ts,
 * HandOver): the assistant learns how many there were and nothing else.
 *
 * Handlers read end to end: team.export (modules/teams/teams.service.ts) and activity.export
 * (modules/activity/activity.service.ts), which writes its own line in the activity log.
 */
const MOST_DAYS = 366;
const TO = { label: "Goes to", value: "Your browser only, as a CSV file. The assistant doesn't see what is in it." };
const batch = text(80, "Only this batch, such as Batch 2.");
const known = async (ctx: Parameters<ChangeRule["plan"]>[1], name?: string) => { if (name && !await isKnownBatch({ applications: ctx.collection("applications"), interns: ctx.collection("interns"), settings: ctx.collection("settings") }, name)) refuse(`There is no batch called ${name}.`); };

export const EXPORT_CHANGES: Record<string, ChangeRule> = {
  download_teams: {
    page: "Teams", title: "Download the teams", level: "approve", test: "scoped", repeat: "never", approveLabel: "Download",
    description: "Makes a CSV file of teams and their members, with email, college, GitHub name, mentor and projects. The person gets the file when they press Download on the card.",
    words: "export csv excel spreadsheet list file", methods: ["team.export"], params: { batch, status: oneOf(["Active", "Archived"], "Default Active.") },
    async plan(input, ctx) {
      await known(ctx, input.batch);
      return { params: { status: input.status ?? "Active", ...(input.batch ? { batch: input.batch } : {}), ...testMode(ctx) }, title: "Download the teams", fields: [{ label: "Teams", value: `${input.status ?? "Active"}, ${input.batch ?? "every batch"}` }, { label: "In the file", value: "Each member's name, email, college and GitHub name, with their team, mentor and projects" }, TO] };
    },
    handOver: result => ({ download: { kind: "teams", name: "olentra-teams", rows: result.rows } }),
    outcome: result => result.rows.length ? `The file with ${result.rows.length} ${result.rows.length === 1 ? "row" : "rows"} was sent to your browser.` : "There are no teams to download.",
  },
  download_activity: {
    page: "Live activity", title: "Download intern activity", level: "approve", test: "scoped", repeat: "never", approveLabel: "Download",
    description: "Makes a CSV file of intern portal activity: a summary with each intern's totals, or the log of every event. The person gets the file when they press Download on the card. It is recorded in the activity log.",
    words: "export csv excel spreadsheet report time online file", methods: ["activity.export"],
    params: { what: oneOf(["summary", "log"], "summary: one line per intern. log: one line per event, at most 10,000."), from: day("Default: six days before to."), to: day("Default today."), batch, role_id: { type: "id", about: "Only one role." }, application_id: applicationId }, required: ["what"],
    async plan(input, ctx) {
      const to = input.to ?? today(ctx), from = input.from ?? addDays(to, -6);
      if (from > to) throw invalid("\"from\" must be before \"to\".");
      if (from < addDays(to, 1 - MOST_DAYS)) throw invalid(`Choose a range of at most ${MOST_DAYS} days.`);
      if (input.application_id && input.what === "summary") throw invalid("The summary covers everyone. For one intern use \"log\".");
      await known(ctx, input.batch);
      const role = input.role_id ? await roleNamed(ctx, input.role_id) : null, people = input.application_id ? peopleOf(await applicationsFor(ctx, [input.application_id])) : [];
      return {
        params: { kind: input.what === "log" ? "events" : "summary", from, to, ...(input.batch ? { batch: input.batch } : {}), ...(role ? { programId: role.id } : {}), ...(people.length ? { applicationId: people[0]!.id } : {}), ...testMode(ctx) }, ...(people.length ? { people } : {}),
        title: input.what === "log" ? "Download the activity log" : "Download the activity summary",
        fields: [...(people.length ? [who(people)] : [{ label: "Interns", value: [role?.name ?? "Every role", input.batch ?? "every batch"].join(", ") }]), { label: "Days", value: `${onDay(from)} to ${onDay(to)}` }, { label: "In the file", value: input.what === "log" ? "Every sign-in, page and action, with names and times" : "Each intern's days, time, sessions, pages and actions" }, TO],
      };
    },
    handOver: result => ({ download: { kind: result.kind === "summary" ? "activity_summary" : "activity_events", name: `intern-activity-${result.kind === "summary" ? "summary" : "log"}-${result.from}-to-${result.to}`, rows: result.rows } }),
    outcome: result => `${result.rows.length ? `The file with ${result.rows.length} ${result.rows.length === 1 ? "row" : "rows"} was sent to your browser.` : "There was no activity to download."}${result.truncated ? " Only the newest entries fit; choose fewer days for the rest." : ""}`,
  },
};
