import Anthropic from "@anthropic-ai/sdk";
import { ModelError, type ModelAdapter, type ModelRequest, type ModelResult, type ModelUsage, type NeutralMessage, type StopReason } from "./model-adapter";

/**
 * Claude through the Messages API, streamed. Thinking is off (on Haiku) and effort is low by default:
 * the assistant mostly looks things up, so a fast first word matters more than long reasoning.
 * The fixed instructions, the tool list and the person's context are cached, and so is the
 * conversation so far, so each new question only pays full price for what is new.
 */
export function createClaudeAdapter({ apiKey, timeoutMs = 30_000, client }: { apiKey?: string; timeoutMs?: number; client?: Anthropic } = {}): ModelAdapter {
  const anthropic = client ?? new Anthropic({ apiKey, timeout: timeoutMs, maxRetries: 1 });
  return {
    provider: "anthropic",
    async respond(request: ModelRequest): Promise<ModelResult> {
      const messages = toClaude(request.messages);
      // Cache the conversation so far: a breakpoint on the newest message's last block.
      const last = messages.at(-1);
      if (last && Array.isArray(last.content) && last.content.length) {
        const block = last.content.at(-1) as any;
        last.content[last.content.length - 1] = { ...block, cache_control: { type: "ephemeral" } };
      }
      let partial: ModelUsage | undefined;
      const tools: Anthropic.Tool[] = request.tools.map(tool => ({ name: tool.name, description: tool.description, input_schema: tool.inputSchema as Anthropic.Tool.InputSchema }));
      try {
        const stream = anthropic.messages.stream({
          model: request.model,
          max_tokens: request.maxTokens,
          // Haiku answers fastest with thinking off; Opus 5.5 only accepts its default (adaptive) thinking.
          ...(thinkingCanBeOff(request.model) ? { thinking: { type: "disabled" as const } } : {}),
          output_config: { effort: request.effort ?? "low" },
          system: [
            { type: "text", text: request.instructions, cache_control: { type: "ephemeral" } },
            { type: "text", text: request.context, cache_control: { type: "ephemeral" } },
          ],
          tools,
          messages,
        }, { signal: request.signal });
        if (request.onText) stream.on("text", delta => request.onText!(delta));
        // What Anthropic has counted so far, so a stopped or failed call is still added to the budget.
        (stream as any).on("streamEvent", (event: any) => {
          if (event?.type === "message_start" && event.message?.usage) {
            const u = event.message.usage;
            partial = { inputTokens: u.input_tokens ?? 0, outputTokens: u.output_tokens ?? 0, cacheReadTokens: u.cache_read_input_tokens ?? 0, cacheWriteTokens: u.cache_creation_input_tokens ?? 0 };
          } else if (event?.type === "message_delta" && partial && typeof event.usage?.output_tokens === "number") {
            partial = { ...partial, outputTokens: event.usage.output_tokens };
          }
        });
        const message = await stream.finalMessage();
        const text = message.content.filter((block): block is Anthropic.TextBlock => block.type === "text").map(block => block.text).join("");
        const toolCalls = message.content.filter((block): block is Anthropic.ToolUseBlock => block.type === "tool_use")
          .map(block => ({ id: block.id, name: block.name, input: (block.input && typeof block.input === "object" ? block.input : {}) as Record<string, unknown> }));
        const usage = message.usage;
        return {
          text, toolCalls, stop: stopOf(message.stop_reason), model: message.model, provider: "anthropic",
          region: usage.inference_geo ?? null,
          usage: { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, cacheReadTokens: usage.cache_read_input_tokens ?? 0, cacheWriteTokens: usage.cache_creation_input_tokens ?? 0 },
          raw: message.content,
        };
      } catch (error) {
        if (error instanceof Anthropic.APIUserAbortError) throw new ModelError("Stopped.", false, undefined, partial);
        if (error instanceof Anthropic.APIConnectionError) throw new ModelError("The AI service could not be reached.", true, undefined, partial);
        if (error instanceof Anthropic.APIError) {
          const status = error.status ?? 0;
          // 429 rate limited, 529 overloaded, 5xx server trouble: worth trying again later.
          throw new ModelError(status === 429 || status >= 500 ? "The AI service is busy." : "The AI service refused the request.", status === 429 || status >= 500, status, partial);
        }
        throw error;
      }
    },
  };
}

/** Models that accept `thinking: {type: "disabled"}` at the efforts the assistant uses. Others get their default. */
export const thinkingCanBeOff = (model: string) => /^claude-haiku-5-5/.test(model);

function stopOf(reason: Anthropic.StopReason | null): StopReason {
  if (reason === "end_turn" || reason === "stop_sequence") return "end";
  if (reason === "tool_use") return "tool_use";
  if (reason === "max_tokens" || reason === "model_context_window_exceeded") return "max_tokens";
  if (reason === "refusal") return "refusal";
  return "other";
}

function toClaude(messages: NeutralMessage[]): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = [];
  for (const message of messages) {
    if (message.role === "user") out.push({ role: "user", content: [{ type: "text", text: message.text }] });
    else if (message.role === "note") out.push({ role: "user", content: [{ type: "text", text: `<portal_note>${message.text.replace(/[<>]/g, "")}</portal_note>` }] });
    else if (message.role === "assistant") {
      // Replay Claude's own turn exactly when we have it.
      if (message.provider === "anthropic" && Array.isArray(message.raw)) { out.push({ role: "assistant", content: message.raw as Anthropic.ContentBlockParam[] }); continue; }
      const content: Anthropic.ContentBlockParam[] = [];
      if (message.text) content.push({ type: "text", text: message.text });
      for (const call of message.toolCalls) content.push({ type: "tool_use", id: call.id, name: call.name, input: call.input });
      out.push({ role: "assistant", content: content.length ? content : [{ type: "text", text: "…" }] });
    } else {
      out.push({ role: "user", content: message.results.map(result => ({ type: "tool_result" as const, tool_use_id: result.id, content: result.content, ...(result.isError ? { is_error: true } : {}) })) });
    }
  }
  // Tool answers, portal notes and a new question in a row become one user message (tool results first).
  const merged: Anthropic.MessageParam[] = [];
  for (const message of out) {
    const last = merged.at(-1);
    if (last && last.role === "user" && message.role === "user") last.content = [...(last.content as Anthropic.ContentBlockParam[]), ...(message.content as Anthropic.ContentBlockParam[])];
    else merged.push(message);
  }
  return merged;
}
