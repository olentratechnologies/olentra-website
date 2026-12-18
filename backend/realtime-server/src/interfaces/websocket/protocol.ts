import type { Principal } from "../../shared/principal";

/** `id` names the socket for intern presence; `activity` is set while a staff dashboard watches intern activity. */
export type InternSocketData = { kind: "intern"; id: string; token: string | null; principal: Principal | null; uploadSubscriptions?: Set<string>; insights?: boolean; activity?: boolean; verifyWindow?: { start: number; count: number }; address?: string; userAgent?: string };
export type InternRpcRequest = { id?: string; type?: string; method?: string; params?: Record<string, any>; idempotencyKey?: string };
/**
 * A portal tab's presence report, sent by intern sockets without an id and never answered:
 * `{ "type": "presence", "state": "active" | "idle", "path": "/intern/portal/…" }`.
 */
export type InternPresenceFrame = { type: "presence"; state?: unknown; path?: unknown };

export const isPresenceFrame = (frame: InternRpcRequest | null): frame is InternRpcRequest & InternPresenceFrame => frame?.type === "presence";

export function parseInternRpcFrame(frame: string | Buffer): InternRpcRequest | null {
  try {
    const request = JSON.parse(typeof frame === "string" ? frame : new TextDecoder().decode(frame)) as InternRpcRequest;
    return request && typeof request === "object" ? request : null;
  } catch {
    return null;
  }
}

export const rpcResponse = (id: string, data: unknown) => ({ type: "response", id, ok: true as const, data });
export const rpcErrorResponse = (id: string, error: { code: string; message: string }) => ({ type: "response", id, ok: false as const, error });
export const readyMessage = () => ({ type: "ready", version: 1 });

/** @deprecated Presence protocol helpers moved to ./presence-protocol. */
export { handleLegacyMessage, parseConnectionQuery } from "./presence-protocol";
