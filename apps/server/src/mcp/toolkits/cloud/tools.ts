import { ProjectId, ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ClaudeCloudSessions from "../../../claudeCloud/ClaudeCloudSessions.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const CloudSessionStartTool = Tool.make("t3_cloud_session_start", {
  description:
    "Send work to a Claude cloud session (a fresh GitHub clone of the project in a VM) and get its mirrored thread. For UI proof with screenshots or video, heavy tests, work needing no login or local data. No secrets, and it spends the user's claude.ai limit. Its end wakes you; read it with `t3_thread_read`. Mention it with its `link`.",
  parameters: Schema.Struct({
    projectId: Schema.optional(ProjectId),
    message: TrimmedNonEmptyString.annotate({ description: "The session's whole task." }),
    baseBranch: Schema.optional(
      TrimmedNonEmptyString.annotate({
        description: "Branch to clone, as pushed to GitHub. Omit for the project root's branch.",
      }),
    ),
    pushBranch: Schema.optional(
      Schema.Boolean.annotate({
        description: "Push the root branch's local commits first instead of failing.",
      }),
    ),
    model: Schema.optional(TrimmedNonEmptyString),
    providerInstanceId: Schema.optional(ProviderInstanceId),
  }),
  success: Schema.Struct({
    threadId: ThreadId,
    link: Schema.String,
    next: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ClaudeCloudSessions.ClaudeCloudSessions,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Start a Claude cloud session")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const CloudToolkit = Toolkit.make(CloudSessionStartTool);
