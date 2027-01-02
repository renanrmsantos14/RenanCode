import { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Hex from "effect/encoding/Hex";
import type * as Tool from "effect/ai/Tool";
import * as AssetSigner from "../../../assets/AssetSigner.ts";
import * as ServerConfig from "../../../config.ts";
import { claudeTaskOutputRoot } from "../../../orchestration-v2/Adapters/ClaudeTaskOutputTail.ts";
import * as KnownWorkspaces from "../../../workspace/KnownWorkspaces.ts";
import * as PendingUploadOwners from "../../../assets/PendingUploadOwners.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as Upload from "../../../assets/AttachmentUpload.ts";
import { saveToDownloads } from "../../../assets/SaveToDownloads.ts";
import * as PeerFileTransfer from "../../../peer/PeerFileTransfer.ts";
import * as Claims from "../../../orchestration-v2/AttachmentClaims.ts";
import * as ThreadMessageIntake from "../../../orchestration-v2/ThreadMessageIntake.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  isThreadManagementError,
  stableCommandId,
  threadManagementFailure,
} from "../../OrchestratorMcpService.ts";
import {
  assertSendableThread,
  dispatchFailure,
  newCommandId,
  readThread,
  unavailable,
} from "../../threadAccess.ts";
import { readFile } from "./fileRead.ts";
import { AttachmentToolkit, FileReadToolkit } from "./tools.ts";

const attachmentSendIds = Effect.fn("mcp.attachmentSendIds")(function* (
  scope: McpInvocationContext.McpInvocationScope,
  threadId: string,
  input: Tool.Parameters<typeof AttachmentToolkit.tools.t3_thread_send_attachments>,
) {
  if (input.clientRequestId === undefined) {
    const commandId = yield* newCommandId();
    return { commandId, messageId: MessageId.make(commandId) };
  }
  const commandId = stableCommandId({
    scope,
    requestKey: input.clientRequestId,
    operation: "thread-send-attachments",
  });
  // A key identifies one command. Hash the request into its message id before claims replace the upload ids.
  const crypto = yield* Digest.Digest;
  const bytes = new TextEncoder().encode(
    stableStringify([commandId, threadId, input.message ?? "", input.attachments]),
  );
  const digest = yield* crypto.digest(Digest.sha256, bytes).pipe(Effect.mapError(unavailable));
  return { commandId, messageId: MessageId.make(`message:mcp:attachments:${Hex.encode(digest)}`) };
});

export function resolveAttachmentReferences(
  requested: ReadonlyArray<ChatAttachment>,
  stored: ReadonlyArray<ChatAttachment>,
) {
  const owned = new Map(stored.map((attachment) => [attachment.id, attachment]));
  return Effect.forEach(requested, (attachment) => {
    const canonical = Claims.attachmentIsPendingUpload(attachment)
      ? attachment
      : owned.get(attachment.id);
    return canonical === undefined
      ? Effect.fail(
          new OrchestratorMcpFailure({
            code: "invalid_request",
            message:
              "Attachments must be pending uploads or already belong to the target thread. Upload a file from another thread with t3_attachment_prepare_upload and pass the returned id.",
          }),
        )
      : Effect.succeed(canonical);
  });
}

