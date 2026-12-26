import { createHash } from "node:crypto";
import type { Stage } from "./context";

/**
 * The assistant's identity and its policy table: one readable, versioned list that decides what
 * the assistant may do, for whom (candidate or intern) and with what approval. Anything not listed
 * is refused, even if the person could do it in the portal themselves: an action needs both the
 * person's permission (checked by the portal command) and the assistant's (checked here).
 *
 *   allow    run at once (reads)
 *   approve  the person approves a preview of the exact change first
 *   confirm  the person approves and types a word to confirm (offers, withdrawals)
 *   deny     never
 */
export const AGENT = { id: "olentra-assistant", version: "1.4.0" } as const;
export type Agent = { id: string; version: string };
export type Effect = "allow" | "approve" | "confirm" | "deny";
export type PolicyRule = { id: string; tool: string; stages: Stage[]; effect: Effect; why: string };
export type Decision = { effect: Effect; ruleId: string; policyVersion: string; reason?: string };

const BOTH: Stage[] = ["candidate", "intern"], INTERN: Stage[] = ["intern"], CANDIDATE: Stage[] = ["candidate"];

export const POLICY_RULES: readonly PolicyRule[] = Object.freeze([
  { id: "read.overview", tool: "refresh_my_overview", stages: BOTH, effect: "allow", why: "Their own portal overview." },
  { id: "read.application", tool: "get_my_application", stages: BOTH, effect: "allow", why: "Their own application." },
  { id: "read.messages", tool: "get_my_messages", stages: BOTH, effect: "allow", why: "Their own conversation with staff." },
  { id: "read.notifications", tool: "get_my_notifications", stages: BOTH, effect: "allow", why: "Their own notifications." },
  { id: "read.handbooks", tool: "list_my_handbooks", stages: INTERN, effect: "allow", why: "Handbooks that apply to them." },
  { id: "read.handbook", tool: "read_handbook", stages: INTERN, effect: "allow", why: "Text of a handbook that applies to them (reading here doesn't mark it read)." },
  { id: "read.plan", tool: "get_project_plan", stages: INTERN, effect: "allow", why: "Plan of a project they are on." },
  { id: "read.checkins", tool: "get_my_checkins", stages: INTERN, effect: "allow", why: "Their own check-ins." },
  { id: "read.worklog", tool: "get_my_daily_updates", stages: INTERN, effect: "allow", why: "Their own daily updates." },
  { id: "read.warnings", tool: "get_my_warnings", stages: INTERN, effect: "allow", why: "Their own standing and warnings." },
  { id: "read.performance", tool: "get_my_performance", stages: INTERN, effect: "allow", why: "Their own Performance page: coming warning dates, numbers and score." },
  { id: "read.attendance", tool: "get_my_attendance", stages: INTERN, effect: "allow", why: "Their own meetings and attendance." },
  { id: "read.feedback", tool: "get_my_feedback_status", stages: INTERN, effect: "allow", why: "Whether they can give end-of-internship feedback." },
  { id: "read.story", tool: "get_my_story", stages: INTERN, effect: "allow", why: "Their own success story." },
  // Changes: the person approves each one on a card (phase 2).
  { id: "act.worklog", tool: "submit_daily_update", stages: INTERN, effect: "approve", why: "Their daily update, in their words." },
  { id: "act.checkin", tool: "submit_weekly_checkin", stages: INTERN, effect: "approve", why: "Their weekly check-in." },
  { id: "act.task-start", tool: "start_task", stages: INTERN, effect: "approve", why: "Start one of their tasks." },
  { id: "act.submission", tool: "submit_task_work", stages: INTERN, effect: "approve", why: "Hand in a link or notes for one of their tasks." },
  { id: "act.warning-ack", tool: "acknowledge_warning", stages: INTERN, effect: "approve", why: "Acknowledge a warning, optionally replying to staff." },
  { id: "act.profile", tool: "update_my_profile", stages: BOTH, effect: "approve", why: "Bio, GitHub, LinkedIn and skills only." },
  { id: "act.notifications", tool: "mark_notifications_read", stages: BOTH, effect: "approve", why: "Mark their own notifications read." },
  { id: "act.ask-staff", tool: "ask_staff", stages: BOTH, effect: "approve", why: "Send their question to staff as a portal message." },
  { id: "act.resource", tool: "mark_resource_done", stages: INTERN, effect: "approve", why: "Mark a learning resource done." },
  { id: "act.feedback", tool: "submit_feedback", stages: INTERN, effect: "approve", why: "End-of-internship feedback, once." },
  { id: "act.story", tool: "submit_story", stages: INTERN, effect: "confirm", why: "Their success story for review; the typed PUBLISH is their consent to show it publicly." },
  { id: "read.project-request", tool: "get_my_project_request", stages: INTERN, effect: "allow", why: "Whether they can ask for a project, and how their request is going." },
  { id: "read.access", tool: "get_my_access", stages: INTERN, effect: "allow", why: "Their own Slack and GitHub access." },
  // Hand-offs and access (phase 3).
  { id: "act.project-request", tool: "request_project_suggestion", stages: INTERN, effect: "approve", why: "Asks the Paperclip research team with an anonymised brief; staff review before assigning. Off unless an admin allows it." },
  { id: "act.github-resend", tool: "resend_repository_invite", stages: INTERN, effect: "approve", why: "Re-sends their own open or failed invite, at most hourly." },
  { id: "act.meeting-link", tool: "get_meeting_link", stages: INTERN, effect: "approve", why: "Their personal Zoom link, shown only on their card, never to the model." },
  { id: "act.slack-link", tool: "get_slack_invite_link", stages: INTERN, effect: "approve", why: "The Slack invite link, shown only on their card, never to the model." },
  // Serious: approval plus a typed word.
  { id: "act.offer-accept", tool: "accept_offer", stages: CANDIDATE, effect: "confirm", why: "Formal acceptance of their offer." },
  { id: "act.offer-decline", tool: "decline_offer", stages: CANDIDATE, effect: "confirm", why: "Closes their offer and application." },
  { id: "act.offer-change-accept", tool: "accept_offer_change", stages: BOTH, effect: "confirm", why: "Replaces their schedule." },
  { id: "act.offer-change-decline", tool: "decline_offer_change", stages: BOTH, effect: "confirm", why: "Keeps their schedule." },
  { id: "act.withdraw", tool: "withdraw_application", stages: CANDIDATE, effect: "confirm", why: "Ends their application." },
  { id: "act.story-withdraw", tool: "withdraw_story", stages: INTERN, effect: "confirm", why: "Removes their story." },
  // Never through the assistant, whatever the person could do in the portal.
  { id: "never.handbook-ack", tool: "acknowledge_handbook", stages: BOTH, effect: "deny", why: "They must read it to the end and sign with their name on the Handbook page." },
  { id: "never.onboarding", tool: "submit_onboarding", stages: BOTH, effect: "deny", why: "Personal details and documents stay on the Onboarding page." },
  { id: "never.quidlo", tool: "send_quidlo_invite", stages: BOTH, effect: "deny", why: "Quidlo invites are sent by an admin; the assistant offers to message the team." },
]);

