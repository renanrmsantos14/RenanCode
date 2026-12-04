import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

export const ActionsStatus = Schema.Literals([
  "queued",
  "in_progress",
  "waiting",
  "success",
  "failure",
  "cancelled",
  "skipped",
  "neutral",
]);
export type ActionsStatus = typeof ActionsStatus.Type;

export const ActionsRepositoryRef = Schema.Struct({
  host: TrimmedNonEmptyString,
  /** `owner/name`. */
  repository: TrimmedNonEmptyString,
});
export type ActionsRepositoryRef = typeof ActionsRepositoryRef.Type;

export const ActionsRunRef = Schema.Struct({
  ...ActionsRepositoryRef.fields,
  runId: PositiveInt,
});
export type ActionsRunRef = typeof ActionsRunRef.Type;

export const ActionsRepositoryErrorKind = Schema.Literals([
  "forbidden",
  "rate_limited",
  "not_found",
  /** GitHub refused because of the run's state, such as cancelling a finished run. */
  "conflict",
  "unknown",
]);
export type ActionsRepositoryErrorKind = typeof ActionsRepositoryErrorKind.Type;

export const ActionsRepositoryError = Schema.Struct({
  kind: ActionsRepositoryErrorKind,
  message: Schema.String,
});
export type ActionsRepositoryError = typeof ActionsRepositoryError.Type;

export const ActionsRun = Schema.Struct({
  id: PositiveInt,
  ...ActionsRepositoryRef.fields,
  workflowName: Schema.String,
  /** The workflow file, such as `.github/workflows/ci.yml`. */
  path: Schema.String,
  title: Schema.NullOr(Schema.String),
  runNumber: PositiveInt,
  attempt: PositiveInt,
  event: Schema.String,
  branch: Schema.NullOr(Schema.String),
  headSha: Schema.String,
  status: ActionsStatus,
  createdAt: IsoDateTime,
  startedAt: Schema.NullOr(IsoDateTime),
  updatedAt: IsoDateTime,
  url: Schema.NullOr(Schema.String),
});
export type ActionsRun = typeof ActionsRun.Type;

export const ActionsStep = Schema.Struct({
  number: NonNegativeInt,
  name: Schema.String,
  status: ActionsStatus,
  startedAt: Schema.NullOr(IsoDateTime),
  completedAt: Schema.NullOr(IsoDateTime),
});
export type ActionsStep = typeof ActionsStep.Type;

export const ActionsJob = Schema.Struct({
  id: PositiveInt,
  name: Schema.String,
  status: ActionsStatus,
  startedAt: Schema.NullOr(IsoDateTime),
  completedAt: Schema.NullOr(IsoDateTime),
  runnerName: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  steps: Schema.Array(ActionsStep),
  /** The job's key under `jobs:` in the workflow file; null when it could not be matched. */
  key: Schema.NullOr(Schema.String),
  /** The key of the matrix job this one is an instance of. */
  matrixGroup: Schema.NullOr(Schema.String),
  /** Keys of the jobs this one waits for. */
  needs: Schema.Array(Schema.String),
});
export type ActionsJob = typeof ActionsJob.Type;

export const ActionsGraphState = Schema.Literals(["resolved", "unresolved"]);
export type ActionsGraphState = typeof ActionsGraphState.Type;

export const ActionsListRunsCursor = Schema.Struct({
  ...ActionsRepositoryRef.fields,
  page: PositiveInt,
});
export type ActionsListRunsCursor = typeof ActionsListRunsCursor.Type;

/** Without `repositories`, the environment's GitHub repositories, optionally of `projectIds`. */
export const ActionsListRunsInput = Schema.Struct({
  repositories: Schema.optional(Schema.Array(ActionsRepositoryRef).check(Schema.isMaxLength(100))),
  projectIds: Schema.optional(Schema.Array(ProjectId).check(Schema.isMaxLength(100))),
  status: Schema.optional(ActionsStatus),
  branch: Schema.optional(TrimmedNonEmptyString),
  perPage: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(100))),
  /** The page to read per repository; a repository without one starts at page 1. */
  cursors: Schema.optional(Schema.Array(ActionsListRunsCursor).check(Schema.isMaxLength(100))),
});
export type ActionsListRunsInput = typeof ActionsListRunsInput.Type;

export const ActionsListRunsRepositoryResult = Schema.Struct({
  ...ActionsRepositoryRef.fields,
  nextPage: Schema.NullOr(PositiveInt),
  error: Schema.NullOr(ActionsRepositoryError),
});
export type ActionsListRunsRepositoryResult = typeof ActionsListRunsRepositoryResult.Type;

export const ActionsListRunsResult = Schema.Struct({
  runs: Schema.Array(ActionsRun),
  repositories: Schema.Array(ActionsListRunsRepositoryResult),
});
export type ActionsListRunsResult = typeof ActionsListRunsResult.Type;

export const ActionsRunDetailInput = ActionsRunRef;
export type ActionsRunDetailInput = typeof ActionsRunDetailInput.Type;

export const ActionsRunDetail = Schema.Struct({
  run: ActionsRun,
  jobs: Schema.Array(ActionsJob),
  graph: ActionsGraphState,
});
export type ActionsRunDetail = typeof ActionsRunDetail.Type;

export const ActionsJobLogInput = Schema.Struct({
  ...ActionsRepositoryRef.fields,
  jobId: PositiveInt,
  tailLines: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(2000))),
  /** The whole log rather than its last lines. */
  full: Schema.optional(Schema.Boolean),
});
export type ActionsJobLogInput = typeof ActionsJobLogInput.Type;

export const ActionsJobLog = Schema.Struct({
  log: Schema.String,
  truncated: Schema.Boolean,
});
export type ActionsJobLog = typeof ActionsJobLog.Type;

export const ActionsRerunMode = Schema.Literals(["all", "failed", "job"]);
export type ActionsRerunMode = typeof ActionsRerunMode.Type;

export const ActionsRerunInput = Schema.Struct({
  ...ActionsRunRef.fields,
  mode: ActionsRerunMode,
  /** Required when `mode` is `job`. */
  jobId: Schema.optional(PositiveInt),
});
export type ActionsRerunInput = typeof ActionsRerunInput.Type;

export const ActionsCancelInput = ActionsRunRef;
export type ActionsCancelInput = typeof ActionsCancelInput.Type;

export const ActionsRefreshEvent = Schema.Struct({
  ...ActionsRepositoryRef.fields,
  runId: Schema.optional(PositiveInt),
});
export type ActionsRefreshEvent = typeof ActionsRefreshEvent.Type;

export class ActionsOperationError extends Schema.TaggedError<ActionsOperationError>()(
  "ActionsOperationError",
  {
    operation: Schema.String,
    detail: TrimmedNonEmptyString,
    kind: Schema.optional(ActionsRepositoryErrorKind),
    cause: Schema.optional(Schema.Defect()),
  },
) {}