export const layer = McpToolAccess.toLayer(
  AttachmentToolkit,
  Effect.gen(function* () {
    // Optional so the toolkit builds where no environment is linked.
    const transfer = yield* Effect.serviceOption(PeerFileTransfer.PeerFileTransfer);
    const sendToThread = yield* ThreadMessageIntake.makeAttachmentSender;
    const assetSigner = yield* AssetSigner.AssetSigner;
    const uploadOwners = yield* PendingUploadOwners.PendingUploadOwners;
    return {
      // A pending upload belongs to its caller until a send claims it, so
      // linked callers may stage the uploads their own sends need.
      t3_attachment_prepare_upload: McpToolAccess.writes(
        (input) =>
          Effect.gen(function* () {
            const result = yield* Upload.issueAttachmentUploadUrl(input.upload).pipe(
              Effect.provideService(AssetSigner.AssetSigner, assetSigner),
              Effect.mapError(unavailable),
            );
            const scope = yield* McpInvocationContext.McpInvocationContext;
            yield* uploadOwners.record(
              result.attachmentId,
              McpInvocationContext.pendingUploadOwner(scope),
            );
            const { origin } = scope;
            return origin === undefined
              ? result
              : { ...result, uploadUrl: `${origin}${result.relativeUrl}` };
          }),
        { linkedCallers: "allowed" },
      ),
      t3_attachment_discard: McpToolAccess.writes(
        (input) =>
          Effect.gen(function* () {
            const scope = yield* McpInvocationContext.McpInvocationContext;
            if (
              !uploadOwners.owns(input.attachmentId, McpInvocationContext.pendingUploadOwner(scope))
            ) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "Only the caller that prepared a pending upload can discard it.",
              });
            }
            yield* Upload.deletePendingAttachment(input.attachmentId);
            yield* uploadOwners.forget(input.attachmentId);
            return {};
          }),
        { linkedCallers: "allowed" },
      ),
      // Writes outside T3's state, so a fenced link may not.
      t3_attachment_save_to_downloads: McpToolAccess.writes((input) =>
        Effect.gen(function* () {
          const scope = yield* McpInvocationContext.McpInvocationContext;
          if (
            !uploadOwners.owns(input.attachmentId, McpInvocationContext.pendingUploadOwner(scope))
          ) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "Only the caller that prepared a pending upload can save it.",
            });
          }
          const path = yield* saveToDownloads(input.attachmentId, input.fileName);
          yield* uploadOwners.forget(input.attachmentId);
          return { path };
        }),
      ),
      // Reads this host's disk, so a fenced link may not.
      t3_file_send: McpToolAccess.writes((input) =>
        Effect.gen(function* () {
          if (Option.isNone(transfer)) {
            return yield* new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: "This environment cannot reach linked environments.",
            });
          }
          return yield* transfer.value.send(
            yield* McpInvocationContext.McpInvocationContext,
            input,
          );
        }),
      ),
      t3_thread_send_attachments: McpToolAccess.writesThreads(
        (input) => [input.threadId],
        (input) =>
          Effect.gen(function* () {
            const { caller, projection, scope } = yield* readThread(
              input.threadId,
              ["messages"],
              input.attachments.every(Claims.attachmentIsPendingUpload)
                ? { messageIds: [] }
                : undefined,
            );
            yield* assertSendableThread(projection.thread, caller?.id);
            if (projection.thread.archivedAt !== null)
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "Unarchive the target thread before sending attachments.",
              });
            const attachments = yield* resolveAttachmentReferences(
              input.attachments,
              projection.messages.flatMap((message) => message.attachments),
            );
            const { commandId, messageId } = yield* attachmentSendIds(
              scope,
              projection.thread.id,
              input,
            );
            const result = yield* sendToThread({
              retryable: input.clientRequestId !== undefined,
              projectId: projection.thread.projectId,
              threadId: projection.thread.id,
              commandId,
              messageId,
              ...(caller === undefined ? {} : { senderThreadId: caller.id }),
              // A linked environment's agent has no thread here; the link names it.
              ...(caller === undefined && scope.client?.senderThread !== undefined
                ? { linkedSender: scope.client.senderThread }
                : {}),
              text: input.message ?? "",
              attachments,
              mode: "auto",
              createdBy: "agent",
              creationSource: "mcp",
            }).pipe(
              Effect.mapError((error) => {
                switch (error._tag) {
                  case "AttachmentSendConflictError":
                    return new OrchestratorMcpFailure({
                      code: "invalid_request",
                      message: error.message,
                    });
                  case "AttachmentClaimError":
                    return new OrchestratorMcpFailure({
                      code: "orchestration_error",
                      message: error.message,
                    });
                  default:
                    return isThreadManagementError(error)
                      ? threadManagementFailure(error)
                      : dispatchFailure(error);
                }
              }),
            );
            return {
              threadId: projection.thread.id,
              messageId,
              runId: result.run.id,
              status: result.run.status,
            };
          }),
      ),
    };
  }),
);

export const layerFileRead = McpToolAccess.toLayer(
  FileReadToolkit,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const workspaces = yield* KnownWorkspaces.KnownWorkspaces;
    const home = yield* HostProcess.HomeDirectory;
    // A root missing at startup still resolves its parent, as macOS /tmp is /private/tmp.
    const realRoot = (value: string) =>
      fileSystem.realPath(value).pipe(
        Effect.catch(() =>
          fileSystem
            .realPath(path.dirname(value))
            .pipe(Effect.map((parent) => path.join(parent, path.basename(value)))),
        ),
        Effect.orElseSucceed(() => path.resolve(value)),
      );
    const scratchpadRoot = claudeTaskOutputRoot(
      yield* HostProcess.Environment,
      path,
      null,
      yield* HostProcess.Platform,
    );
    const attachmentsDir = yield* realRoot(config.attachmentsDir);
    const roots = {
      roots: [attachmentsDir, yield* realRoot(config.worktreesDir)],
      scratchpadRoot: scratchpadRoot === undefined ? undefined : yield* realRoot(scratchpadRoot),
      stateDir: yield* realRoot(config.stateDir),
      attachmentsDir,
      isKnownWorkspace: workspaces.contains,
    };
    return {
      // Reads this host's disk, so read-only clients and fenced links may not.
      t3_file_read: McpToolAccess.writes((input) =>
        readFile(input, home, roots).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
      ),
    };
  }),
);
