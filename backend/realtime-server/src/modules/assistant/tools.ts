import type { Principal } from "../../shared/principal";
import { compactRows, clip, condenseSnapshot } from "./context";
import { istDate } from "../warnings/policy";
import { ACTION_TOOLS } from "./actions";

/**
 * The assistant's tools. Each one is a thin wrapper around a portal command the person could run
 * themselves, described in MCP's tool shape (name, title, description, inputSchema, annotations)
 * so the same list can later be served as an MCP server without changes.
 *
 * No tool takes a person or an application: `toParams` fills those in from the signed-in actor.
 * Whether a tool may run at all is decided by the policy table (policy.ts), never here.
 */
export type ToolAnnotations = { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean };
export type InputSchema = { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
type ToolBase = {
  name: string;
  title: string;
  description: string;
  inputSchema: InputSchema;
  version: string;
  annotations: ToolAnnotations;
  /** The portal command this tool runs. */
  method: string;
  /** Checks the model's input; returns a problem to report back, or null. */
  check?: (input: Record<string, unknown>) => string | null;
};
/** A lookup: runs at once when the policy allows it. */
export type ReadTool = ToolBase & {
  kind: "read";
  toParams: (input: Record<string, unknown>, actor: Principal) => Record<string, unknown>;
  /** Reduces the command's answer to what the assistant needs. */
  shape: (result: any, input: Record<string, unknown>) => unknown;
};
export type PreviewField = { label: string; value: string };
export type Preview = { title: string; fields: PreviewField[]; note?: string };
export type EditableField = { name: string; label: string; type: "text" | "textarea" | "number" | "url"; max?: number; min?: number; optional?: boolean; integer?: boolean };
/** Runs a portal read as the person (used to prepare an action from their real data). */
export type Reader = (method: string, params?: Record<string, unknown>) => Promise<any>;
export type Prepared = { params: Record<string, unknown>; context?: Record<string, unknown> };
/**
 * A change in the portal. It never runs when the model asks: the server prepares the exact command
 * and a preview from the person's real data, and the person approves it (actions.ts).
 */
export type ActionTool = ToolBase & {
  kind: "action";
  prepare: (input: Record<string, unknown>, actor: Principal, read: Reader) => Promise<Prepared>;
  preview: (params: Record<string, unknown>, context: Record<string, unknown>) => Preview;
  /** Fields the person may change on the card before approving. */
  editable?: EditableField[];
  /** For serious actions: the word the person must type to confirm. */
  confirmPhrase?: string;
  /** What happened, in a sentence, once the portal has done it. */
  outcome: (result: any, params: Record<string, unknown>, context: Record<string, unknown>) => string;
  /** The button's words, when "Approve" doesn't fit (e.g. "Get my link"). */
  approveLabel?: string;
  /**
   * A link for the person only (e.g. their personal meeting link). It goes to their card once and is
   * never stored, never put in the outcome, and never shown to the model.
   */
  link?: (result: any) => { label: string; url: string } | null;
};
export type AssistantTool = ReadTool | ActionTool;

const READ: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true };
const noInput = { type: "object" as const, properties: {}, additionalProperties: false as const };
const page = { type: "object" as const, properties: { page: { type: "integer", minimum: 1, maximum: 50, description: "Page number, 1 for the newest." } }, additionalProperties: false as const };
const pageOf = (input: Record<string, unknown>) => Math.max(1, Math.min(50, Math.floor(Number(input.page) || 1)));
const idCheck = (field: string) => (input: Record<string, unknown>) => typeof input[field] === "string" && /^[A-Za-z0-9_.:-]{1,120}$/.test(input[field] as string) ? null : `Give a valid ${field}.`;
/** Long handbook texts are read in parts of this many characters. */
export const HANDBOOK_PART = 12_000;

const handbookSummary = (row: any) => ({
  id: row.id, title: row.title, summary: clip(row.summary, 300), version: row.version, status: row.status,
  mustAcknowledge: Boolean(row.needsAck), blocksWork: Boolean(row.locks), acknowledged: Boolean(row.acknowledged),
  parts: Math.max(1, Math.ceil(String(row.body || "").length / HANDBOOK_PART)),
});