/** Changes whenever a rule changes; recorded with every turn. */
export const POLICY_VERSION = createHash("sha256").update(JSON.stringify(POLICY_RULES)).digest("hex").slice(0, 12);

/** Decides whether `agent` may use `tool` for a person at `stage`. Default deny. */
export function decide(agent: Agent, tool: string, stage: Stage): Decision {
  if (agent.id !== AGENT.id) return { effect: "deny", ruleId: "default.unknown-agent", policyVersion: POLICY_VERSION, reason: "Unknown assistant." };
  const rule = POLICY_RULES.find(row => row.tool === tool);
  if (!rule) return { effect: "deny", ruleId: "default.deny", policyVersion: POLICY_VERSION, reason: "The assistant can't do that." };
  if (!rule.stages.includes(stage)) return { effect: "deny", ruleId: rule.id, policyVersion: POLICY_VERSION, reason: stage === "candidate" ? "That is only available once the internship starts." : "That isn't available at this stage." };
  return { effect: rule.effect, ruleId: rule.id, policyVersion: POLICY_VERSION };
}

/** Tools the model is offered for this stage: only those the policy could ever allow. */
export const toolsFor = (stage: Stage) => new Set(POLICY_RULES.filter(rule => rule.effect !== "deny" && rule.stages.includes(stage)).map(rule => rule.tool));
