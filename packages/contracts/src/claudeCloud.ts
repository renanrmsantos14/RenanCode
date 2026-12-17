import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const ClaudeCloudStartSessionInput = Schema.Struct({
  projectId: ProjectId,
  messageId: MessageId,
  text: TrimmedNonEmptyString,
  model: Schema.optional(TrimmedNonEmptyString),
  /** The Claude provider instance whose claude.ai login owns the session; default when absent. */
  providerInstanceId: Schema.optional(ProviderInstanceId),
  /** Push the branch's local commits first instead of failing with `branch-not-pushed`. */
  pushBranch: Schema.optional(Schema.Boolean),
  /** The task starts a fresh worktree from this branch as GitHub has it; the cloud clones it instead of the project root's branch. */
  remoteBaseBranch: Schema.optional(TrimmedNonEmptyString),
});
export type ClaudeCloudStartSessionInput = typeof ClaudeCloudStartSessionInput.Type;

export const ClaudeCloudPlacementInput = Schema.Struct({
  projectId: ProjectId,
  text: TrimmedNonEmptyString,
  /** The task opens a fresh worktree from this branch, leaving the project root's uncommitted files behind. */
  worktreeBaseBranch: Schema.optional(TrimmedNonEmptyString),
  /** The fresh worktree starts from this branch as GitHub has it, so the project root's state does not matter. */
  remoteBaseBranch: Schema.optional(TrimmedNonEmptyString),
});
export type ClaudeCloudPlacementInput = typeof ClaudeCloudPlacementInput.Type;

/** Where a new task should run. Anything uncertain answers `local`. */
export const ClaudeCloudPlacementResult = Schema.Struct({
  placement: Schema.Literals(["cloud", "local"]),
  reason: Schema.String,
  /** The branch has commits GitHub lacks; starting in the cloud pushes them. */
  pushRequired: Schema.Boolean,
});
export type ClaudeCloudPlacementResult = typeof ClaudeCloudPlacementResult.Type;

export const ClaudeCloudStartSessionResult = Schema.Struct({ threadId: ThreadId });
export type ClaudeCloudStartSessionResult = typeof ClaudeCloudStartSessionResult.Type;

export class ClaudeCloudStartSessionError extends Schema.TaggedError<ClaudeCloudStartSessionError>()(
  "ClaudeCloudStartSessionError",
  {
    /** `branch-not-pushed`: the cloud clones from GitHub, so local commits would be left out. */
    reason: Schema.Literals(["disabled", "not-github", "branch-not-pushed", "unavailable"]),
    detail: TrimmedNonEmptyString,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

/** The user's answer to a cloud session's `local_session_request` card. */
export const ClaudeCloudAnswerLocalSessionRequestInput = Schema.Struct({
  threadId: ThreadId,
  turnItemId: TurnItemId,
  approve: Schema.Boolean,
});
export type ClaudeCloudAnswerLocalSessionRequestInput =
  typeof ClaudeCloudAnswerLocalSessionRequestInput.Type;

/** `localThreadId` is the local session an approval opened. */
export const ClaudeCloudAnswerLocalSessionRequestResult = Schema.Struct({
  localThreadId: Schema.optional(ThreadId),
});
export type ClaudeCloudAnswerLocalSessionRequestResult =
  typeof ClaudeCloudAnswerLocalSessionRequestResult.Type;

export const ClaudeCloudDiagnoseLocalSessionRequestInput = Schema.Struct({
  threadId: ThreadId,
  turnItemId: TurnItemId,
});
export type ClaudeCloudDiagnoseLocalSessionRequestInput =
  typeof ClaudeCloudDiagnoseLocalSessionRequestInput.Type;

/** Why a linked machine of the requested system has not taken the request. */
export const ClaudeCloudLocalSessionMachineState = Schema.Literals([
  "offline",
  "missing_project",
  "provider_signed_out",
  "ready",
]);
export type ClaudeCloudLocalSessionMachineState = typeof ClaudeCloudLocalSessionMachineState.Type;

/** `repository` is `owner/name` of the cloud session; null when its project has no GitHub remote. */
export const ClaudeCloudDiagnoseLocalSessionRequestResult = Schema.Struct({
  machines: Schema.Array(
    Schema.Struct({
      environmentId: EnvironmentId,
      label: Schema.String,
      state: ClaudeCloudLocalSessionMachineState,
    }),
  ),
  repository: Schema.NullOr(TrimmedNonEmptyString),
});
export type ClaudeCloudDiagnoseLocalSessionRequestResult =
  typeof ClaudeCloudDiagnoseLocalSessionRequestResult.Type;

export const ClaudeCloudAddLocalSessionProjectInput = Schema.Struct({
  threadId: ThreadId,
  turnItemId: TurnItemId,
  environmentId: EnvironmentId,
});
export type ClaudeCloudAddLocalSessionProjectInput =
  typeof ClaudeCloudAddLocalSessionProjectInput.Type;

/** `projectId` is the project registered on that machine. */
export const ClaudeCloudAddLocalSessionProjectResult = Schema.Struct({ projectId: ProjectId });
export type ClaudeCloudAddLocalSessionProjectResult =
  typeof ClaudeCloudAddLocalSessionProjectResult.Type;

export class ClaudeCloudLocalSessionRequestError extends Schema.TaggedError<ClaudeCloudLocalSessionRequestError>()(
  "ClaudeCloudLocalSessionRequestError",
  {
    /** `answered`: this or another machine already answered the card. */
    reason: Schema.Literals(["not-found", "answered", "launch-failed", "unavailable"]),
    detail: TrimmedNonEmptyString,
  },
) {
  override get message(): string {
    return this.detail;
  }
}
