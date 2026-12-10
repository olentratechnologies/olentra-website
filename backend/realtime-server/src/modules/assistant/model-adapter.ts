/**
 * The assistant talks to a language model only through this interface, so the tools, policy,
 * approvals and records stay the same if the provider changes (docs/portal-assistant.md).
 * Messages are kept in a provider-neutral shape; an adapter may also keep its own exact copy of
 * an assistant turn (`raw`) so it can replay it unchanged on the next request.
 */

export type ToolSpec = {
  name: string;
  description: string;
  /** JSON Schema of the tool's input (MCP `inputSchema`). */
  inputSchema: Record<string, unknown>;
};

export type ToolCall = { id: string; name: string; input: Record<string, unknown> };
export type ToolResult = { id: string; content: string; isError?: boolean };

export type NeutralMessage =
  | { role: "user"; text: string }
  | { role: "assistant"; text: string; toolCalls: ToolCall[]; provider?: string; raw?: unknown }
  | { role: "tool"; results: ToolResult[] }
  /** A fact from the portal for the model, e.g. that the person approved a change and what happened. */
  | { role: "note"; text: string };

export type ModelUsage = { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };

export type ModelRequest = {
  model: string;
  /** Instructions that never change between people (cached). */
  instructions: string;
  /** This person's context for the conversation (cached per conversation). */
  context: string;
  messages: NeutralMessage[];
  tools: ToolSpec[];
  maxTokens: number;
  effort?: "low" | "medium" | "high";
  signal?: AbortSignal;
  /** Called with each piece of answer text as it arrives. */
  onText?: (delta: string) => void;
};

export type StopReason = "end" | "tool_use" | "max_tokens" | "refusal" | "other";

export type ModelResult = {
  text: string;
  toolCalls: ToolCall[];
  stop: StopReason;
  usage: ModelUsage;
  model: string;
  provider: string;
  /** Where the provider says the request was processed, when it says so. */
  region: string | null;
  raw?: unknown;
};

export interface ModelAdapter {
  readonly provider: string;
  respond(request: ModelRequest): Promise<ModelResult>;
}

/** A model call that failed. `retryable`: the provider was busy or unreachable; the request itself was fine. */
export class ModelError extends Error {
  /** `usage`: tokens the provider had already counted when the call stopped (they are billed). */
  constructor(message: string, readonly retryable: boolean, readonly status?: number, readonly usage?: ModelUsage) { super(message); this.name = "ModelError"; }
}

export const emptyUsage = (): ModelUsage => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
export const addUsage = (a: ModelUsage, b: ModelUsage): ModelUsage => ({
  inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens,
  cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens, cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
});
