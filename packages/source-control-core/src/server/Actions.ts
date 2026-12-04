import type {
  ActionsJobLog,
  ActionsJobLogInput,
  ActionsRepositoryErrorKind,
  ActionsRepositoryRef,
  ActionsRerunInput,
  ActionsRun,
  ActionsRunDetail,
  ActionsRunRef,
  ActionsStatus,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type * as Effect from "effect/Effect";

export class SourceControlActionsError extends Schema.TaggedError<SourceControlActionsError>()(
  "SourceControlActionsError",
  {
    operation: Schema.String,
    kind: Schema.Literals(["forbidden", "rate_limited", "not_found", "conflict", "unknown"]),
    detail: Schema.String,
  },
) {}

export type { ActionsRepositoryErrorKind };

/** A host's CI runs, such as GitHub Actions workflow runs. */
export interface SourceControlActionsApi {
  readonly listRuns: (
    input: ActionsRepositoryRef & {
      readonly status?: ActionsStatus | undefined;
      readonly branch?: string | undefined;
      readonly page: number;
      readonly perPage: number;
    },
  ) => Effect.Effect<
    { readonly runs: ReadonlyArray<ActionsRun>; readonly nextPage: number | null },
    SourceControlActionsError
  >;
  readonly runDetail: (
    input: ActionsRunRef,
  ) => Effect.Effect<ActionsRunDetail, SourceControlActionsError>;
  readonly jobLog: (
    input: ActionsJobLogInput,
  ) => Effect.Effect<ActionsJobLog, SourceControlActionsError>;
  readonly rerun: (input: ActionsRerunInput) => Effect.Effect<void, SourceControlActionsError>;
  readonly cancel: (input: ActionsRunRef) => Effect.Effect<void, SourceControlActionsError>;
}