/** The Performance page's actions (modules/warnings/forecast.ts), named for the model. */
const ACTIONS_IN_WORDS: Record<string, string> = { update: "post a daily update", checkin: "send this week's check-in", start: "start the task", submit: "hand in the task", all: "do all of these today" };

export const READ_TOOLS: ReadTool[] = [
  {
    kind: "read", name: "refresh_my_overview", title: "Refresh my portal overview", version: "1",
    description: "Re-reads the person's own portal overview (application, internship, offer, interview, onboarding, projects, tasks, recent submissions, notifications). Use only when the overview in context may be out of date, for example after the person says something changed.",
    inputSchema: noInput, annotations: READ, method: "intern.snapshot",
    toParams: () => ({}), shape: result => ({ overview: condenseSnapshot(result, new Date()).text }),
  },
  {
    kind: "read", name: "get_my_application", title: "My application", version: "1",
    description: "The person's application for the role they are signed in with: status, role, batch, schedule and dates.",
    inputSchema: noInput, annotations: READ, method: "application.get",
    toParams: (_input, actor) => ({ id: actor.applicationId }),
    shape: result => compactRows([result], 1, ["name"])[0] ?? null,
  },
  {
    kind: "read", name: "get_project_plan", title: "Project plan", version: "1",
    description: "The written plan (Markdown) of one of the person's projects. Use the project id from the overview.",
    inputSchema: { type: "object", properties: { projectId: { type: "string", description: "Project id from the overview, e.g. PRJ-…" } }, required: ["projectId"], additionalProperties: false },
    annotations: READ, method: "project.plan.get", check: idCheck("projectId"),
    toParams: input => ({ projectId: input.projectId }),
    shape: result => ({ plan: clip(result?.markdown, 20_000) || "No plan has been written for this project yet." }),
  },
  {
    kind: "read", name: "get_my_checkins", title: "My check-ins", version: "2",
    description: "The person's weekly check-ins and any replies from staff.",
    inputSchema: noInput, annotations: READ, method: "checkin.list",
    toParams: (_input, actor) => ({ applicationId: actor.applicationId }),
    // checkin.list answers { week, current, recent, streak } (modules/checkins).
    shape: result => ({ thisWeek: result?.week ?? null, thisWeekDone: Boolean(result?.current), streak: result?.streak ?? null, checkins: compactRows(result?.recent ?? [], 12) }),
  },
  {
    kind: "read", name: "get_my_daily_updates", title: "My daily updates", version: "1",
    description: "The person's daily work updates (worklog) for the last two weeks, and whether today's update is done.",
    inputSchema: noInput, annotations: READ, method: "worklog.mine",
    toParams: () => ({}), shape: result => ({ today: result?.today, todayDone: Boolean(result?.current), recent: compactRows(result?.recent ?? [], 14) }),
  },
  {
    kind: "read", name: "get_my_warnings", title: "My warnings and standing", version: "1",
    description: "The person's work-standards standing, the rules that apply, and any warnings they have received.",
    inputSchema: noInput, annotations: READ, method: "warnings.mine",
    toParams: () => ({}), shape: result => ({ policy: result?.policy ?? null, standing: result?.standing ?? null, warnings: compactRows(result?.warnings ?? [], 30) }),
  },
  {
    kind: "read", name: "get_my_performance", title: "My performance and warning dates", version: "1",
    description: "The person's Performance page: the date each coming warning and a suspension would come if they do no more work, what each action today would change, how close each rule is, and their numbers and score. Use it for any question about when they could be warned or suspended, how to avoid it, or how they are doing. The dates assume nothing changes, a missed stand-up can bring them forward, and the score never leads to a warning.",
    inputSchema: noInput, annotations: READ, method: "performance.mine",
    toParams: () => ({}),
    shape: result => {
      const outlook = result?.outlook ?? null, step = (row: any) => ({ step: row.label, on: row.on });
      return {
        status: result?.status === "Paused" ? "Suspended" : result?.status ?? null, today: result?.today ?? null, standing: result?.standing ?? null,
        // No outlook: warnings are off, or the internship isn't running, so there are no dates to give.
        ifNothingChanges: outlook ? { nextCheckOn: outlook.forecast.nextCheckAt ? istDate(outlook.forecast.nextCheckAt) : null, checksRunAt: "10:00 AM India time on working days", nothingCountsBefore: outlook.forecast.countsFrom, steps: outlook.forecast.steps.map((row: any) => ({ ...step(row), because: row.reasons.map((reason: any) => clip(`${reason.label}: ${reason.detail}`, 300)) })), suspendedOn: outlook.policy?.autoPause === false ? null : outlook.forecast.endsOn, teamDecidesOn: outlook.policy?.autoPause === false ? outlook.forecast.endsOn : null, lookedUntil: outlook.forecast.until } : null,
        rules: outlook ? outlook.rules.map((row: any) => ({ rule: row.label, state: row.state, on: row.on, tasks: (row.tasks ?? []).slice(0, 5).map((task: any) => clip(task.title, 140)), ...(row.limit ? { missed: row.missed, limit: row.limit } : {}), ...(row.sent === undefined ? {} : { thisWeekSent: row.sent, lastWeekMissed: row.tooLate }) })) : null,
        ifTheyActToday: outlook ? outlook.actions.map((row: any) => ({ action: ACTIONS_IN_WORDS[row.id] ?? row.id, task: row.task ? clip(row.task.title, 140) : null, helps: row.helps, steps: row.steps.map(step) })) : null,
        score: result?.score ?? null, delivery: result?.delivery ?? null, quality: result?.quality ?? null, attendance: result?.attendance ?? null, consistency: result?.consistency ?? null, work: result?.work ?? null, reviews: result?.reviews ?? null,
        supportEmail: result?.supportEmail ?? null,
      };
    },
  },
  {
    kind: "read", name: "get_my_attendance", title: "My meetings and attendance", version: "1",
    description: "The person's upcoming meetings (Zoom series they belong to) and their attendance record.",
    inputSchema: noInput, annotations: READ, method: "attendance.mine",
    toParams: () => ({}),
    shape: result => ({
      meetings: (result?.meetings ?? []).slice(0, 10).map((row: any) => ({ id: row.seriesId, title: clip(row.title, 140), startTime: row.startTime, durationMinutes: row.durationMinutes, days: row.days, timezone: row.timezone, next: row.next ?? null, registration: row.registration, canGetLink: Boolean(row.canJoin) })),
      summary: result?.summary ?? null,
      recent: (result?.history?.items ?? []).slice(0, 10).map((row: any) => ({ date: row.date, title: clip(row.title, 140), status: row.status, percent: row.percent, required: row.required, note: row.note })),
      rule: result?.percentRule ?? null,
    }),
  },
  {
    kind: "read", name: "list_my_handbooks", title: "My handbooks", version: "1",
    description: "The handbooks that apply to the person: title, summary, whether they must acknowledge it, whether it blocks work, and how many parts it has.",
    inputSchema: noInput, annotations: READ, method: "handbook.mine",
    toParams: () => ({}), shape: result => ({ pending: result?.pending ?? 0, blocksWork: Boolean(result?.locked), handbooks: (result?.handbooks ?? []).map(handbookSummary) }),
  },
  {
    kind: "read", name: "read_handbook", title: "Read a handbook", version: "1",
    description: "The text of one handbook, in parts. Use the handbook id from list_my_handbooks; start with part 1.",
    inputSchema: { type: "object", properties: { handbookId: { type: "string" }, part: { type: "integer", minimum: 1, maximum: 40 } }, required: ["handbookId"], additionalProperties: false },
    annotations: READ, method: "handbook.mine", check: idCheck("handbookId"),
    toParams: () => ({}),
    shape: (result, input) => {
      const row = (result?.handbooks ?? []).find((item: any) => item.id === input.handbookId);
      if (!row) return { error: "That handbook isn't available to you." };
      const body = String(row.body || ""), parts = Math.max(1, Math.ceil(body.length / HANDBOOK_PART));
      const part = Math.max(1, Math.min(parts, Math.floor(Number(input.part) || 1)));
      return { ...handbookSummary(row), part, text: body.slice((part - 1) * HANDBOOK_PART, part * HANDBOOK_PART) };
    },
  },
  {
    kind: "read", name: "get_my_messages", title: "My messages", version: "1",
    description: "Messages between the person and Olentra staff, newest first, 20 per page.",
    inputSchema: page, annotations: READ, method: "message.list",
    toParams: (input, actor) => ({ applicationId: actor.applicationId, page: pageOf(input), pageSize: 20 }),
    shape: result => ({ total: result?.total ?? null, page: result?.page ?? 1, messages: compactRows(result?.items ?? result?.rows ?? [], 20) }),
  },
  {
    kind: "read", name: "get_my_notifications", title: "My notifications", version: "1",
    description: "The person's portal notifications, newest first, 20 per page.",
    inputSchema: page, annotations: READ, method: "notification.list",
    toParams: input => ({ page: pageOf(input), pageSize: 20 }),
    shape: result => ({ total: result?.total ?? null, page: result?.page ?? 1, notifications: compactRows(result?.items ?? [], 20) }),
  },
  {
    kind: "read", name: "get_my_feedback_status", title: "My end-of-internship feedback", version: "1",
    description: "Whether the person can give end-of-internship feedback yet, and whether they already have.",
    inputSchema: noInput, annotations: READ, method: "feedback.mine",
    toParams: () => ({}), shape: result => result ?? null,
  },
  {
    kind: "read", name: "get_my_story", title: "My success story", version: "1",
    description: "The person's success story for the careers page, if they wrote one, and its review status.",
    inputSchema: noInput, annotations: READ, method: "story.mine",
    toParams: () => ({}), shape: result => result ? compactRows([result])[0] : { story: null },
  },
  {
    kind: "read", name: "get_my_project_request", title: "My project request", version: "1",
    description: "Whether the intern can ask the research team for a project suggestion now (and if not, why), the research areas for their role, and how their current or latest request is going.",
    inputSchema: noInput, annotations: READ, method: "projectRequest.mine",
    toParams: () => ({}),
    shape: result => ({
      canAsk: Boolean(result?.canAsk), why: result?.why ?? null, request: result?.request ?? null,
      areas: (result?.areas ?? []).map((row: any) => ({ label: row.label, description: clip(row.description, 300) })),
      lengthDays: result?.length ? { min: result.length.min, max: result.length.max, usual: result.length.default } : null,
    }),
  },
  {
    kind: "read", name: "get_my_access", title: "My Slack and GitHub access", version: "2",
    description: "The person's access to Olentra's tools: their Slack status and whether an invite link is available (get_slack_invite_link shows it), their connected GitHub account, and their access to each project repository (granted, invited, pending, paused or ended). Quidlo invites are sent by an admin.",
    inputSchema: noInput, annotations: READ, method: "intern.snapshot",
    toParams: () => ({}),
    shape: result => {
      const slack = result?.data?.slackIntegration ?? null, my = result?.my ?? {};
      return {
        // The invite link lets anyone join the workspace, so it never goes to the model: get_slack_invite_link shows it on a card.
        slack: !slack?.enabled ? { available: false } : { status: slack.status, workspace: slack.workspaceUrl ?? null, inviteLinkAvailable: Boolean(slack.inviteUrl), inviteLinkUntil: slack.expiresOn ?? null, channels: (slack.channels ?? []).slice(0, 30).map((row: any) => row?.name ?? row).filter(Boolean) },
        github: { available: result?.data?.githubIntegration?.enabled !== false, connectedAs: my.application?.githubAccount?.login ?? null },
        repositories: (my.projects ?? []).flatMap((project: any) => (project.links ?? []).filter((link: any) => link.kind === "repository").map((link: any) => ({
          projectId: project.id, project: clip(project.name, 140), repository: clip(link.label || link.url, 200), url: typeof link.url === "string" && /^https:\/\/github\.com\//.test(link.url) ? link.url : null,
          access: link.myAccess ?? "pending", role: link.myRole ?? null, until: link.myUntil ?? null, managedAutomatically: Boolean(link.automatic),
        }))),
      };
    },
  },
];

export const TOOLS: AssistantTool[] = [...READ_TOOLS, ...ACTION_TOOLS];
export const TOOL_BY_NAME = new Map<string, AssistantTool>(TOOLS.map(tool => [tool.name, tool]));
/** Tool versions recorded with every turn (provenance). */
export const TOOL_VERSIONS = Object.fromEntries(TOOLS.map(tool => [tool.name, tool.version]));
