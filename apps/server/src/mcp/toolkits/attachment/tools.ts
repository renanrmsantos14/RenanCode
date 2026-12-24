import { McpAttachmentInput } from "./input.ts";
import {
  AgentAttachmentCreateUploadUrlInput,
  AttachmentCreateUploadUrlResult,
  AttachmentDeleteInput,
} from "@t3tools/contracts/assets";
import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2RunStatus } from "@t3tools/contracts/orchestrationV2";
import {
  OrchestratorMcpClientRequestId,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as ServerSecretStore from "../../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../../config.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerConfig.ServerConfig,
    ServerSecretStore.ServerSecretStore,
    FileSystem.FileSystem,
    Path.Path,
    SecureRandom.SecureRandom,
  ],
};
export const AttachmentUploadTool = Tool.make("t3_attachment_prepare_upload", {
  ...shared,
  description:
    "Get an upload URL. POST the file's exact bytes to `uploadUrl` (else this server's `relativeUrl`), then send via `t3_thread_send_attachments` with the returned `attachmentId`.",
  parameters: Schema.Struct({ upload: AgentAttachmentCreateUploadUrlInput }),
  success: Schema.Struct({
    ...AttachmentCreateUploadUrlResult.fields,
    uploadUrl: Schema.optionalKey(Schema.String),
  }),
}).annotate(Tool.Destructive, true);
export const AttachmentDiscardTool = Tool.make("t3_attachment_discard", {
  ...shared,
  description: "Discard a pending upload (not a sent attachment).",
  parameters: AttachmentDeleteInput,
  success: Schema.Struct({}),
}).annotate(Tool.Destructive, true);
export const AttachmentSaveToDownloadsTool = Tool.make("t3_attachment_save_to_downloads", {
  ...shared,
  description:
    "Save a pending upload you prepared into this machine's Downloads folder as `fileName`, then discard it. Never overwrites. Returns the saved path.",
  parameters: Schema.Struct({
    attachmentId: AttachmentDeleteInput.fields.attachmentId,
    fileName: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(255)),
  }),
  success: Schema.Struct({ path: Schema.String }),
}).annotate(Tool.Destructive, true);
const FileSendTool = Tool.make("t3_file_send", {
  ...shared,
  description:
    "Copy a file from this environment to the Downloads folder of a linked environment. Max 50 MB. Returns the saved path there.",
  parameters: Schema.Struct({
    toEnvironmentId: EnvironmentId,
    path: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(4096)),
  }),
  success: Schema.Struct({
    environmentId: EnvironmentId,
    path: Schema.String,
    sizeBytes: Schema.Number,
  }),
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);
export const FileReadTool = Tool.make("t3_file_read", {
  failure: OrchestratorMcpFailure,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
  description:
    "Read a file on this machine. Images (png, jpg, webp, gif) up to 3.75 MB return as image content, text as lines from `offset` (default 1), up to `limit` (default 2000), other files as name, size and type. Only T3 attachments, T3 worktrees, Claude scratchpads, and registered projects. Max 20 MB.",
  parameters: Schema.Struct({
    path: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(4096)),
    offset: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10000 }))),
  }),
  success: Schema.Struct({
    path: Schema.String,
    name: Schema.String,
    sizeBytes: Schema.Number,
    kind: Schema.Literals(["image", "text", "binary"]),
    mimeType: Schema.optional(Schema.String),
    image: Schema.optional(Schema.Struct({ mimeType: Schema.String, data: Schema.String })),
    text: Schema.optional(Schema.String),
    startLine: Schema.optional(Schema.Int),
    endLine: Schema.optional(Schema.Int),
    totalLines: Schema.optional(Schema.Int),
    truncated: Schema.optional(Schema.Boolean),
    note: Schema.optional(Schema.String),
  }),
})
  .annotate(Tool.Title, "Read a file")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);
/** Registered apart: an image result needs image content, not JSON text. */
export const FileReadToolkit = Toolkit.make(FileReadTool);
const AttachmentSendTool = Tool.make("t3_thread_send_attachments", {
  ...shared,
  dependencies: [...shared.dependencies, DocumentText.DocumentText, Digest.Digest],
  description:
    "Send attachments to a thread within your mode limits. Retry with the same `clientRequestId`. Success confirms T3 accepted it.",
  parameters: Schema.Struct({
    threadId: Schema.optional(ThreadId),
    clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
    message: Schema.optional(Schema.String.check(Schema.isMaxLength(120000))),
    attachments: Schema.Array(McpAttachmentInput).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(8),
    ),
  }),
  success: Schema.Struct({
    threadId: ThreadId,
    messageId: MessageId,
    runId: RunId,
    status: OrchestrationV2RunStatus,
  }),
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);
export const AttachmentToolkit = Toolkit.make(
  AttachmentUploadTool,
  AttachmentDiscardTool,
  AttachmentSaveToDownloadsTool,
  AttachmentSendTool,
  FileSendTool,
);
