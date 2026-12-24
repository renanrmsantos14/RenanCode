import { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ClaudeCloudStartSessionError } from "@t3tools/contracts/claudeCloud";
import {
  ORCHESTRATOR_MCP_RUNNING_TASK_NEXT,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as ClaudeCloudSessions from "../../../claudeCloud/ClaudeCloudSessions.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { newCommandId, readCaller, resolveProjectId } from "../../threadAccess.ts";
import { CloudToolkit } from "./tools.ts";

const startFailure = (error: ClaudeCloudStartSessionError) =>
  new OrchestratorMcpFailure({
    // `unavailable` is the cloud's or the login's fault; the rest the caller can fix.
    code: error.reason === "unavailable" ? "orchestration_error" : "invalid_request",
    message: `Claude cloud session not started (${error.reason}): ${error.detail}`,
  });

export const layer = McpToolAccess.toLayer(CloudToolkit, {
  t3_cloud_session_start: McpToolAccess.startsThreads(
    () => ({}),
    ({ message, baseBranch, ...input }) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const context = yield* readCaller();
        const projectId = yield* resolveProjectId(context, input.projectId);
        const cloud = yield* ClaudeCloudSessions.ClaudeCloudSessions;
        // An agent's cloud session is its helper: it lives inside the agent's thread.
        const parent =
          context.caller === undefined
            ? undefined
            : { threadId: context.caller.id, rootThreadId: context.caller.lineage.rootThreadId };
        const { threadId } = yield* cloud
          .start(
            {
              projectId,
              messageId: MessageId.make(yield* newCommandId()),
              text: message,
              ...(baseBranch === undefined ? {} : { remoteBaseBranch: baseBranch }),
              ...(input.model === undefined ? {} : { model: input.model }),
              ...(input.providerInstanceId === undefined
                ? {}
                : { providerInstanceId: input.providerInstanceId }),
              ...(input.pushBranch === undefined ? {} : { pushBranch: input.pushBranch }),
            },
            parent,
          )
          .pipe(Effect.mapError(startFailure));
        return {
          threadId,
          link: McpInvocationContext.threadLinkFor(scope, threadId),
          next:
            context.caller === undefined
              ? "The session runs on its own. Wait with `t3_thread_wait`, then read the result with `t3_thread_read`."
              : `${ORCHESTRATOR_MCP_RUNNING_TASK_NEXT} If it ends interrupted without you stopping it, the cloud may still be working: check with \`t3_thread_read\`.`,
        };
      }),
    // The session bills this environment's claude.ai login and mirrors here, so a link below full access cannot carry it.
    { refused: "start Claude cloud sessions in this environment" },
  ),
});
