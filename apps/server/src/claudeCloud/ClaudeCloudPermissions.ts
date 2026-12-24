// Tool permission asks as the claude.ai session log records them, shared by the mirror and the
// live runner.
import type { OrchestrationV2RuntimeRequest } from "@t3tools/contracts/orchestrationV2";

import { classifyClaudeNativeTool } from "../orchestration-v2/Adapters/ClaudeAdapter.ts";

export interface CloudLogEvent {
  readonly sequence_num: string | number;
  readonly created_at: string;
  readonly payload?: unknown;
}

export interface CloudControlRequest {
  readonly type: "control_request";
  readonly request_id: string;
  readonly request: {
    readonly subtype?: string;
    readonly tool_name?: string;
    readonly input?: Record<string, unknown>;
    readonly tool_use_id?: string;
    readonly permission_suggestions?: unknown;
    readonly title?: unknown;
    readonly description?: unknown;
    readonly decision_reason?: unknown;
  };
}

export function isCanUseToolRequest(payload: unknown): payload is CloudControlRequest {
  const value = payload as Partial<CloudControlRequest> | null;
  return (
    value?.type === "control_request" &&
    typeof value.request_id === "string" &&
    value.request?.subtype === "can_use_tool" &&
    typeof value.request.tool_name === "string"
  );
}

export function cloudToolResultIds(event: CloudLogEvent): ReadonlyArray<string> {
  const payload = event.payload as { type?: unknown; message?: { content?: unknown } } | undefined;
  const content = payload?.type === "user" ? payload.message?.content : undefined;
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) =>
    typeof block === "object" &&
    block !== null &&
    (block as { type?: unknown }).type === "tool_result" &&
    typeof (block as { tool_use_id?: unknown }).tool_use_id === "string"
      ? [(block as { tool_use_id: string }).tool_use_id]
      : [],
  );
}

export type CloudPermissionResolution =
  | {
      readonly type: "allow" | "deny";
      readonly updatedInput: unknown;
      /** The answering event's uuid, which tells T3's own post from another client's. */
      readonly uuid: string | null;
      readonly sequence: string;
      readonly at: string;
    }
  | {
      // expired: a later state snapshot no longer lists the ask (worker restarted or gone).
      readonly type: "tool_result" | "cancel" | "expired";
      readonly sequence: string;
      readonly at: string;
    };

export interface CloudPermissionRequest {
  readonly sequence: string;
  readonly requestId: string;
  readonly toolName: string;
  readonly toolUseId: string | null;
  readonly input: Record<string, unknown>;
  readonly summary: string | null;
  readonly createdAt: string;
  readonly resolution: CloudPermissionResolution | null;
}

export function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The request ids a state `control_response` lists as still pending, or null when it is not one. */
function pendingPermissionSnapshot(
  response: Record<string, unknown> | undefined,
): Set<string> | null {
  const pending =
    response?.pending_permission_requests ??
    recordOf(response?.response)?.pending_permission_requests;
  if (!Array.isArray(pending)) return null;
  return new Set(
    pending.flatMap((entry) => {
      const id = typeof entry === "string" ? entry : recordOf(entry)?.request_id;
      return typeof id === "string" ? [id] : [];
    }),
  );
}

/** The session's tool permission asks (`can_use_tool`), each with how it ended, if it has. */
export function cloudPermissionRequests(
  events: ReadonlyArray<CloudLogEvent>,
): ReadonlyArray<CloudPermissionRequest> {
  const requests = new Map<string, CloudPermissionRequest>();
  const resolve = (requestId: string | undefined, resolution: CloudPermissionResolution) => {
    const request = requestId === undefined ? undefined : requests.get(requestId);
    if (request === undefined || request.resolution !== null) return;
    requests.set(request.requestId, { ...request, resolution });
  };
  for (const event of events) {
    const payload = recordOf(event.payload);
    const sequence = String(event.sequence_num);
    const at = event.created_at;
    if (isCanUseToolRequest(payload)) {
      const request = payload.request;
      const summary = [request.title, request.description, request.decision_reason].find(
        (value): value is string => typeof value === "string" && value.trim() !== "",
      );
      requests.set(payload.request_id, {
        sequence,
        requestId: payload.request_id,
        toolName: request.tool_name ?? "",
        toolUseId: typeof request.tool_use_id === "string" ? request.tool_use_id : null,
        input: recordOf(request.input) ?? {},
        summary: summary ?? null,
        createdAt: at,
        resolution: null,
      });
      continue;
    }
    if (payload?.type === "control_response") {
      const response = recordOf(payload.response);
      const inner = recordOf(response?.response);
      const behavior = inner?.behavior;
      if (
        typeof response?.request_id === "string" &&
        (behavior === "allow" || behavior === "deny")
      ) {
        resolve(response.request_id, {
          type: behavior,
          updatedInput: inner?.updatedInput,
          uuid: typeof payload.uuid === "string" ? payload.uuid : null,
          sequence,
          at,
        });
        continue;
      }
      // A state snapshot answers nothing, but an earlier ask missing from it will never be answered.
      const stillPending = pendingPermissionSnapshot(response);
      if (stillPending === null) continue;
      for (const request of requests.values()) {
        if (!stillPending.has(request.requestId) && Number(request.sequence) < Number(sequence)) {
          resolve(request.requestId, { type: "expired", sequence, at });
        }
      }
      continue;
    }
    if (payload?.type === "control_cancel_request") {
      resolve(typeof payload.request_id === "string" ? payload.request_id : undefined, {
        type: "cancel",
        sequence,
        at,
      });
      continue;
    }
    for (const toolUseId of cloudToolResultIds(event)) {
      for (const request of requests.values()) {
        if (request.toolUseId === toolUseId) {
          resolve(request.requestId, { type: "tool_result", sequence, at });
        }
      }
    }
  }
  return [...requests.values()];
}

export function isCloudUserInputRequest(request: CloudPermissionRequest): boolean {
  return classifyClaudeNativeTool(request.toolName).normalizedName === "askuserquestion";
}

/** What an ask's end in the log says was chosen; nothing when the log names no choice. */
export function cloudResolutionOutcome(
  request: CloudPermissionRequest,
  resolution: CloudPermissionResolution,
): Pick<OrchestrationV2RuntimeRequest, "decision" | "answers"> {
  const userInput = isCloudUserInputRequest(request);
  if (resolution.type === "deny") return { decision: userInput ? "cancel" : "decline" };
  if (resolution.type !== "allow") return {};
  if (!userInput) return { decision: "accept" };
  const answers = recordOf(recordOf(resolution.updatedInput)?.answers);
  if (answers === undefined) return {};
  return {
    answers: Object.fromEntries(
      Object.entries(answers).flatMap(([question, answer]) =>
        typeof answer === "string" ? [[question, answer]] : [],
      ),
    ),
  };
}
