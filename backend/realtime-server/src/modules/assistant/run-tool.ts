import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import type { Stage } from "./context";
import { decide, type Agent, type Decision } from "./policy";
import { TOOL_BY_NAME, type ActionTool, type Preview, type Prepared } from "./tools";

export type Execute = (method: string, params: Record<string, any>, actor: Principal | null, key?: string) => Promise<any>;
export type ToolRun = { tool: string; version: string | null; ruleId: string; effect: Decision["effect"]; ok: boolean; ms: number; content: string; error?: string };
export type PreparedAction = { tool: ActionTool; decision: Decision; prepared: Prepared; preview: Preview };

/** Tool answers longer than this are cut, so one answer can't crowd out the conversation. */
export const MAX_TOOL_CHARS = 24_000;

/**
 * The only way the assistant reaches the portal. For every call:
 *   1. the tool must exist, and the policy must allow it for this assistant and this stage;
 *   2. the input is checked;
 *   3. the server (never the model) fills in who and which application;
 *   4. the portal command runs exactly as if the person clicked the button, with all its own checks.
 * Lookups run at once. Actions are only prepared here; one runs after the person approves it
 * (`runApproved`), and the policy is checked again at that moment.
 */
export function createToolRunner({ execute, now = () => Date.now() }: { execute: Execute; now?: () => number }) {
  const readAs = (actor: Principal) => (method: string, params: Record<string, unknown> = {}) => execute(method, params, actor, "");

  async function runTool({ agent, name, input, actor, stage }: { agent: Agent; name: string; input: Record<string, unknown>; actor: Principal; stage: Stage }): Promise<ToolRun> {
    const started = now();
    const tool = TOOL_BY_NAME.get(name);
    const decision = decide(agent, name, stage);
    const done = (ok: boolean, payload: unknown, error?: string): ToolRun => {
      // "<" is escaped (still valid JSON), so text inside the data can't close <tool_data> or fake a <portal_note>.
      let content = JSON.stringify(payload ?? null).replace(/</g, "\\u003c");
      if (content.length > MAX_TOOL_CHARS) content = content.slice(0, MAX_TOOL_CHARS) + "…(cut)";
      return { tool: name, version: tool?.version ?? null, ruleId: decision.ruleId, effect: decision.effect, ok, ms: now() - started, content: ok ? `<tool_data>${content}</tool_data>` : content, ...(error ? { error } : {}) };
    };
    if (!tool || decision.effect === "deny") return done(false, { error: decision.reason || "The assistant can't do that." }, "denied");
    if (tool.kind !== "read" || decision.effect !== "allow") return done(false, { error: "That change needs the person's approval." }, "needs-approval");
    if (actor.role !== "intern" || !actor.applicationId) return done(false, { error: "Sign in with your portal account." }, "no-actor");
    const problem = tool.check?.(input);
    if (problem) return done(false, { error: problem }, "bad-input");
    try {
      const result = await execute(tool.method, tool.toParams(input, actor), actor, "");
      return done(true, tool.shape(result, input));
    } catch (error) {
      // Portal refusals are safe to repeat to the person; anything else is not.
      if (error instanceof DomainError) return done(false, { error: error.message }, error.code);
      return done(false, { error: "That information is unavailable right now." }, "failed");
    }
  }

  /** Checks an action against the policy and the person's real data, and builds its card. Changes nothing. */
  async function prepareAction({ agent, name, input, actor, stage }: { agent: Agent; name: string; input: Record<string, unknown>; actor: Principal; stage: Stage }): Promise<PreparedAction> {
    const tool = TOOL_BY_NAME.get(name);
    const decision = decide(agent, name, stage);
    if (!tool || tool.kind !== "action" || (decision.effect !== "approve" && decision.effect !== "confirm")) throw new DomainError("FORBIDDEN", decision.reason || "The assistant can't do that.");
    if (actor.role !== "intern" || !actor.applicationId) throw new DomainError("FORBIDDEN", "Sign in with your portal account.");
    const problem = tool.check?.(input);
    if (problem) throw new DomainError("INVALID_REQUEST", problem);
    const prepared = await tool.prepare(input, actor, readAs(actor));
    return { tool, decision, prepared, preview: tool.preview(prepared.params, prepared.context ?? {}) };
  }

  /**
   * Runs an action the person approved. `key` makes the portal command idempotent: running the same
   * approval twice (a double click, a retry after a restart) returns the first result.
   */
  async function runApproved({ agent, name, params, actor, stage, key }: { agent: Agent; name: string; params: Record<string, unknown>; actor: Principal; stage: Stage; key: string }) {
    const tool = TOOL_BY_NAME.get(name);
    const decision = decide(agent, name, stage);
    if (!tool || tool.kind !== "action" || (decision.effect !== "approve" && decision.effect !== "confirm")) throw new DomainError("FORBIDDEN", decision.reason || "The assistant can no longer do that.");
    return { tool, decision, result: await execute(tool.method, params, actor, key) };
  }

  return { runTool, prepareAction, runApproved };
}
export type ToolRunner = ReturnType<typeof createToolRunner>;
